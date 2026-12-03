import { vi, describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';

// The one-unread-row-per-thread rule lives in a partial unique index and an
// ON CONFLICT clause, which a mocked client cannot check. This suite runs
// against a migrated Postgres named by TEST_DATABASE_URL and skips without one:
//   TEST_DATABASE_URL=postgresql://… bunx prisma migrate deploy (with DATABASE_URL set to it)
//   TEST_DATABASE_URL=postgresql://… bunx vitest run tests/unit/chat-notifications.db.test.ts

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
  return { requireUser: vi.fn(), warn: vi.fn(), updateTag: vi.fn() };
});

vi.mock('@/lib/auth', () => ({
  requireUser: m.requireUser,
  requireRole: m.requireUser,
  assertPlan: vi.fn(),
  AuthError: class extends Error {},
}));
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: async () => ({ success: true }) }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: m.warn } }));
vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));

import { db } from '@/lib/db';
import { tags } from '@/lib/cache';
import { openChatThread, sendChatMessage, type ChatTarget } from '@/app/actions/chat';
import { notificationHref } from '@/lib/ui/notifications';
import { chatWorld } from './helpers/chat-world';
import { messageForm } from './helpers/message-form';

type Person = { id: string };
type Thread = { id: string; areaId: string };

const world = chatWorld();
let acme: Person, globex: Person, sam: Person, ada: Person;
let acmeArea: string;
let samAcme: Thread, adaAcme: Thread, samGlobex: Thread;

async function open(company: Person, areaId: string, candidate: Person): Promise<Thread> {
  m.requireUser.mockResolvedValue({ id: company.id, plan: 'PRO' });
  const url = await openChatThread(areaId, candidate.id).catch((e: Error) => e.message);
  return { id: String(url).split('/').at(-1)!, areaId };
}

function post(sender: Person, to: ChatTarget, body: string) {
  m.requireUser.mockResolvedValue({ id: sender.id });
  return sendChatMessage(to, null, messageForm(body));
}

async function told(user: Person) {
  const rows = await db.notification.findMany({
    where: { userId: user.id, kind: 'CHAT_MESSAGE' },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((n) => ({ ...n, payload: n.payload as Record<string, unknown> }));
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat message notifications (real SQL)', () => {
  beforeAll(async () => {
    acme = await world.company('Acme');
    globex = await world.company('Globex');
    sam = await world.seeker('Sam');
    ada = await world.seeker('Ada');
    const a = await world.job(acme.id, 'Backend');
    const g = await world.job(globex.id, 'Ops');
    acmeArea = a.areaId;
    await world.apply(a.jobId, sam.id, 'SHORTLISTED');
    await world.apply(a.jobId, ada.id, 'SHORTLISTED');
    await world.apply(g.jobId, sam.id, 'SHORTLISTED');
    samAcme = await open(acme, a.areaId, sam);
    adaAcme = await open(acme, a.areaId, ada);
    samGlobex = await open(globex, g.areaId, sam);
  });

  beforeEach(async () => {
    m.warn.mockClear();
    m.updateTag.mockClear();
    await db.notification.deleteMany({ where: { userId: { in: world.userIds } } });
  });

  afterAll(() => world.cleanup());

  it('gives the candidate one unread row however often the company writes, and tells nobody else', async () => {
    for (const body of ['Welcome', 'Interview on Friday at 10:00', 'Bring your ID']) {
      expect(await post(acme, { threadId: samAcme.id }, body)).toEqual({ ok: true });
    }
    const rows = await told(sam);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.readAt).toBeNull();
    expect(rows[0]!.payload.message).toContain('Acme');
    expect(JSON.stringify(rows[0]!.payload)).not.toContain('Bring your ID');
    expect(notificationHref(rows[0]!, 'JOB_SEEKER')).toBe(`/jobseeker/chats/${samAcme.id}`);
    expect(await told(ada)).toEqual([]);
    expect(await told(acme)).toEqual([]);
    expect(m.updateTag.mock.calls).toEqual(Array(3).fill([tags.notifications(sam.id)]));
  });

  it('tells the company when a candidate replies, one unread row per thread, linked into that thread', async () => {
    for (let i = 0; i < 5; i++) await post(sam, { threadId: samAcme.id }, `reply ${i}`);
    await post(ada, { threadId: adaAcme.id }, 'mine too');
    const rows = await told(acme);
    expect(rows.map((n) => notificationHref(n, 'COMPANY')).sort()).toEqual(
      [
        `/company/chats/${acmeArea}/${samAcme.id}`,
        `/company/chats/${acmeArea}/${adaAcme.id}`,
      ].sort(),
    );
    expect(await told(sam)).toEqual([]);
    expect(await told(ada)).toEqual([]);
    expect(await told(globex)).toEqual([]);
  });

  it('opens a new unread row after the last one was read', async () => {
    await post(acme, { threadId: samAcme.id }, 'First');
    await db.notification.updateMany({ where: { userId: sam.id }, data: { readAt: new Date() } });
    await post(acme, { threadId: samAcme.id }, 'Second');
    expect((await told(sam)).map((n) => n.readAt === null)).toEqual([false, true]);
  });

  it('keeps one unread row per thread, not one per person', async () => {
    await post(acme, { threadId: samAcme.id }, 'From Acme');
    await post(globex, { threadId: samGlobex.id }, 'From Globex');
    expect((await told(sam)).map((n) => n.payload.chatThreadId)).toEqual([
      samAcme.id,
      samGlobex.id,
    ]);
  });

  it('a message to everyone tells each candidate about their own thread', async () => {
    await post(acme, { threadId: samAcme.id }, 'just you');
    expect(await post(acme, { everyoneIn: acmeArea }, 'all of you')).toEqual({ ok: true });
    for (const [person, thread] of [
      [sam, samAcme],
      [ada, adaAcme],
    ] as const) {
      const rows = await told(person);
      expect(rows.map((n) => n.payload.chatThreadId)).toEqual([thread.id]);
    }
    expect(await told(acme)).toEqual([]);
  });

  it('bumps the room-era unread row the backfill pointed at the thread, instead of adding one', async () => {
    await db.notification.create({
      data: {
        userId: sam.id,
        kind: 'CHAT_MESSAGE',
        payload: {
          chatAreaId: acmeArea,
          chatThreadId: samAcme.id,
          areaId: acmeArea,
          message: 'room era',
        },
      },
    });
    await post(acme, { threadId: samAcme.id }, 'thread era');
    const rows = await told(sam);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).not.toHaveProperty('chatAreaId');
    expect(rows[0]!.payload.message).not.toBe('room era');
  });

  it('sits beside an unread row a stale room-era build writes for the same area', async () => {
    await post(acme, { threadId: samAcme.id }, 'thread era');
    await db.$executeRaw`
      INSERT INTO notifications ("userId", kind, payload)
      VALUES (${sam.id}::uuid, 'CHAT_MESSAGE', ${JSON.stringify({ chatAreaId: acmeArea, message: 'm' })}::jsonb)
      ON CONFLICT ("userId", ("payload" ->> 'chatAreaId')) WHERE "kind" = 'CHAT_MESSAGE' AND "readAt" IS NULL
      DO UPDATE SET "payload" = EXCLUDED."payload"`;
    await post(acme, { threadId: samAcme.id }, 'thread era again');
    expect((await told(sam)).map((n) => notificationHref(n, 'JOB_SEEKER')).sort()).toEqual(
      [`/jobseeker/chats/${samAcme.id}`, `/jobseeker/chats/${acmeArea}`].sort(),
    );
  });

  it('keeps the message when the notification fails', async () => {
    // Only the notification's statement: the send's own locks are raw SQL too.
    const real = db.$queryRaw;
    const spy = vi.spyOn(db, '$queryRaw').mockImplementation(function (
      this: typeof db,
      ...args: Parameters<typeof real>
    ) {
      const sql = String(args[0]);
      if (sql.includes('"notifications"')) throw new Error('db down');
      return real.apply(this, args);
    } as typeof real);
    expect(await post(acme, { threadId: samAcme.id }, 'still delivered')).toEqual({ ok: true });
    spy.mockRestore();
    expect(m.warn).toHaveBeenCalled();
    expect(
      await db.chatThreadMessage.count({
        where: { threadId: samAcme.id, body: 'still delivered' },
      }),
    ).toBe(1);
  });
});
