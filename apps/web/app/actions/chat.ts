'use server';

import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { updateTag } from 'next/cache';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { requireUser, requireRole, assertPlan, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { recordAudit, withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import { chatMessageLimit } from '@/lib/ratelimit';
import { logger } from '@/lib/observability/logger';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import { clientIp } from '@/lib/security/client-ip';
import { lockVerified, NotVerified } from '@/lib/companies/verified';
import {
  CLOSED_COPY,
  appendMessage,
  areaThreads,
  chatOpenedNotice,
  companyArea,
  companyNameOf,
  ensureThread,
  findThread,
  lockForSend,
  notifyChatMessage,
  startClosed,
  type ClosedReason,
  type InboxThread,
  type ParsedMessage,
} from '@/lib/chat/thread';

async function auditCtx(actorId: string) {
  const h = await headers();
  return {
    actorId,
    ip: clientIp(h),
    ua: h.get('user-agent') ?? null,
  };
}

// Open the job-specific chat area for one of the company's jobs, creating it
// on first use. Redirects into the area.
export async function openJobChatArea(jobPostId: string): Promise<void> {
  const user = await requireRole('COMPANY');
  assertPlan(user, 'PRO');

  const job = await db.jobPost.findFirst({
    where: { id: jobPostId, companyId: user.id, deletedAt: null },
    select: { id: true, title: true },
  });
  if (!job) throw new AuthError('FORBIDDEN');

  let area = await db.chatArea.findUnique({ where: { jobPostId: job.id }, select: { id: true } });
  if (!area) {
    try {
      area = await withAudit(
        await auditCtx(user.id),
        {
          action: 'CHAT_AREA_CREATED',
          entity: 'chat_area',
          after: (r) => ({ id: r.id, kind: 'JOB', jobPostId }),
        },
        (tx) =>
          tx.chatArea.create({
            data: { kind: 'JOB', companyId: user.id, jobPostId: job.id, title: job.title },
            select: { id: true },
          }),
      );
    } catch (err) {
      // Lost a race with a concurrent create — reuse the winner's area.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      area = await db.chatArea.findUnique({ where: { jobPostId: job.id }, select: { id: true } });
      if (!area) throw err;
    }
  }

  redirect(`/company/chats/${area.id}`);
}

// Open the company's single virtual-intern chat area, creating it on first
// use (flowchart: "create virtual intern chat area"). Redirects into it.
export async function openVirtualInternChatArea(): Promise<void> {
  const user = await requireRole('COMPANY');
  assertPlan(user, 'PRO');
  const area = await ensureVirtualInternChatArea(user.id);
  redirect(`/company/chats/${area.id}`);
}

async function ensureVirtualInternChatArea(companyUserId: string): Promise<{ id: string }> {
  const existing = await db.chatArea.findFirst({
    where: { companyId: companyUserId, kind: 'VIRTUAL_INTERN' },
    select: { id: true },
  });
  if (existing) return existing;

  const profile = await db.companyProfile.findUnique({
    where: { userId: companyUserId },
    select: { companyName: true },
  });

  try {
    return await withAudit(
      await auditCtx(companyUserId),
      {
        action: 'CHAT_AREA_CREATED',
        entity: 'chat_area',
        after: (r) => ({ id: r.id, kind: 'VIRTUAL_INTERN' }),
      },
      (tx) =>
        tx.chatArea.create({
          data: {
            kind: 'VIRTUAL_INTERN',
            companyId: companyUserId,
            title: `${profile?.companyName ?? 'Company'} · Virtual interns`,
          },
          select: { id: true },
        }),
    );
  } catch (err) {
    // The partial unique index rejected a concurrent duplicate — reuse it.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    const winner = await db.chatArea.findFirst({
      where: { companyId: companyUserId, kind: 'VIRTUAL_INTERN' },
      select: { id: true },
    });
    if (!winner) throw err;
    return winner;
  }
}

// Start (or find) the company's private thread with one candidate in one of
// its areas, and tell the candidate when it is new. JOB_UC_14.0: messaging a
// candidate is a premium outreach action.
async function startThread(
  companyUserId: string,
  chatAreaId: string,
  candidateId: string,
): Promise<ActionResult<{ threadId: string }>> {
  const area = await companyArea(chatAreaId, companyUserId);
  if (!area) throw new AuthError('FORBIDDEN');
  // Before anything about the candidate: after an upheld report, a refusal that
  // differed by candidate would tell the company who is still in the process.
  const gone = startClosed(area);
  if (gone) return fail(gone);

  const ctx = await auditCtx(companyUserId);
  try {
    const r = await db.$transaction(async (tx) => {
      await lockVerified(tx, companyUserId);
      const r = await ensureThread(tx, area.id, candidateId);
      if (r.ok && r.created) {
        await tx.notification.create({
          data: chatOpenedNotice(candidateId, r.thread, companyNameOf(area), area.title),
        });
        await recordAudit(tx, ctx, {
          action: 'CHAT_PARTICIPANT_ADDED',
          entity: 'chat_thread',
          entityId: r.thread.id,
          after: () => ({ chatAreaId: area.id, userId: candidateId }),
        });
      }
      return r;
    });
    if (!r.ok) return fail(r.error);
    if (r.created) updateTag(tags.notifications(candidateId));
    return succeed({ threadId: r.thread.id });
  } catch (err) {
    if (err instanceof NotVerified) return fail('Only verified companies can message candidates.');
    throw err;
  }
}

// The company's Start button in the inbox and Message on the applicants board.
// Redirects into the thread; an expected refusal comes back as a result.
export async function openChatThread(
  chatAreaId: string,
  candidateId: string,
): Promise<ActionResult> {
  const user = await requireRole('COMPANY');
  assertPlan(user, 'PRO');
  const r = await startThread(user.id, chatAreaId, candidateId);
  if (!r.ok) return r;
  redirect(`/company/chats/${chatAreaId}/${r.data.threadId}`);
}

// Directory shortcut: open a private thread with a virtual intern in the
// company's VI area, creating the area on first use.
export async function addVirtualInternToChat(jobSeekerUserId: string): Promise<ActionResult> {
  const user = await requireRole('COMPANY');
  assertPlan(user, 'PRO');
  const area = await ensureVirtualInternChatArea(user.id);
  const r = await startThread(user.id, area.id, jobSeekerUserId);
  return r.ok ? succeed() : r;
}

const MessageSchema = z.object({
  body: z.string().trim().min(1, 'Message is empty.').max(4000),
  kind: z.enum(['TEXT', 'MATERIAL', 'INTERVIEW_DETAILS']).default('TEXT'),
  // https only, no user:pass@. `z.string().url()` alone accepts javascript:,
  // data:, ftp: and file: — fine to *store*, not fine to render as a link in a
  // hiring chat where a stranger's link is the classic phishing vector.
  attachmentUrl: z
    .string()
    .url()
    .max(2000)
    .refine((u) => {
      try {
        const p = new URL(u);
        return p.protocol === 'https:' && !p.username && !p.password;
      } catch {
        return false;
      }
    }, 'Attachment links must be https:// addresses.')
    .optional()
    .or(z.literal('')),
});

export type ChatTarget = { threadId: string } | { everyoneIn: string };

// Discriminated result for sendChatMessage so the composer can surface
// expected failures inline instead of losing the draft to an error boundary.
export type SendMessageResult = { ok: true } | { ok: false; error: string };

const NO_ACCESS: SendMessageResult = {
  ok: false,
  error: 'You no longer have access to this chat.',
};
const NOTHING_OPEN: SendMessageResult = {
  ok: false,
  error: 'There is no open conversation to send this to.',
};

// Post into one thread (either party) or, for the company, to every open
// thread of an area. Interview details come only from the company, so a
// candidate cannot pose as the employer; a candidate may share material in
// their own thread. Individual messages are not audited — like recruiter
// notes, the content is sensitive and the volume is high.
//
// Expected failures (rate limit, validation, a closed thread) return
// { ok: false } rather than throwing; unexpected ones (auth, DB) still throw.
// The prevState parameter exists so the composer can bind the target and hand
// the rest straight to useActionState.
export async function sendChatMessage(
  to: ChatTarget,
  _prevState: SendMessageResult | null,
  formData: FormData,
): Promise<SendMessageResult> {
  const user = await requireUser();

  const rl = await chatMessageLimit(user.id);
  if (!rl.success) {
    return { ok: false, error: 'You are sending messages too quickly. Please slow down.' };
  }

  const parsed = MessageSchema.safeParse({
    body: formData.get('body'),
    kind: formData.get('kind') ?? 'TEXT',
    attachmentUrl: formData.get('attachmentUrl') ?? '',
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'That message cannot be sent.' };
  }
  const msg = {
    kind: parsed.data.kind,
    body: parsed.data.body,
    attachmentUrl: parsed.data.attachmentUrl || null,
  };

  return 'threadId' in to
    ? sendToThread(user.id, to.threadId, msg)
    : sendToEveryone(user.id, to.everyoneIn, msg);
}

async function sendToThread(
  userId: string,
  threadId: string,
  msg: ParsedMessage,
): Promise<SendMessageResult> {
  const t = await findThread(threadId, userId);
  if (!t) return NO_ACCESS;
  const closed = (reason: ClosedReason): SendMessageResult => ({
    ok: false,
    error: CLOSED_COPY[reason][t.party],
  });
  if (t.closed) return closed(t.closed);
  if (msg.kind === 'INTERVIEW_DETAILS' && t.party !== 'COMPANY') {
    return { ok: false, error: 'Only the employer can send interview details.' };
  }

  try {
    const refused = await db.$transaction(async (tx) => {
      await lockForSend(tx, t.chatArea, [t.id]);
      // What was open above may have closed before the locks were held.
      const now = await findThread(threadId, userId, tx);
      if (!now) return NO_ACCESS;
      if (now.closed) return closed(now.closed);
      await appendMessage(tx, [t.id], userId, msg, null);
      return null;
    });
    if (refused) return refused;
  } catch (err) {
    if (err instanceof NotVerified) return closed('EMPLOYER_UNVERIFIED');
    throw err;
  }

  // Outside the message's transaction: a failure here must not make the sender
  // retry a message that was already posted.
  const area = t.chatArea;
  const [recipientId, message] =
    t.party === 'COMPANY'
      ? [t.candidateId, `${companyNameOf(area)} sent you a message about “${area.title}”.`]
      : // Stored, so it outlives what the company may see of the candidate: an
        // upheld report, or an account deleted. The link opens who it is.
        [area.companyId, `A candidate replied in “${area.title}”.`];
  try {
    const notified = await notifyChatMessage(
      [{ userId: recipientId, threadId: t.id }],
      area.id,
      message,
    );
    for (const id of notified) updateTag(tags.notifications(id));
  } catch (err) {
    logger.warn({ err, threadId: t.id }, 'chat message notification failed (non-blocking)');
  }

  // Metadata only — message content is sensitive and high-volume.
  logger.info({ threadId: t.id, senderId: userId, kind: msg.kind }, 'chat message sent');
  return { ok: true };
}

// A broadcast lands only in threads open at this moment: a candidate rejected,
// gone, or shortlisted later never sees it.
async function sendToEveryone(
  userId: string,
  areaId: string,
  msg: ParsedMessage,
): Promise<SendMessageResult> {
  const area = await companyArea(areaId, userId);
  if (!area) return NO_ACCESS;
  const isOpen = (t: InboxThread) => t.closed === null;
  const open = (await areaThreads(area)).filter(isOpen).map((t) => t.id);
  if (open.length === 0) return NOTHING_OPEN;

  let sent: InboxThread[];
  try {
    sent = await db.$transaction(async (tx) => {
      await lockForSend(tx, area, open);
      const now = await companyArea(areaId, userId, tx);
      if (!now) return [];
      // Only what is locked: a thread opened since waits for the next message.
      const still = (await areaThreads(now, tx)).filter((t) => isOpen(t) && open.includes(t.id));
      if (still.length > 0) {
        const ids = still.map((t) => t.id);
        await appendMessage(tx, ids, userId, msg, randomUUID());
      }
      return still;
    });
  } catch (err) {
    if (err instanceof NotVerified) {
      return { ok: false, error: CLOSED_COPY.EMPLOYER_UNVERIFIED.COMPANY };
    }
    throw err;
  }
  if (sent.length === 0) return NOTHING_OPEN;

  try {
    const notified = await notifyChatMessage(
      sent.map((t) => ({ userId: t.candidateId, threadId: t.id })),
      area.id,
      `${companyNameOf(area)} posted in “${area.title}”.`,
    );
    for (const id of notified) updateTag(tags.notifications(id));
  } catch (err) {
    logger.warn({ err, areaId }, 'chat broadcast notification failed (non-blocking)');
  }

  logger.info(
    { areaId, senderId: userId, kind: msg.kind, threads: sent.length },
    'chat broadcast sent',
  );
  return { ok: true };
}

class Unchanged extends Error {}

// The candidate sets their own thread's leave mark. Leaving closes sends both
// ways and keeps the thread readable; only the candidate can reopen it.
async function setLeft(threadId: string, left: boolean): Promise<void> {
  const user = await requireRole('JOB_SEEKER');
  const id = z.string().uuid().parse(threadId);
  try {
    await withAudit(
      await auditCtx(user.id),
      {
        action: left ? 'CHAT_PARTICIPANT_REMOVED' : 'CHAT_PARTICIPANT_ADDED',
        entity: 'chat_thread',
        entityId: id,
        after: () => ({ userId: user.id }),
      },
      async (tx) => {
        const { count } = await tx.chatThread.updateMany({
          where: { id, candidateId: user.id, candidateLeftAt: left ? null : { not: null } },
          data: { candidateLeftAt: left ? new Date() : null },
        });
        // Roll back the audit row: nothing changed.
        if (count === 0) throw new Unchanged();
      },
    );
  } catch (err) {
    if (!(err instanceof Unchanged)) throw err;
  }
  redirect(`/jobseeker/chats/${id}`);
}

export async function leaveChat(threadId: string): Promise<void> {
  return setLeft(threadId, true);
}

export async function reopenChat(threadId: string): Promise<void> {
  return setLeft(threadId, false);
}
