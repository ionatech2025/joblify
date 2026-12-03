import { Prisma, type ApplicationStatus, type ChatMessageKind } from '@prisma/client';
import { db } from '@/lib/db';
import { CHAT_JOIN_STATUSES } from '@/lib/applications/transitions';
import { lockVerified } from '@/lib/companies/verified';
import {
  LATEST_MESSAGES_TAKE,
  personName,
  toChatMessages,
  type ChatMessageDTO,
} from '@/app/components/chat/latest-messages';

// The one owner of chat reads, rules and writes. A thread is a conversation
// between a chat area's company and one candidate; no row can name a third
// reader, so who may read is "is this one of the two parties", and every other
// rule is closedReason() over facts loaded with the same select everywhere.

export type ChatParty = 'COMPANY' | 'CANDIDATE';

export type ThreadFacts = {
  partyDeleted: boolean;
  companyVerified: boolean;
  candidateLeft: boolean;
  context:
    | { kind: 'JOB'; jobRemoved: boolean; moderated: boolean; status: ApplicationStatus | null }
    | { kind: 'VIRTUAL_INTERN'; subscribed: boolean };
};

// Checked in this order; the first that applies is the reason. A removed or
// moderated job comes before NOT_IN_PROCESS because removing a job closes its
// applications as REJECTED, and its candidates must still see why.
const CLOSES = {
  PARTY_DELETED: (f: ThreadFacts) => f.partyDeleted,
  EMPLOYER_UNVERIFIED: (f: ThreadFacts) => !f.companyVerified,
  JOB_MODERATED: (f: ThreadFacts) => f.context.kind === 'JOB' && f.context.moderated,
  JOB_REMOVED: (f: ThreadFacts) => f.context.kind === 'JOB' && f.context.jobRemoved,
  CANDIDATE_LEFT: (f: ThreadFacts) => f.candidateLeft,
  NOT_IN_PROCESS: (f: ThreadFacts) =>
    f.context.kind === 'JOB' &&
    !(f.context.status !== null && CHAT_JOIN_STATUSES.includes(f.context.status)),
  NOT_SUBSCRIBED: (f: ThreadFacts) => f.context.kind === 'VIRTUAL_INTERN' && !f.context.subscribed,
};

export type ClosedReason = keyof typeof CLOSES;

/** Pure. null means both parties may send. */
export function closedReason(f: ThreadFacts): ClosedReason | null {
  for (const reason of Object.keys(CLOSES) as ClosedReason[]) {
    if (CLOSES[reason](f)) return reason;
  }
  return null;
}

/** What each party is told about a closed thread. Exhaustive: a new reason fails tsc until worded. */
export const CLOSED_COPY: Record<ClosedReason, Record<ChatParty, string>> = {
  PARTY_DELETED: {
    CANDIDATE: 'This employer’s account was deleted, so this chat is closed to new messages.',
    COMPANY: 'This candidate’s account was deleted, so this chat is closed to new messages.',
  },
  EMPLOYER_UNVERIFIED: {
    CANDIDATE:
      'This employer is no longer verified on Joblify. They can no longer message you here. Do not send money or personal documents to anyone who contacts you about them.',
    COMPANY: 'Your company is no longer verified, so this chat is closed to new messages.',
  },
  JOB_MODERATED: {
    CANDIDATE:
      'This job was removed after a safety review. The employer can no longer message you here. Do not send money or personal documents to anyone who contacts you about it.',
    COMPANY: 'This job was removed after a safety review, so its chats are closed.',
  },
  JOB_REMOVED: {
    CANDIDATE: 'This job was removed, so this chat is closed to new messages.',
    COMPANY: 'This job was removed, so this chat is closed to new messages.',
  },
  CANDIDATE_LEFT: {
    CANDIDATE: 'You left this chat, so neither of you can send messages. Reopen it to continue.',
    COMPANY: 'This candidate left the chat. Only they can reopen it.',
  },
  NOT_IN_PROCESS: {
    CANDIDATE:
      'This chat is open only while you are shortlisted or further, so it is closed to new messages.',
    COMPANY:
      'This chat is open only while the candidate is shortlisted or further, so it is closed to new messages.',
  },
  NOT_SUBSCRIBED: {
    CANDIDATE:
      'You no longer follow this company as a virtual intern, so this chat is closed to new messages.',
    COMPANY: 'This intern no longer subscribes to your company, so this chat is closed.',
  },
};

/** The company inbox's short label for a closed thread. */
export const CLOSED_LABEL: Record<ClosedReason, string> = {
  PARTY_DELETED: 'Closed',
  EMPLOYER_UNVERIFIED: 'Closed',
  JOB_MODERATED: 'Closed',
  JOB_REMOVED: 'Job removed',
  CANDIDATE_LEFT: 'Left',
  NOT_IN_PROCESS: 'Not shortlisted',
  NOT_SUBSCRIBED: 'Unsubscribed',
};

/** The reasons a candidate must read as a safety warning, not a plain notice. */
export const CLOSED_AS_WARNING: readonly ClosedReason[] = ['EMPLOYER_UNVERIFIED', 'JOB_MODERATED'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AREA_SELECT = {
  id: true,
  kind: true,
  title: true,
  companyId: true,
  company: {
    select: {
      deletedAt: true,
      companyProfile: { select: { companyName: true, slug: true, verificationStatus: true } },
    },
  },
  jobPost: {
    select: {
      id: true,
      title: true,
      slug: true,
      deletedAt: true,
      // Only an upheld report may be called a safety review: a company can also
      // delete its own job.
      reports: { where: { status: 'ACTIONED' as const }, select: { id: true }, take: 1 },
    },
  },
} satisfies Prisma.ChatAreaSelect;

type AreaRow = Prisma.ChatAreaGetPayload<{ select: typeof AREA_SELECT }>;

// The candidate's application for the area's job, and their virtual-intern
// subscription to the area's company, found through the area itself.
function candidateSelect(area: Prisma.ChatAreaWhereInput) {
  return {
    id: true,
    firstName: true,
    lastName: true,
    deletedAt: true,
    applications: {
      where: { jobPost: { chatArea: { is: area } } },
      select: { status: true },
      take: 1,
    },
    subscriptions: {
      where: {
        profileType: 'VIRTUAL_INTERN' as const,
        company: { chatAreasOwned: { some: area } },
      },
      select: { id: true },
      take: 1,
    },
  } satisfies Prisma.UserSelect;
}

type CandidateRow = Prisma.UserGetPayload<{ select: ReturnType<typeof candidateSelect> }>;

const MESSAGE_SELECT = {
  id: true,
  senderId: true,
  kind: true,
  body: true,
  attachmentUrl: true,
  broadcastId: true,
  createdAt: true,
  sender: { select: { firstName: true, lastName: true } },
} satisfies Prisma.ChatThreadMessageSelect;

export const companyNameOf = (area: AreaRow) =>
  area.company.companyProfile?.companyName ?? 'Company';

function isModerated(area: AreaRow): boolean {
  return (area.jobPost?.reports.length ?? 0) > 0;
}

function factsOf(
  area: AreaRow,
  thread: {
    candidateLeftAt: Date | null;
    candidate: Pick<CandidateRow, 'deletedAt' | 'applications' | 'subscriptions'>;
  },
): ThreadFacts {
  return {
    partyDeleted: Boolean(thread.candidate.deletedAt || area.company.deletedAt),
    companyVerified: area.company.companyProfile?.verificationStatus === 'VERIFIED',
    candidateLeft: thread.candidateLeftAt !== null,
    context:
      area.kind === 'JOB'
        ? {
            kind: 'JOB',
            jobRemoved: !area.jobPost || area.jobPost.deletedAt !== null,
            moderated: isModerated(area),
            status: thread.candidate.applications[0]?.status ?? null,
          }
        : { kind: 'VIRTUAL_INTERN', subscribed: thread.candidate.subscriptions.length > 0 },
  };
}

export type ThreadHeader = {
  threadId: string;
  areaId: string;
  areaKind: 'JOB' | 'VIRTUAL_INTERN';
  areaTitle: string;
  companyName: string;
  companySlug: string | null;
  job: { id: string; title: string; slug: string } | null;
  candidate: { id: string; name: string };
  stage: ApplicationStatus | null;
  left: boolean;
};

export type ThreadView =
  | { moderated: true; party: 'COMPANY' }
  | {
      moderated: false;
      party: ChatParty;
      header: ThreadHeader;
      closed: ClosedReason | null;
      messages: ChatMessageDTO[];
      truncated: boolean;
    };

function threadSelect(threadId: string) {
  return {
    id: true,
    candidateId: true,
    candidateLeftAt: true,
    candidate: { select: candidateSelect({ threads: { some: { id: threadId } } }) },
    chatArea: { select: AREA_SELECT },
  } satisfies Prisma.ChatThreadSelect;
}

const asParty = (threadId: string, userId: string): Prisma.ChatThreadWhereInput => ({
  id: threadId,
  OR: [{ candidateId: userId }, { chatArea: { companyId: userId } }],
});

/** The thread with its facts, or null when the user is not one of its two parties. */
export async function findThread(
  threadId: string,
  userId: string,
  client: Prisma.TransactionClient = db,
) {
  if (!UUID.test(threadId)) return null;
  const t = await client.chatThread.findFirst({
    where: asParty(threadId, userId),
    select: threadSelect(threadId),
  });
  if (!t) return null;
  const party: ChatParty = t.candidateId === userId ? 'CANDIDATE' : 'COMPANY';
  return { ...t, party, closed: closedReason(factsOf(t.chatArea, t)) };
}

/**
 * The only read gate (both thread pages, the poll). null when the caller is not
 * a party, or is the company and the candidate deleted their account (as on the
 * applicants page). A company reading a thread of a job removed after a report
 * gets only `moderated: true` (issue #138); its candidate keeps reading.
 */
export async function viewThread(threadId: string, userId: string): Promise<ThreadView | null> {
  if (!UUID.test(threadId)) return null;
  const t = await db.chatThread.findFirst({
    where: asParty(threadId, userId),
    select: {
      ...threadSelect(threadId),
      messages: {
        orderBy: { createdAt: 'desc' },
        take: LATEST_MESSAGES_TAKE,
        select: MESSAGE_SELECT,
      },
    },
  });
  if (!t) return null;
  const party: ChatParty = t.candidateId === userId ? 'CANDIDATE' : 'COMPANY';
  const area = t.chatArea;
  if (party === 'COMPANY') {
    if (t.candidate.deletedAt) return null;
    if (isModerated(area)) return { moderated: true, party };
  }
  const companyName = companyNameOf(area);
  return {
    moderated: false,
    party,
    closed: closedReason(factsOf(area, t)),
    header: {
      threadId: t.id,
      areaId: area.id,
      areaKind: area.kind,
      areaTitle: area.title,
      companyName,
      companySlug: area.company.companyProfile?.slug ?? null,
      job: area.jobPost
        ? { id: area.jobPost.id, title: area.jobPost.title, slug: area.jobPost.slug }
        : null,
      candidate: { id: t.candidate.id, name: personName(t.candidate) },
      stage: t.candidate.applications[0]?.status ?? null,
      left: t.candidateLeftAt !== null,
    },
    ...toChatMessages(t.messages, { companyId: area.companyId, companyName }),
  };
}

/** The candidate's own thread in an area: where a room-era link to the area now leads. */
export async function ownThreadIn(areaId: string, candidateId: string): Promise<string | null> {
  if (!UUID.test(areaId)) return null;
  const t = await db.chatThread.findUnique({
    where: { chatAreaId_candidateId: { chatAreaId: areaId, candidateId } },
    select: { id: true },
  });
  return t?.id ?? null;
}

/** One of the company's areas with what its inbox and Everyone pane need. */
export async function companyArea(
  areaId: string,
  companyId: string,
  client: Prisma.TransactionClient = db,
) {
  if (!UUID.test(areaId)) return null;
  const area = await client.chatArea.findFirst({
    where: { id: areaId, companyId },
    select: AREA_SELECT,
  });
  return area ? { ...area, moderated: isModerated(area) } : null;
}

/**
 * The chats list: each area with what its inbox would show. A moderated job's
 * area has no counts and no activity (issue #138).
 */
export async function companyAreas(companyId: string) {
  // shortcut: loads every unanswered thread of the company; past about 30,000 the query exceeds
  // Postgres's bind limit. Count in SQL per area when a company gets near that.
  const live = { candidate: { deletedAt: null } };
  const [areas, unanswered] = await Promise.all([
    db.chatArea.findMany({
      where: { companyId },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: { ...AREA_SELECT, updatedAt: true, _count: { select: { threads: { where: live } } } },
    }),
    db.chatThread.findMany({
      where: { ...live, chatArea: { companyId }, lastFromCandidate: true },
      select: {
        chatAreaId: true,
        candidateLeftAt: true,
        candidate: {
          select: {
            deletedAt: true,
            applications: {
              where: { jobPost: { companyId } },
              select: { status: true, jobPostId: true },
            },
            subscriptions: {
              where: { companyId, profileType: 'VIRTUAL_INTERN' },
              select: { id: true },
            },
          },
        },
      },
    }),
  ]);
  return areas.map((area) => ({
    id: area.id,
    title: area.title,
    kind: area.kind,
    jobTitle: area.jobPost?.title ?? null,
    activity: isModerated(area)
      ? null
      : {
          conversations: area._count.threads,
          awaiting: unanswered.filter((t) => {
            if (t.chatAreaId !== area.id) return false;
            const applications = t.candidate.applications.filter(
              (a) => a.jobPostId === area.jobPost?.id,
            );
            const candidate = { ...t.candidate, applications };
            return closedReason(factsOf(area, { ...t, candidate })) === null;
          }).length,
          updatedAt: area.updatedAt,
        },
  }));
}

export type InboxThread = {
  id: string;
  candidateId: string;
  name: string;
  stage: ApplicationStatus | null;
  closed: ClosedReason | null;
  lastMessageAt: Date | null;
  lastFromCandidate: boolean;
};

/** Every thread in an area whose candidate still has an account, newest activity first. */
export async function areaThreads(
  area: AreaRow,
  client: Prisma.TransactionClient = db,
): Promise<InboxThread[]> {
  const rows = await client.chatThread.findMany({
    where: { chatAreaId: area.id, candidate: { deletedAt: null } },
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    select: {
      id: true,
      candidateId: true,
      candidateLeftAt: true,
      lastMessageAt: true,
      lastFromCandidate: true,
      candidate: { select: candidateSelect({ id: area.id }) },
    },
  });
  return rows.map((t) => ({
    id: t.id,
    candidateId: t.candidateId,
    name: personName(t.candidate),
    stage: t.candidate.applications[0]?.status ?? null,
    closed: closedReason(factsOf(area, t)),
    lastMessageAt: t.lastMessageAt,
    lastFromCandidate: t.lastFromCandidate,
  }));
}

/** Why a company can start no thread in this area, or null. */
export function startClosed(area: AreaRow): string | null {
  if (area.kind !== 'JOB') return null;
  if (isModerated(area)) return CLOSED_COPY.JOB_MODERATED.COMPANY;
  return !area.jobPost || area.jobPost.deletedAt ? CLOSED_COPY.JOB_REMOVED.COMPANY : null;
}

/** Candidates the company could start a thread with in this area but has not. */
export async function startableCandidates(
  area: AreaRow,
): Promise<Array<{ userId: string; name: string }>> {
  if (startClosed(area)) return [];
  const live = { deletedAt: null, chatThreads: { none: { chatAreaId: area.id } } };
  const seekers =
    area.kind === 'JOB'
      ? area.jobPost
        ? (
            await db.jobApplication.findMany({
              where: {
                jobPostId: area.jobPost.id,
                status: { in: [...CHAT_JOIN_STATUSES] },
                jobSeeker: live,
              },
              orderBy: { appliedAt: 'desc' },
              take: 50,
              select: { jobSeeker: { select: { id: true, firstName: true, lastName: true } } },
            })
          ).map((a) => a.jobSeeker)
        : []
      : (
          await db.companySubscription.findMany({
            where: {
              companyId: area.companyId,
              profileType: 'VIRTUAL_INTERN',
              jobSeeker: { ...live, jobSeekerProfile: { is: { profileType: 'VIRTUAL_INTERN' } } },
            },
            orderBy: { createdAt: 'desc' },
            take: 50,
            select: { jobSeeker: { select: { id: true, firstName: true, lastName: true } } },
          })
        ).map((s) => s.jobSeeker);
  return seekers.map((s) => ({ userId: s.id, name: personName(s) }));
}

/** Everything the company sent to every open conversation, one row per broadcast, newest window. */
export async function areaBroadcasts(area: AreaRow) {
  const rows = await db.$queryRaw<
    Array<{
      id: string;
      senderId: string;
      kind: ChatMessageKind;
      body: string;
      attachmentUrl: string | null;
      broadcastId: string;
      createdAt: Date;
      firstName: string | null;
      lastName: string | null;
    }>
  >`
    SELECT b.* FROM (
      SELECT DISTINCT ON (m."broadcastId") m.id, m."senderId", m.kind, m.body, m."attachmentUrl",
             m."broadcastId", m."createdAt", u."firstName", u."lastName"
        FROM chat_thread_messages m
        JOIN chat_threads t ON t.id = m."threadId"
        JOIN users u ON u.id = m."senderId"
       WHERE t."chatAreaId" = ${area.id}::uuid AND m."broadcastId" IS NOT NULL
       ORDER BY m."broadcastId", m."createdAt"
    ) b
    ORDER BY b."createdAt" DESC
    LIMIT ${LATEST_MESSAGES_TAKE}`;
  return toChatMessages(
    rows.map(({ firstName, lastName, ...m }) => ({ ...m, sender: { firstName, lastName } })),
    { companyId: area.companyId, companyName: companyNameOf(area) },
  );
}

/** The candidate's notice that a company opened a thread with them. */
export function chatOpenedNotice(
  candidateId: string,
  thread: { id: string; chatAreaId: string },
  companyName: string,
  areaTitle: string,
): Prisma.NotificationUncheckedCreateInput {
  return {
    userId: candidateId,
    kind: 'CHAT_AREA_ADDED',
    payload: {
      chatThreadId: thread.id,
      areaId: thread.chatAreaId,
      message: `${companyName} opened a private chat with you about “${areaTitle}”.`,
    },
  };
}

const NOT_SHORTLISTED =
  "Only candidates you've shortlisted for this job can be messaged in its chat.";

/**
 * Idempotent on (chatAreaId, candidateId). Eligible: a JOB application in
 * CHAT_JOIN_STATUSES, or a virtual intern who subscribes to the company as one.
 * An existing thread is returned whatever its state: a company cannot reopen a
 * thread its candidate left.
 */
export async function ensureThread(
  tx: Prisma.TransactionClient,
  chatAreaId: string,
  candidateId: string,
): Promise<
  | { ok: true; created: boolean; thread: { id: string; chatAreaId: string } }
  | { ok: false; error: string }
> {
  const key = { chatAreaId_candidateId: { chatAreaId, candidateId } };
  const existing = await tx.chatThread.findUnique({
    where: key,
    select: { id: true, chatAreaId: true },
  });
  if (existing) return { ok: true, created: false, thread: existing };

  const [area, seeker] = await Promise.all([
    tx.chatArea.findUnique({
      where: { id: chatAreaId },
      select: { kind: true, companyId: true, jobPostId: true },
    }),
    tx.user.findFirst({
      where: { id: candidateId, userType: 'JOB_SEEKER', deletedAt: null },
      select: { jobSeekerProfile: { select: { profileType: true } } },
    }),
  ]);
  if (!area) return { ok: false, error: 'This chat no longer exists.' };
  if (!seeker) return { ok: false, error: 'Job seeker not found.' };

  if (area.kind === 'JOB') {
    // A lock, not a read: a rejection committing between this check and the
    // insert would otherwise leave a thread for a candidate no longer in the process.
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM job_applications
       WHERE "jobPostId" = ${area.jobPostId}::uuid
         AND "jobSeekerId" = ${candidateId}::uuid
         AND status::text IN (${Prisma.join(CHAT_JOIN_STATUSES)})
         FOR UPDATE`;
    if (rows.length === 0) return { ok: false, error: NOT_SHORTLISTED };
    // After the lock, which closeOpenApplications takes too: a removal has
    // either committed and is read here, or waits for this thread.
    const now = await companyArea(chatAreaId, area.companyId, tx);
    const gone = now && startClosed(now);
    if (gone) return { ok: false, error: gone };
  } else {
    if (seeker.jobSeekerProfile?.profileType !== 'VIRTUAL_INTERN') {
      return { ok: false, error: 'Only virtual-intern profiles can join a virtual-intern chat.' };
    }
    // Subscribing is the intern's consent to hear from the company as one.
    const subscribed = await tx.companySubscription.findUnique({
      where: {
        companyId_jobSeekerId_profileType: {
          companyId: area.companyId,
          jobSeekerId: candidateId,
          profileType: 'VIRTUAL_INTERN',
        },
      },
      select: { id: true },
    });
    if (!subscribed) {
      return {
        ok: false,
        error:
          'Only virtual interns who subscribe to your company can join its virtual-intern chat.',
      };
    }
  }

  const created = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO chat_threads ("chatAreaId", "candidateId")
    VALUES (${chatAreaId}::uuid, ${candidateId}::uuid)
    ON CONFLICT ("chatAreaId", "candidateId") DO NOTHING
    RETURNING id`;
  if (created[0]) return { ok: true, created: true, thread: { id: created[0].id, chatAreaId } };
  const winner = await tx.chatThread.findUniqueOrThrow({
    where: key,
    select: { id: true, chatAreaId: true },
  });
  return { ok: true, created: false, thread: winner };
}

/**
 * Holds still, until the transaction ends, what closedReason reads for these
 * threads of one area: the company's verification, each candidate's application
 * (or intern subscription), and the threads. A send reads the threads again
 * after this, so a close either committed first and is seen, or waits. Throws
 * NotVerified.
 *
 * The order is what keeps it clear of a deadlock: profile, then applications,
 * then threads, as updateApplicantStatus and resolveJobReport take them. Not
 * the job post: resolveJobReport holds that row while it waits for the profile.
 * Not FOR SHARE on threads: appendMessage updates them, and two senders holding
 * a share lock would wait for each other.
 */
export async function lockForSend(
  tx: Prisma.TransactionClient,
  area: { kind: 'JOB' | 'VIRTUAL_INTERN'; companyId: string },
  threadIds: string[],
): Promise<void> {
  await lockVerified(tx, area.companyId);
  if (area.kind === 'JOB') {
    await tx.$queryRaw`
      SELECT ja.id
        FROM job_applications ja
        JOIN chat_areas a ON a."jobPostId" = ja."jobPostId"
        JOIN chat_threads t ON t."chatAreaId" = a.id AND t."candidateId" = ja."jobSeekerId"
       WHERE t.id = ANY(${threadIds}::uuid[])
       ORDER BY ja.id
         FOR SHARE OF ja`;
  } else {
    await tx.$queryRaw`
      SELECT s.id
        FROM company_subscriptions s
        JOIN chat_areas a ON a."companyId" = s."companyId"
        JOIN chat_threads t ON t."chatAreaId" = a.id AND t."candidateId" = s."jobSeekerId"
       WHERE t.id = ANY(${threadIds}::uuid[]) AND s."profileType" = 'VIRTUAL_INTERN'
       ORDER BY s.id
         FOR SHARE OF s`;
  }
  await tx.$queryRaw`
    SELECT id FROM chat_threads WHERE id = ANY(${threadIds}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
}

export type ParsedMessage = { kind: ChatMessageKind; body: string; attachmentUrl: string | null };

/**
 * The single writer of thread messages: one row per thread, sharing
 * `broadcastId` when the company sends to several. Moves each thread's sort
 * keys and the area's updatedAt, in the caller's transaction, which holds
 * lockForSend and has read the threads again since.
 */
export async function appendMessage(
  tx: Prisma.TransactionClient,
  threadIds: string[],
  senderId: string,
  msg: ParsedMessage,
  broadcastId: string | null,
): Promise<void> {
  const now = new Date();
  await tx.chatThreadMessage.createMany({
    data: threadIds.map((threadId) => ({
      threadId,
      senderId,
      ...msg,
      broadcastId,
      createdAt: now,
    })),
  });
  await tx.chatThread.updateMany({
    where: { id: { in: threadIds }, candidateId: senderId },
    data: { lastMessageAt: now, lastFromCandidate: true },
  });
  await tx.chatThread.updateMany({
    where: { id: { in: threadIds }, candidateId: { not: senderId } },
    data: { lastMessageAt: now, lastFromCandidate: false },
  });
  await tx.chatArea.updateMany({
    where: { threads: { some: { id: { in: threadIds } } } },
    data: { updatedAt: now },
  });
}

/**
 * One unread CHAT_MESSAGE row per person per thread: a busy thread bumps that
 * row (notifications_unread_chat_thread_unique) instead of adding rows. The
 * payload carries the area as `areaId`, never `chatAreaId`, so these rows stay
 * out of the room-era index. Returns who was notified.
 */
export async function notifyChatMessage(
  recipients: Array<{ userId: string; threadId: string }>,
  areaId: string,
  message: string,
): Promise<string[]> {
  if (recipients.length === 0) return [];
  const payloads = recipients.map((r) =>
    JSON.stringify({ chatThreadId: r.threadId, areaId, message }),
  );
  const rows = await db.$queryRaw<{ userId: string }[]>`
    INSERT INTO "notifications" ("userId", "kind", "payload")
    SELECT r.u, 'CHAT_MESSAGE'::"NotificationKind", r.p::jsonb
      FROM unnest(${recipients.map((r) => r.userId)}::uuid[], ${payloads}::text[]) AS r(u, p)
    ON CONFLICT ("userId", ("payload" ->> 'chatThreadId'))
      WHERE "kind" = 'CHAT_MESSAGE' AND "readAt" IS NULL
    DO UPDATE SET "payload" = EXCLUDED."payload", "createdAt" = CURRENT_TIMESTAMP
    RETURNING "userId"`;
  return rows.map((r) => r.userId);
}
