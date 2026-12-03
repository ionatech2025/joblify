import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';

// A send racing the change that closes the conversation, on two connections.
// Whichever commits first decides: a message may land before the change, never
// after it. Skips without TEST_DATABASE_URL; see docs/TESTING.md.

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    // Room for every concurrent send below to hold its own connection.
    const pooled = `${url}${url.includes('?') ? '&' : '?'}connection_limit=30`;
    process.env.DATABASE_URL = pooled;
    process.env.DATABASE_URL_UNPOOLED = pooled;
  }
  return { user: { id: '', userType: '', plan: 'PRO' } };
});

vi.mock('@/lib/auth', () => ({
  // A copy: the sends below run at once as different people.
  requireUser: async () => ({ ...m.user }),
  requireRole: async () => ({ ...m.user }),
  assertPlan: () => {},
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
  redirect: (url: string) => {
    throw new Error(url);
  },
  unstable_rethrow: () => {},
}));

import { db } from '@/lib/db';
import {
  addVirtualInternToChat,
  leaveChat,
  openChatThread,
  sendChatMessage,
} from '@/app/actions/chat';
import { updateApplicantStatus } from '@/app/actions/update-applicant-status';
import { resolveJobReport } from '@/app/actions/admin';
import { closeOpenApplications } from '@/lib/applications/close-open';
import { CLOSED_COPY } from '@/lib/chat/thread';
import { chatWorld } from './helpers/chat-world';
import { messageForm } from './helpers/message-form';

type Person = { id: string; userType: string; plan: 'PRO' };

const world = chatWorld();
const other = new PrismaClient();
let seq = 0;

const as = (p: Person) => Object.assign(m.user, p);
const say = (p: Person, threadId: string, body = 'raced') => {
  as(p);
  return sendChatMessage({ threadId }, null, messageForm(body));
};
const sayAll = (p: Person, areaId: string, body = 'raced') => {
  as(p);
  return sendChatMessage({ everyoneIn: areaId }, null, messageForm(body));
};
const landed = (threadId: string, body = 'raced') =>
  db.chatThreadMessage.count({ where: { threadId, body } });

/** Runs `work` on a second connection and keeps its transaction open until released. */
async function hold(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let ready!: () => void;
  const locked = new Promise<void>((r) => (ready = r));
  const done = other.$transaction(
    async (tx) => {
      await work(tx);
      ready();
      await released;
    },
    { timeout: 20_000, maxWait: 10_000 },
  );
  await Promise.race([locked, done]);
  return async () => {
    release();
    await done;
  };
}

const settles = (p: Promise<unknown>, ms = 400) =>
  Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    new Promise<false>((r) => setTimeout(() => r(false), ms)),
  ]);

async function thread(company: Person, areaId: string, jobId: string) {
  const seeker: Person = await world.seeker(`Racer${++seq}`);
  const applicationId = await world.apply(jobId, seeker.id, 'SHORTLISTED');
  as(company);
  const url = await openChatThread(areaId, seeker.id).catch((e: Error) => e.message);
  return { seeker, applicationId, threadId: String(url).split('/').at(-1)! };
}

/** A company of its own each time, so a revocation touches nothing else. */
async function chat() {
  const company: Person = await world.company(`Co${++seq}`);
  const job = await world.job(company.id, `Job ${seq}`);
  return { company, ...job, ...(await thread(company, job.areaId, job.jobId)) };
}

async function internChat() {
  const company: Person = await world.company(`Co${++seq}`);
  const seeker: Person = await world.seeker(`Racer${++seq}`, 'VIRTUAL_INTERN');
  const subscription = await world.subscribe(company.id, seeker.id);
  as(company);
  await addVirtualInternToChat(seeker.id);
  const t = await db.chatThread.findFirstOrThrow({ where: { candidateId: seeker.id } });
  return { company, seeker, subscription, threadId: t.id, areaId: t.chatAreaId };
}

type Chat = Awaited<ReturnType<typeof chat>>;

/** The writes archiveJob and resolveJobReport make, in their order. */
async function removeJob(tx: Prisma.TransactionClient, jobId: string) {
  await tx.jobPost.update({
    where: { id: jobId },
    data: { status: 'ARCHIVED', deletedAt: new Date() },
  });
  await closeOpenApplications(tx, jobId);
}

async function moderateJob(tx: Prisma.TransactionClient, jobId: string) {
  await tx.jobReport.create({ data: { jobPostId: jobId, reason: 'SCAM', status: 'ACTIONED' } });
  await removeJob(tx, jobId);
}

const CLOSERS: Array<{
  name: string;
  close: (tx: Prisma.TransactionClient, c: Chat) => Promise<unknown>;
  reason: keyof typeof CLOSED_COPY;
}> = [
  {
    name: 'a leave',
    close: (tx, c) =>
      tx.chatThread.update({ where: { id: c.threadId }, data: { candidateLeftAt: new Date() } }),
    reason: 'CANDIDATE_LEFT',
  },
  {
    name: 'a rejection',
    close: (tx, c) =>
      tx.jobApplication.update({ where: { id: c.applicationId }, data: { status: 'REJECTED' } }),
    reason: 'NOT_IN_PROCESS',
  },
  {
    name: 'a withdrawal',
    close: (tx, c) =>
      tx.jobApplication.update({ where: { id: c.applicationId }, data: { status: 'WITHDRAWN' } }),
    reason: 'NOT_IN_PROCESS',
  },
  {
    name: 'a revocation',
    close: (tx, c) =>
      tx.companyProfile.update({
        where: { userId: c.company.id },
        data: { verificationStatus: 'REJECTED' },
      }),
    reason: 'EMPLOYER_UNVERIFIED',
  },
  {
    name: 'the removal of the job',
    close: async (tx, c) => {
      await removeJob(tx, c.jobId);
    },
    reason: 'JOB_REMOVED',
  },
  {
    name: 'an upheld report',
    close: async (tx, c) => {
      await moderateJob(tx, c.jobId);
    },
    reason: 'JOB_MODERATED',
  },
];

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat sends racing a close (real SQL)', () => {
  beforeAll(() => other.$connect());
  afterAll(async () => {
    await other.$disconnect();
    await world.cleanup();
  });

  for (const { name, close, reason } of CLOSERS) {
    for (const party of ['COMPANY', 'CANDIDATE'] as const) {
      it(`${name} first: the ${party.toLowerCase()}’s message waits, then is refused with the reason`, async () => {
        const c = await chat();
        const commit = await hold((tx) => close(tx, c));
        const sent = say(party === 'COMPANY' ? c.company : c.seeker, c.threadId);
        const finished = await settles(sent);
        await commit();
        expect(await sent).toEqual({ ok: false, error: CLOSED_COPY[reason][party] });
        expect(finished).toBe(false);
        expect(await landed(c.threadId)).toBe(0);
        expect(
          await db.notification.count({
            where: { userId: { in: [c.company.id, c.seeker.id] }, kind: 'CHAT_MESSAGE' },
          }),
        ).toBe(0);
      });
    }

    it(`the message first: ${name} waits for it, then takes effect`, async () => {
      const c = await chat();
      // A send's last write is to its area, so holding that row parks a send
      // that has taken its locks and passed its check.
      const letGo = await hold(
        (tx) => tx.$queryRaw`
        SELECT id FROM chat_areas WHERE id = ${c.areaId}::uuid FOR UPDATE`,
      );
      const sent = say(c.company, c.threadId);
      expect(await settles(sent)).toBe(false);
      const closing = other.$transaction((tx) => close(tx, c), { timeout: 20_000 });
      const closedEarly = await settles(closing);
      await letGo();
      expect(await sent).toEqual({ ok: true });
      await closing;
      expect(closedEarly).toBe(false);
      expect(await landed(c.threadId)).toBe(1);
      expect(await say(c.company, c.threadId, 'after')).toMatchObject({ ok: false });
    });
  }

  it('an unsubscribe first: the company’s message to the intern waits, then is refused', async () => {
    const c = await internChat();
    const commit = await hold((tx) =>
      tx.companySubscription.delete({ where: { id: c.subscription.id } }),
    );
    const sent = say(c.company, c.threadId);
    const finished = await settles(sent);
    await commit();
    expect(await sent).toEqual({ ok: false, error: CLOSED_COPY.NOT_SUBSCRIBED.COMPANY });
    expect(finished).toBe(false);
    expect(await landed(c.threadId)).toBe(0);
  });

  it('the real leave and reject actions wait for a send that got there first', async () => {
    const a = await chat();
    const b = await chat();
    const letGo = await hold(
      (tx) => tx.$queryRaw`
      SELECT id FROM chat_areas WHERE id IN (${a.areaId}::uuid, ${b.areaId}::uuid) FOR UPDATE`,
    );
    const toA = say(a.company, a.threadId);
    const toB = say(b.company, b.threadId);
    expect(await settles(toA)).toBe(false);
    expect(await settles(toB)).toBe(false);
    as(a.seeker);
    const leaving = leaveChat(a.threadId);
    as(b.company);
    const rejecting = updateApplicantStatus(b.applicationId, 'REJECTED', 'SHORTLISTED');
    const early = [await settles(leaving), await settles(rejecting)];
    await letGo();
    expect(await toA).toEqual({ ok: true });
    expect(await toB).toEqual({ ok: true });
    await leaving;
    expect(await rejecting).toMatchObject({ ok: true });
    expect(early).toEqual([false, false]);
    const left = await db.chatThread.findUniqueOrThrow({ where: { id: a.threadId } });
    const msg = await db.chatThreadMessage.findFirstOrThrow({ where: { threadId: a.threadId } });
    expect(left.candidateLeftAt).not.toBeNull();
    expect(msg.body).toBe('raced');
  });

  it('a message to everyone skips the thread that closed while it waited, and tells only the rest', async () => {
    const a = await chat();
    const b = await thread(a.company, a.areaId, a.jobId);
    const c = await thread(a.company, a.areaId, a.jobId);
    const commit = await hold(async (tx) => {
      await tx.chatThread.update({
        where: { id: a.threadId },
        data: { candidateLeftAt: new Date() },
      });
      await tx.jobApplication.update({
        where: { id: b.applicationId },
        data: { status: 'REJECTED' },
      });
    });
    const sent = sayAll(a.company, a.areaId);
    const finished = await settles(sent);
    await commit();
    expect(await sent).toEqual({ ok: true });
    expect(finished).toBe(false);
    expect(await Promise.all([a, b, c].map((t) => landed(t.threadId)))).toEqual([0, 0, 1]);
    const told = await db.notification.findMany({
      where: { userId: { in: [a, b, c].map((t) => t.seeker.id) }, kind: 'CHAT_MESSAGE' },
    });
    expect(told.map((n) => n.userId)).toEqual([c.seeker.id]);
  });

  it('a message to everyone is refused when a revocation commits while it waits', async () => {
    const c = await chat();
    const commit = await hold((tx) =>
      tx.companyProfile.update({
        where: { userId: c.company.id },
        data: { verificationStatus: 'REJECTED' },
      }),
    );
    const sent = sayAll(c.company, c.areaId);
    const finished = await settles(sent);
    await commit();
    expect(await sent).toMatchObject({ ok: false });
    expect(finished).toBe(false);
    expect(await landed(c.threadId)).toBe(0);
  });

  // Removing the job leaves a hired candidate's application as it is, so only
  // the lock on it makes these wait.
  for (const [name, close, reason] of [
    ['the removal of the job', removeJob, 'JOB_REMOVED'],
    ['an upheld report', moderateJob, 'JOB_MODERATED'],
  ] as const) {
    it(`${name} first: a message to a hired candidate waits, then is refused`, async () => {
      const c = await chat();
      await db.jobApplication.update({ where: { id: c.applicationId }, data: { status: 'HIRED' } });
      const commit = await hold((tx) => close(tx, c.jobId));
      const sent = say(c.company, c.threadId);
      const finished = await settles(sent);
      await commit();
      expect(await sent).toEqual({ ok: false, error: CLOSED_COPY[reason].COMPANY });
      expect(finished).toBe(false);
      expect(await landed(c.threadId)).toBe(0);
    });

    it(`${name} first: starting a chat with a hired candidate waits, then is refused`, async () => {
      const c = await chat();
      const hired: Person = await world.seeker(`Racer${++seq}`);
      await world.apply(c.jobId, hired.id, 'HIRED');
      const commit = await hold((tx) => close(tx, c.jobId));
      as(c.company);
      const started = openChatThread(c.areaId, hired.id);
      const finished = await settles(started);
      await commit();
      expect(await started).toEqual({ ok: false, error: CLOSED_COPY[reason].COMPANY });
      expect(finished).toBe(false);
      expect(await db.chatThread.count({ where: { candidateId: hired.id } })).toBe(0);
      expect(await db.notification.count({ where: { userId: hired.id } })).toBe(0);
    });
  }

  it('closes a job’s applications in the order a message to everyone locks them', async () => {
    const a = await chat();
    const b = await thread(a.company, a.areaId, a.jobId);
    // The row written last gets the lowest id, so a scan meets it after the other.
    const low = `00000000${b.applicationId.slice(8)}`;
    await db.jobApplication.update({ where: { id: b.applicationId }, data: { id: low } });
    let closing!: Promise<unknown>;
    await db.$transaction(
      async (tx) => {
        const share = (id: string) =>
          tx.$queryRaw`SELECT id FROM job_applications WHERE id = ${id}::uuid FOR SHARE`;
        await share(low);
        closing = other.$transaction((o) => closeOpenApplications(o, a.jobId), { timeout: 20_000 });
        expect(await settles(closing)).toBe(false);
        await share(a.applicationId);
      },
      { timeout: 20_000 },
    );
    expect(await closing).toHaveLength(2);
  }, 30_000);

  // Retention hard-deletes, at 02:00, accounts deleted 30 days before, and their
  // applications with them. A removal that locked those rows could deadlock with it.
  for (const status of ['SUBMITTED', 'REJECTED', 'WITHDRAWN'] as const) {
    it(`removes a job without waiting on a deleted account's ${status.toLowerCase()} application`, async () => {
      const c = await chat();
      const gone: Person = await world.seeker(`Racer${++seq}`);
      const goneApp = await world.apply(c.jobId, gone.id, status);
      await db.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
      const release = await hold(
        (tx) =>
          tx.$queryRaw`SELECT id FROM job_applications WHERE id = ${goneApp}::uuid FOR UPDATE`,
      );
      const closing = db.$transaction((tx) => closeOpenApplications(tx, c.jobId));
      const finished = await settles(closing);
      await release();
      expect(finished).toBe(true);
      expect((await closing).map((a) => a.id)).toEqual([c.applicationId]);
    });
  }

  it('closes a rejected candidate the company moves back while the job is being removed', async () => {
    const c = await chat();
    await db.jobApplication.update({
      where: { id: c.applicationId },
      data: { status: 'REJECTED' },
    });
    const commit = await hold((tx) =>
      tx.jobApplication.update({ where: { id: c.applicationId }, data: { status: 'SHORTLISTED' } }),
    );
    const closing = db.$transaction((tx) => closeOpenApplications(tx, c.jobId));
    const finished = await settles(closing);
    await commit();
    expect(finished).toBe(false);
    expect((await closing).map((a) => a.id)).toEqual([c.applicationId]);
    expect(
      (await db.jobApplication.findUniqueOrThrow({ where: { id: c.applicationId } })).status,
    ).toBe('REJECTED');
  });

  it('refuses a move back to Shortlisted that waited on a job removal', async () => {
    const c = await chat();
    await db.jobApplication.update({
      where: { id: c.applicationId },
      data: { status: 'REJECTED' },
    });
    const commit = await hold((tx) => removeJob(tx, c.jobId));
    as(c.company);
    const moving = updateApplicantStatus(c.applicationId, 'SHORTLISTED', 'REJECTED');
    const finished = await settles(moving);
    await commit();
    expect(finished).toBe(false);
    expect(await moving).toEqual({
      ok: false,
      error: 'This job was deleted, so its applications can no longer change.',
    });
    const row = await db.jobApplication.findUniqueOrThrow({ where: { id: c.applicationId } });
    expect(row.status).toBe('REJECTED');
  });

  // The purged applicant is on the reported job, or, when the admin also
  // revokes the company, on another of its published jobs.
  for (const revokeCompany of [false, true]) {
    it(`removes a reported job${revokeCompany ? ' and revokes its company' : ''} while the nightly purge deletes an applicant`, async () => {
      const c = await chat();
      const admin: Person = await world.admin(`Admin${++seq}`);
      const gone: Person = await world.seeker(`Racer${++seq}`);
      const other = revokeCompany ? await world.job(c.company.id, `Other ${seq}`) : c;
      await world.apply(other.jobId, gone.id, 'SUBMITTED');
      await db.user.update({ where: { id: gone.id }, data: { deletedAt: new Date('2026-10-01') } });
      const report = await db.jobReport.create({ data: { jobPostId: c.jobId, reason: 'SCAM' } });
      const purge = await hold((tx) => tx.user.delete({ where: { id: gone.id } }));
      as(admin);
      const resolving = resolveJobReport(report.id, {
        outcome: 'ACTIONED',
        reason: 'Scam',
        revokeCompany,
      });
      const finished = await settles(resolving);
      await purge();
      expect(await resolving).toMatchObject({ ok: true });
      expect(finished).toBe(true);
      // The live applicant is warned once.
      expect(await db.notification.count({ where: { userId: c.seeker.id, kind: 'SYSTEM' } })).toBe(
        1,
      );
    });
  }

  it('takes 20 sends at once in one thread, from both sides, with none lost', async () => {
    const c = await chat();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => say(i % 2 ? c.company : c.seeker, c.threadId, 'burst')),
    );
    expect(results).toEqual(Array(20).fill({ ok: true }));
    expect(await landed(c.threadId, 'burst')).toBe(20);
  }, 30_000);

  it('takes 10 messages to everyone at once, beside direct sends and stage moves, with none lost', async () => {
    const a = await chat();
    const rest = await Promise.all([
      thread(a.company, a.areaId, a.jobId),
      thread(a.company, a.areaId, a.jobId),
      thread(a.company, a.areaId, a.jobId),
    ]);
    const all = [a, ...rest];
    const broadcasts = Array.from({ length: 10 }, () => sayAll(a.company, a.areaId, 'all'));
    const direct = all.flatMap((t) => [
      say(a.company, t.threadId, 'direct'),
      say(t.seeker, t.threadId, 'direct'),
    ]);
    as(a.company);
    const moves = all.map((t) =>
      updateApplicantStatus(t.applicationId, 'INTERVIEW_SCHEDULED', 'SHORTLISTED'),
    );
    for (const r of await Promise.all([...broadcasts, ...direct, ...moves])) {
      expect(r).toMatchObject({ ok: true });
    }
    for (const t of all) {
      expect(await landed(t.threadId, 'all')).toBe(10);
      expect(await landed(t.threadId, 'direct')).toBe(2);
    }
  }, 30_000);
});
