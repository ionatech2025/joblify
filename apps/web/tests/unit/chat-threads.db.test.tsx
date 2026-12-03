import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ApplicationStatus } from '@prisma/client';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// When a conversation opens, closes and reopens, on real rows and through the
// real status action: the rules are Prisma filters and locks a mocked client
// cannot vouch for. Skips without TEST_DATABASE_URL; see docs/TESTING.md.

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
  return {
    user: { id: '', userType: '', plan: 'PRO' },
    stop: (kind: string, url = '') => {
      throw new Error(`${kind}${url && ` ${url}`}`);
    },
  };
});

vi.mock('@/lib/auth', () => ({
  requireUser: async () => m.user,
  currentUser: async () => m.user,
  requireRole: async (role: string) =>
    m.user.userType === role ? m.user : m.stop('WRONG_ROLE', role),
  assertPlan: (u: { plan: string }) => u.plan === 'PRO' || m.stop('PLAN_REQUIRED'),
  AuthError: class extends Error {},
}));
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: async () => ({ success: true }) }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/email/resend', () => ({
  sendEmail: vi.fn(),
  isEmailSuppressed: vi.fn(),
  EMAIL_FROM: 'x',
}));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: vi.fn() }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  notFound: () => m.stop('NOT_FOUND'),
  redirect: (url: string) => m.stop('REDIRECT', url),
  unstable_rethrow: () => {},
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useSelectedLayoutSegment: () => null,
}));

import { db } from '@/lib/db';
import {
  addVirtualInternToChat,
  leaveChat,
  openChatThread,
  reopenChat,
  sendChatMessage,
} from '@/app/actions/chat';
import { closeOpenApplications } from '@/lib/applications/close-open';
import { updateApplicantStatus } from '@/app/actions/update-applicant-status';
import { viewThread, type ClosedReason } from '@/lib/chat/thread';
import { buildGdprExport } from '@/workflows/gdpr-export.workflow';
import { GET } from '@/app/api/v1/chats/[id]/messages/route';
import SeekerThreadPage from '@/app/(authenticated)/jobseeker/chats/[id]/page';
import CompanyAreaLayout from '@/app/company/chats/[id]/layout';
import CompanyEveryonePage from '@/app/company/chats/[id]/page';
import CompanyThreadPage from '@/app/company/chats/[id]/[threadId]/page';
import CompanyChatsPage from '@/app/company/chats/page';
import { loadNotifications } from '@/lib/notifications/load';
import { chatWorld } from './helpers/chat-world';
import { messageForm } from './helpers/message-form';

type Person = { id: string; userType: string; plan: string; name: string };

const world = chatWorld();
let acme: Person;
let seq = 0;

const as = (p: Person) => Object.assign(m.user, { id: p.id, userType: p.userType, plan: p.plan });

async function html(node: () => Promise<ReactNode>): Promise<string> {
  try {
    const { prelude } = await prerender(
      <QueryClientProvider client={new QueryClient()}>{await node()}</QueryClientProvider>,
    );
    return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
  } catch (err) {
    return `refused: ${(err as Error).message}`;
  }
}

const poll = async (p: Person, id: string) => {
  as(p);
  return (await GET(new Request('http://t/'), { params: Promise.resolve({ id }) })).status;
};

const say = async (p: Person, threadId: string, body = 'hi', kind = 'TEXT', link = '') => {
  as(p);
  return sendChatMessage({ threadId }, null, messageForm(body, kind, link));
};

const seekerPage = (p: Person, id: string) => {
  as(p);
  return html(() => SeekerThreadPage({ params: Promise.resolve({ id }) }) as Promise<ReactNode>);
};

const companyPage = (areaId: string, threadId: string) => {
  as(acme);
  return html(
    () =>
      CompanyThreadPage({
        params: Promise.resolve({ id: areaId, threadId }),
      }) as Promise<ReactNode>,
  );
};

/** A fresh job with one applicant at `status`, moved by the real status action. */
async function applicant(status: ApplicationStatus = 'SUBMITTED') {
  const n = ++seq;
  const seeker: Person = await world.seeker(`Cand${n}`);
  const job = await world.job(acme.id, `Role ${n}`);
  const applicationId = await world.apply(job.jobId, seeker.id, 'SUBMITTED');
  const move = async (to: ApplicationStatus, from: ApplicationStatus) => {
    as(acme);
    expect(await updateApplicantStatus(applicationId, to, from)).toMatchObject({ ok: true });
  };
  if (status !== 'SUBMITTED') await move(status, 'SUBMITTED');
  const thread = () =>
    db.chatThread.findUnique({
      where: { chatAreaId_candidateId: { chatAreaId: job.areaId, candidateId: seeker.id } },
    });
  return { seeker, ...job, applicationId, move, thread };
}

async function chatting() {
  const a = await applicant('SHORTLISTED');
  const threadId = (await a.thread())!.id;
  expect(await say(acme, threadId, `welcome ${threadId}`)).toEqual({ ok: true });
  return { ...a, threadId };
}

const closed = async (threadId: string, reader: string): Promise<ClosedReason | null> => {
  const v = await viewThread(threadId, reader);
  if (!v || v.moderated) throw new Error('not readable');
  return v.closed;
};

const removeJob = (jobId: string) =>
  db.$transaction(async (tx) => {
    await tx.jobPost.update({
      where: { id: jobId },
      data: { status: 'ARCHIVED', deletedAt: new Date() },
    });
    await closeOpenApplications(tx, jobId);
  });

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat threads (real SQL)', () => {
  beforeAll(async () => {
    acme = await world.company('Acme');
  });
  afterAll(() => world.cleanup());

  it('opens one private thread on shortlist, tells the candidate once, and adds none later', async () => {
    const a = await applicant('SHORTLISTED');
    const thread = (await a.thread())!;
    await a.move('INTERVIEW_SCHEDULED', 'SHORTLISTED');
    expect((await a.thread())!.id).toBe(thread.id);
    const told = await db.notification.findMany({
      where: { userId: a.seeker.id, kind: 'CHAT_AREA_ADDED' },
    });
    expect(told.map((n) => n.payload)).toEqual([
      {
        chatThreadId: thread.id,
        areaId: a.areaId,
        message: expect.stringContaining('Acme'),
      },
    ]);
  });

  it('opens no thread for an applicant who is not shortlisted, nor for a non-PRO company', async () => {
    const viewed = await applicant('VIEWED');
    expect(await viewed.thread()).toBeNull();
    as(acme);
    expect(await openChatThread(viewed.areaId, viewed.seeker.id)).toMatchObject({ ok: false });

    const free = await applicant();
    as({ ...acme, plan: 'FREE' });
    expect(
      await updateApplicantStatus(free.applicationId, 'SHORTLISTED', 'SUBMITTED'),
    ).toMatchObject({ ok: true });
    expect(await free.thread()).toBeNull();
    await expect(openChatThread(free.areaId, free.seeker.id)).rejects.toThrow('PLAN_REQUIRED');
    expect(await free.thread()).toBeNull();
  });

  it('closes both ways on rejection, keeps the candidate’s record, and reopens on a re-shortlist', async () => {
    const a = await chatting();
    await a.move('REJECTED', 'SHORTLISTED');
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
    expect(await say(a.seeker, a.threadId)).toMatchObject({ ok: false });
    const page = await seekerPage(a.seeker, a.threadId);
    expect(page).toContain(`welcome ${a.threadId}`);
    expect(page).toContain('only while you are shortlisted or further');
    expect(page).not.toContain('name="body"');
    expect(await companyPage(a.areaId, a.threadId)).not.toContain('name="body"');

    await a.move('SHORTLISTED', 'REJECTED');
    expect(await say(acme, a.threadId)).toEqual({ ok: true });
    expect(await say(a.seeker, a.threadId)).toEqual({ ok: true });
  });

  it('closes on withdrawal and keeps the candidate’s record', async () => {
    const a = await chatting();
    await db.jobApplication.update({
      where: { id: a.applicationId },
      data: { status: 'WITHDRAWN' },
    });
    expect(await closed(a.threadId, a.seeker.id)).toBe('NOT_IN_PROCESS');
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
  });

  it('lets only the candidate undo leaving; the company can neither write nor pull them back', async () => {
    const a = await chatting();
    as(a.seeker);
    await expect(leaveChat(a.threadId)).rejects.toThrow(`REDIRECT /jobseeker/chats/${a.threadId}`);
    expect(await closed(a.threadId, a.seeker.id)).toBe('CANDIDATE_LEFT');
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
    expect(await say(a.seeker, a.threadId)).toMatchObject({ ok: false });

    as(acme);
    await expect(openChatThread(a.areaId, a.seeker.id)).rejects.toThrow(a.threadId);
    await a.move('REJECTED', 'SHORTLISTED');
    await a.move('SHORTLISTED', 'REJECTED');
    expect(await closed(a.threadId, a.seeker.id)).toBe('CANDIDATE_LEFT');
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });

    const page = await seekerPage(a.seeker, a.threadId);
    expect(page).toContain(`welcome ${a.threadId}`);
    expect(page).toContain('Reopen chat');
    as(a.seeker);
    await expect(reopenChat(a.threadId)).rejects.toThrow('REDIRECT');
    expect(await say(acme, a.threadId)).toEqual({ ok: true });
    expect(await seekerPage(a.seeker, a.threadId)).toContain('Leave chat');
  });

  it('keeps a moderated job’s warning for the candidate and nothing for the company (issue #138)', async () => {
    const a = await chatting();
    expect(await say(a.seeker, a.threadId, 'thank you')).toEqual({ ok: true });
    as(acme);
    await sendChatMessage({ everyoneIn: a.areaId }, null, messageForm(`posted ${a.threadId}`));
    await removeJob(a.jobId);
    await db.jobReport.create({ data: { jobPostId: a.jobId, reason: 'SCAM', status: 'ACTIONED' } });

    expect(await viewThread(a.threadId, acme.id)).toEqual({ moderated: true, party: 'COMPANY' });
    expect(await poll(acme, a.threadId)).toBe(404);
    const params = Promise.resolve({ id: a.areaId });
    as(acme);
    const inbox = await html(() => CompanyAreaLayout({ params, children: <p>pane</p> }));
    expect(inbox).toContain('removed after a safety review');
    const everyone = await html(() => CompanyEveryonePage({ params }) as Promise<ReactNode>);
    for (const surface of [inbox, everyone, await companyPage(a.areaId, a.threadId)]) {
      expect(surface).not.toContain(a.seeker.name);
      expect(surface).not.toContain(a.threadId);
      expect(surface).not.toMatch(/refused|pane/);
    }
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
    as(acme);
    expect(
      await sendChatMessage({ everyoneIn: a.areaId }, null, messageForm('still here')),
    ).toMatchObject({ ok: false });

    // Already stored before the report was upheld, and kept for the company's inbox and export.
    const stored = JSON.stringify([
      await loadNotifications(acme.id),
      (await buildGdprExport({ userId: acme.id })).json,
    ]);
    expect(stored).toContain(`A candidate replied in “${a.title}”.`);
    expect(stored).not.toContain(a.seeker.name);

    expect(await poll(a.seeker, a.threadId)).toBe(200);
    const page = await seekerPage(a.seeker, a.threadId);
    expect(page).toContain('This job was removed after a safety review.');
    expect(page).toContain('Do not send money or personal documents');
    expect(page).toContain(`welcome ${a.threadId}`);
    expect(page.indexOf('safety review')).toBeLessThan(page.indexOf(`welcome ${a.threadId}`));
    expect(await say(a.seeker, a.threadId)).toMatchObject({ ok: false });
  });

  it('starts no chat on a job that was removed, and answers the same for every candidate', async () => {
    for (const moderated of [true, false]) {
      const a = await chatting();
      const hired: Person = await world.seeker(`Cand${++seq}`);
      await world.apply(a.jobId, hired.id, 'HIRED');
      const unknown: Person = await world.seeker(`Cand${++seq}`);
      await removeJob(a.jobId);
      if (moderated) {
        await db.jobReport.create({
          data: { jobPostId: a.jobId, reason: 'SCAM', status: 'ACTIONED' },
        });
      }
      as(acme);
      const params = Promise.resolve({ id: a.areaId });
      const inbox = await html(() => CompanyAreaLayout({ params, children: null }));
      expect(inbox).not.toContain(hired.name);
      const refusals = [];
      for (const p of moderated ? [hired, unknown, a.seeker] : [hired, unknown]) {
        refusals.push(await openChatThread(a.areaId, p.id));
      }
      expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
      expect(refusals[0]).toMatchObject({ ok: false });
      expect(await db.chatThread.count({ where: { chatAreaId: a.areaId } })).toBe(1);
      expect(await db.notification.count({ where: { userId: hired.id } })).toBe(0);
    }
  });

  it('counts on the chats list what the inbox shows, and nothing for a moderated job', async () => {
    const co: Person = await world.company('Counted');
    const job = await world.job(co.id, 'Counted role');
    const second = await world.job(co.id, 'Second role');
    const start = async (at: { jobId: string; areaId: string }, seeker: Person, writes = true) => {
      const applicationId = await world.apply(at.jobId, seeker.id, 'SHORTLISTED');
      as(co);
      await openChatThread(at.areaId, seeker.id).catch(() => {});
      const t = await db.chatThread.findFirstOrThrow({
        where: { candidateId: seeker.id, chatAreaId: at.areaId },
      });
      if (writes) expect(await say(seeker, t.id)).toEqual({ ok: true });
      return applicationId;
    };
    const both: Person = await world.seeker(`Both${++seq}`);
    await start(job, both);
    const other = await start(second, both);
    const rejected = await start(job, await world.seeker(`Closed${++seq}`));
    await start(job, await world.seeker(`Quiet${++seq}`), false);
    await db.jobApplication.update({ where: { id: rejected }, data: { status: 'REJECTED' } });

    /** A role's conversations, awaiting reply and last activity. */
    const row = async (title: string) => {
      as(co);
      const page = await html(() => CompanyChatsPage() as Promise<ReactNode>);
      const tr = page.split('<tr').find((r) => r.includes(title))!;
      const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)];
      return cells.slice(2, 5).map((c) => c[1]!.replace(/<[^>]*>/g, '').trim());
    };
    // The closed conversation waits for nothing, and each role counts its own.
    expect((await row('Counted role')).slice(0, 2)).toEqual(['3', '1']);
    expect((await row('Second role')).slice(0, 2)).toEqual(['1', '1']);
    await db.jobApplication.update({ where: { id: other }, data: { status: 'REJECTED' } });
    expect((await row('Counted role')).slice(0, 2)).toEqual(['3', '1']);
    expect((await row('Second role')).slice(0, 2)).toEqual(['1', '0']);

    await removeJob(job.jobId);
    await db.jobReport.create({
      data: { jobPostId: job.jobId, reason: 'SCAM', status: 'ACTIONED' },
    });
    expect(await row('Counted role')).toEqual(['—', '—', '—']);
  });

  it('does not call it a safety review when the company removed its own job', async () => {
    const a = await chatting();
    await removeJob(a.jobId);
    const page = await seekerPage(a.seeker, a.threadId);
    expect(page).toContain('This job was removed, so this chat is closed to new messages.');
    expect(page).not.toContain('safety review');
    expect(await companyPage(a.areaId, a.threadId)).toContain(`welcome ${a.threadId}`);
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
  });

  it('closes every chat of a company whose verification was revoked, with the warning', async () => {
    const a = await chatting();
    const other = await applicant('SHORTLISTED');
    const revoke = (verificationStatus: 'REJECTED' | 'VERIFIED') =>
      db.companyProfile.update({ where: { userId: acme.id }, data: { verificationStatus } });
    await revoke('REJECTED');
    try {
      expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
      expect(await say(a.seeker, a.threadId)).toMatchObject({ ok: false });
      await db.chatThread.deleteMany({ where: { candidateId: other.seeker.id } });
      as(acme);
      expect(await openChatThread(other.areaId, other.seeker.id)).toMatchObject({ ok: false });
      expect(await other.thread()).toBeNull();
      const page = await seekerPage(a.seeker, a.threadId);
      expect(page).toContain('This employer is no longer verified on Joblify.');
      expect(page).toContain('Do not send money or personal documents');
    } finally {
      await revoke('VERIFIED');
    }
  });

  it('hides a candidate who deleted their account, and lets nobody write to them', async () => {
    const a = await chatting();
    await db.user.update({ where: { id: a.seeker.id }, data: { deletedAt: new Date() } });
    expect(await viewThread(a.threadId, acme.id)).toBeNull();
    expect(await poll(acme, a.threadId)).toBe(404);
    expect(await companyPage(a.areaId, a.threadId)).toBe('refused: NOT_FOUND');
    as(acme);
    const inbox = await html(() =>
      CompanyAreaLayout({ params: Promise.resolve({ id: a.areaId }), children: null }),
    );
    expect(inbox).toContain('Everyone');
    expect(inbox).not.toContain(a.seeker.name);
    expect(await say(acme, a.threadId)).toMatchObject({ ok: false });
    await db.jobApplication.deleteMany({ where: { jobSeekerId: a.seeker.id } });
    await db.user.delete({ where: { id: a.seeker.id } });
    expect(await db.chatThread.findUnique({ where: { id: a.threadId } })).toBeNull();
  });

  it('sends a message to everyone only to the conversations open at that moment', async () => {
    const a = await chatting();
    const join = async (status: ApplicationStatus) => {
      const s: Person = await world.seeker(`Also${++seq}`);
      const applicationId = await world.apply(a.jobId, s.id, 'SHORTLISTED');
      as(acme);
      const redirect = await openChatThread(a.areaId, s.id).catch((e: Error) => e.message);
      const threadId = String(redirect).split('/').at(-1)!;
      await db.jobApplication.update({ where: { id: applicationId }, data: { status } });
      return { seeker: s, threadId };
    };
    const open = await join('OFFER_EXTENDED');
    const rejected = await join('REJECTED');
    const left = await join('SHORTLISTED');
    as(left.seeker);
    await leaveChat(left.threadId).catch(() => {});

    as(acme);
    expect(await sendChatMessage({ everyoneIn: a.areaId }, null, messageForm('to all'))).toEqual({
      ok: true,
    });
    const later = await join('SHORTLISTED');

    const got = async (t: { threadId: string; seeker: Person }) =>
      JSON.stringify(await viewThread(t.threadId, t.seeker.id)).includes('"body":"to all"');
    expect(await got(a)).toBe(true);
    expect(await got(open)).toBe(true);
    expect(await got(rejected)).toBe(false);
    expect(await got(left)).toBe(false);
    expect(await got(later)).toBe(false);
  });

  it('keeps interview details to the employer and lets a candidate share material', async () => {
    const a = await chatting();
    expect(await say(a.seeker, a.threadId, 'Friday 10:00', 'INTERVIEW_DETAILS')).toMatchObject({
      ok: false,
    });
    expect(
      await say(a.seeker, a.threadId, 'portfolio', 'MATERIAL', 'https://x.test/me.pdf'),
    ).toEqual({ ok: true });
    expect(await say(acme, a.threadId, 'Friday 10:00', 'INTERVIEW_DETAILS')).toEqual({ ok: true });
    expect(await say(acme, a.threadId, 'x', 'MATERIAL', 'javascript:alert(1)')).toMatchObject({
      ok: false,
    });
    const kinds = await db.chatThreadMessage.findMany({
      where: { threadId: a.threadId },
      orderBy: { createdAt: 'asc' },
      select: { kind: true },
    });
    expect(kinds.map((k) => k.kind)).toEqual(['TEXT', 'MATERIAL', 'INTERVIEW_DETAILS']);
  });

  it('opens an intern thread only with a subscription, and closes it when they unsubscribe', async () => {
    const intern: Person = await world.seeker('Intern', 'VIRTUAL_INTERN');
    const employable: Person = await world.seeker('Employable');
    await world.subscribe(acme.id, employable.id);
    as(acme);
    expect(await addVirtualInternToChat(intern.id)).toMatchObject({ ok: false });
    expect(await addVirtualInternToChat(employable.id)).toMatchObject({ ok: false });
    expect(
      await db.chatThread.count({ where: { candidateId: { in: [intern.id, employable.id] } } }),
    ).toBe(0);

    const sub = await world.subscribe(acme.id, intern.id);
    as(acme);
    expect(await addVirtualInternToChat(intern.id)).toMatchObject({ ok: true });
    expect(await addVirtualInternToChat(intern.id)).toMatchObject({ ok: true });
    const [thread, ...more] = await db.chatThread.findMany({ where: { candidateId: intern.id } });
    expect(more).toEqual([]);
    expect(await say(intern, thread!.id)).toEqual({ ok: true });

    await db.companySubscription.delete({ where: { id: sub.id } });
    expect(await closed(thread!.id, intern.id)).toBe('NOT_SUBSCRIBED');
    expect(await say(acme, thread!.id)).toMatchObject({ ok: false });
  });

  it('starts one thread when two starts race', async () => {
    const a = await applicant();
    await db.jobApplication.update({
      where: { id: a.applicationId },
      data: { status: 'SHORTLISTED' },
    });
    as(acme);
    const both = await Promise.allSettled([
      openChatThread(a.areaId, a.seeker.id),
      openChatThread(a.areaId, a.seeker.id),
    ]);
    const id = (await a.thread())!.id;
    for (const r of both) expect(String((r as PromiseRejectedResult).reason)).toContain(id);
    expect(
      await db.notification.count({ where: { userId: a.seeker.id, kind: 'CHAT_AREA_ADDED' } }),
    ).toBe(1);
  });

  it('exports a candidate’s own conversation with both sides of it, and no one else’s', async () => {
    const a = await chatting();
    const b: Person = await world.seeker(`Peer${++seq}`);
    await world.apply(a.jobId, b.id, 'SHORTLISTED');
    as(acme);
    const peerThread = String(await openChatThread(a.areaId, b.id).catch((e: Error) => e.message))
      .split('/')
      .at(-1)!;
    await say(acme, peerThread, `only for ${b.name}`);
    await say(a.seeker, a.threadId, `from ${a.seeker.name}`);
    const data = JSON.parse((await buildGdprExport({ userId: a.seeker.id })).json);
    expect(data.user.chatThreads).toHaveLength(1);
    expect(data.user.chatThreads[0].messages.map((x: { body: string }) => x.body)).toEqual([
      `welcome ${a.threadId}`,
      `from ${a.seeker.name}`,
    ]);
    expect(data.chatMessagesSent.map((x: { body: string }) => x.body)).toEqual([
      `from ${a.seeker.name}`,
    ]);
    expect(JSON.stringify(data)).not.toContain(b.name);
  });

  it('puts the conversation where the candidate wrote last on top, as awaiting a reply', async () => {
    const a = await chatting();
    const b: Person = await world.seeker(`Second${++seq}`);
    await world.apply(a.jobId, b.id, 'SHORTLISTED');
    as(acme);
    const second = String(await openChatThread(a.areaId, b.id).catch((e: Error) => e.message))
      .split('/')
      .at(-1)!;
    await say(acme, second);
    expect(await say(a.seeker, a.threadId, 'a question')).toEqual({ ok: true });
    as(acme);
    const inbox = () =>
      html(() => CompanyAreaLayout({ params: Promise.resolve({ id: a.areaId }), children: null }));
    const before = await inbox();
    expect(before.indexOf(a.threadId)).toBeLessThan(before.indexOf(second));
    expect(before.split('Awaiting your reply').length - 1).toBe(1);
    await say(acme, a.threadId, 'an answer');
    expect(await inbox()).not.toContain('Awaiting your reply');
  });

  it('sends a room-era link to the reader’s own thread, and a stranger’s to not found', async () => {
    const a = await chatting();
    const stranger: Person = await world.seeker(`Stranger${++seq}`);
    expect(await seekerPage(a.seeker, a.areaId)).toBe(
      `refused: REDIRECT /jobseeker/chats/${a.threadId}`,
    );
    expect(await seekerPage(stranger, a.areaId)).toBe('refused: NOT_FOUND');
    expect(await seekerPage(stranger, randomUUID())).toBe('refused: NOT_FOUND');
    expect(await seekerPage(a.seeker, 'not-a-uuid')).toBe('refused: NOT_FOUND');
    as(acme);
    expect(
      await html(
        () =>
          CompanyEveryonePage({ params: Promise.resolve({ id: a.areaId }) }) as Promise<ReactNode>,
      ),
    ).toContain('Send to all 1 open conversation');
  });
});
