import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';

// chat_threads_backfill() is the SQL every thread migration runs, so this suite
// calls the function itself on legacy rooms seeded as raw SQL. Skips without
// TEST_DATABASE_URL; see docs/TESTING.md.

vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
});

import { db } from '@/lib/db';
import { viewThread } from '@/lib/chat/thread';
import { L, LEGACY_MESSAGES, LEGACY_ROOMS_SQL, LEGACY_USER_IDS } from './helpers/chat-legacy-rooms';

type Counts = { threads_added: number; copies_added: number; unplaced: number };

const users = Prisma.join(LEGACY_USER_IDS.map((u) => Prisma.sql`${u}::uuid`));
const rooms = Prisma.join([L.roomR, L.roomV, L.roomX, L.roomY].map((r) => Prisma.sql`${r}::uuid`));
const bodyOf = new Map<string, string>(LEGACY_MESSAGES.map((m) => [m.id, m.body]));

async function wipe() {
  await db.$executeRaw`DELETE FROM job_applications WHERE "jobSeekerId" IN (${users})`;
  await db.$executeRaw`DELETE FROM users WHERE id IN (${users})`;
  await db.$executeRaw`
    DELETE FROM audit_events WHERE entity = 'chat_area' AND "entityId" IN (${Prisma.join([L.roomR, L.roomV, L.roomX, L.roomY])})`;
}

// Runs the function twice back to back with the chat tables locked, so other
// suites writing to the same database cannot land between the runs or the counts.
async function backfillTwice(): Promise<{ first: Counts; second: Counts; added: Counts }> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE chat_participants, chat_messages, chat_threads, chat_thread_messages IN EXCLUSIVE MODE`;
    const count = async () =>
      (
        await tx.$queryRaw<{ t: number; m: number }[]>`
          SELECT (SELECT count(*) FROM chat_threads)::int AS t, (SELECT count(*) FROM chat_thread_messages)::int AS m`
      )[0]!;
    const before = await count();
    const [first] = await tx.$queryRaw<Counts[]>`SELECT * FROM chat_threads_backfill()`;
    const after = await count();
    const [second] = await tx.$queryRaw<Counts[]>`SELECT * FROM chat_threads_backfill()`;
    return {
      first: first!,
      second: second!,
      added: {
        threads_added: after.t - before.t,
        copies_added: after.m - before.m,
        unplaced: first!.unplaced,
      },
    };
  });
}

async function threads() {
  const rows = await db.$queryRaw<
    {
      id: string;
      room: string;
      candidate: string;
      left: boolean;
      lastMessageAt: Date | null;
      lastFromCandidate: boolean;
    }[]
  >`
    SELECT t.id, t."chatAreaId" AS room, t."candidateId" AS candidate,
           t."candidateLeftAt" IS NOT NULL AS left, t."lastMessageAt", t."lastFromCandidate"
      FROM chat_threads t WHERE t."chatAreaId" IN (${rooms})
     ORDER BY t."chatAreaId", t."candidateId"`;
  return rows;
}

async function messages() {
  return db.$queryRaw<
    { id: string; threadId: string; senderId: string; broadcastId: string | null; body: string }[]
  >`
    SELECT m.id, m."threadId", m."senderId", m."broadcastId", m.body
      FROM chat_thread_messages m JOIN chat_threads t ON t.id = m."threadId"
     WHERE t."chatAreaId" IN (${rooms})
     ORDER BY m."threadId", m."createdAt", m.id`;
}

async function threadOf(room: string, candidate: string) {
  const t = (await threads()).find((x) => x.room === room && x.candidate === candidate);
  if (!t) throw new Error(`no thread for ${candidate} in ${room}`);
  return t;
}

async function bodies(room: string, candidate: string) {
  const t = await threadOf(room, candidate);
  return (await messages()).filter((m) => m.threadId === t.id).map((m) => m.body);
}

async function payload(id: string) {
  const n = await db.notification.findUniqueOrThrow({ where: { id } });
  return n.payload as Record<string, unknown>;
}

const ROLLBACK = new Error('rollback');
/** A migration's statements, to run on the seeded rooms. */
const migration = (name: string) =>
  readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8')
    .replaceAll(/^--.*$/gm, '')
    // One statement each, a DO block's semicolons included in it.
    .match(/(?:\$\$[\s\S]*?\$\$|[^;])+/g)!
    .filter((sql) => sql.trim());
const CATCH_UP = migration('20261202140000_chat_threads_catch_up');
const STRAGGLERS = migration('20261203170000_chat_threads_stragglers');
const NEWCOMER = '00000000-0000-4000-8000-00000000c0de';

// Runs against the seeded rooms with one extra candidate, then undoes everything.
async function withNewcomer<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  let out: T;
  await db
    .$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO users (id, "clerkUserId", email, "userType", "updatedAt")
        VALUES (${NEWCOMER}::uuid, 'legacy_newcomer', 'newcomer@legacy.test', 'JOB_SEEKER', now())`;
      out = await run(tx);
      throw ROLLBACK;
    })
    .catch((err: unknown) => {
      if (err !== ROLLBACK) throw err;
    });
  return out!;
}

async function newcomerThread(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<{ left: boolean; skewSeconds: number }[]>`
    SELECT "candidateLeftAt" IS NOT NULL AS left,
           abs(extract(epoch FROM "backfilledAt" - timezone('utc', now())))::float8 AS "skewSeconds"
      FROM chat_threads WHERE "chatAreaId" = ${L.roomR}::uuid AND "candidateId" = ${NEWCOMER}::uuid`;
  return row!;
}

async function invariantBreaches() {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n
      FROM chat_thread_messages m
      JOIN chat_threads t ON t.id = m."threadId"
      JOIN chat_areas a ON a.id = t."chatAreaId"
     WHERE m."senderId" NOT IN (t."candidateId", a."companyId")`;
  return row!.n;
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat_threads_backfill() (real SQL)', () => {
  let run1: Awaited<ReturnType<typeof backfillTwice>>;

  beforeAll(async () => {
    await wipe();
    for (const sql of LEGACY_ROOMS_SQL) await db.$executeRawUnsafe(sql);
    run1 = await backfillTwice();
  });

  afterAll(async () => {
    await wipe();
    await db.$disconnect();
  });

  it('gives each candidate who held a seat or posted one thread, and nobody else', async () => {
    const byRoom = (room: string) =>
      threads().then((ts) => ts.filter((t) => t.room === room).map((t) => t.candidate));
    expect(await byRoom(L.roomR)).toEqual([L.ann, L.ben, L.cat, L.dan, L.hal]);
    expect(await byRoom(L.roomV)).toEqual([L.ivy, L.jon]);
    expect(await byRoom(L.roomX)).toEqual([L.kim]);
    expect(await byRoom(L.roomY)).toEqual([]);
    const left = (await threads()).filter((t) => t.left).map((t) => t.candidate);
    expect(left.sort()).toEqual([L.dan, L.jon].sort());
  });

  it('copies what each candidate could read: their own posts and the company posts they saw', async () => {
    expect(await bodies(L.roomR, L.ann)).toEqual([
      'R acme welcome',
      'R ann first',
      'R acme interview',
      'R ann second',
      'R acme final',
    ]);
    expect(await bodies(L.roomR, L.ben)).toEqual([
      'R acme welcome',
      'R acme interview',
      'R acme final',
    ]);
    // Rejected and unseated: the company's posts up to Cat's own last post.
    expect(await bodies(L.roomR, L.cat)).toEqual(['R acme welcome', 'R cat hello']);
    expect(await bodies(L.roomR, L.hal)).toEqual([
      'R acme welcome',
      'R acme interview',
      'R acme final',
      'R hal note',
    ]);
    expect(await bodies(L.roomR, L.dan)).toEqual([
      'R acme welcome',
      'R acme interview',
      'R dan question',
    ]);
    expect(await bodies(L.roomV, L.ivy)).toEqual([
      'V acme announce',
      'V ivy hello',
      'V acme later',
    ]);
    expect(await bodies(L.roomV, L.jon)).toEqual(['V acme announce', 'V jon hello']);
    expect(await bodies(L.roomX, L.kim)).toEqual(['X globex hello', 'X kim reply']);
  });

  it('moves every candidate message once under its old id, and copies company posts as broadcasts', async () => {
    const all = await messages();
    const own = all.filter((m) => m.broadcastId === null);
    const candidateIds = LEGACY_MESSAGES.filter(
      (m) => m.sender !== L.acme && m.sender !== L.globex,
    ).map((m) => m.id);
    expect(own.map((m) => m.id).sort()).toEqual([...candidateIds].sort());
    for (const m of all.filter((x) => x.broadcastId !== null)) {
      expect(m.body).toBe(bodyOf.get(m.broadcastId!));
    }
    const placed = new Set(all.map((m) => m.broadcastId ?? m.id));
    expect(LEGACY_MESSAGES.filter((m) => !placed.has(m.id)).map((m) => m.body)).toEqual([
      'Y globex first',
      'Y globex second',
    ]);
  });

  it('reports exactly what it added, and a rerun adds nothing', () => {
    expect(run1.first).toEqual(run1.added);
    expect(run1.second).toEqual({
      threads_added: 0,
      copies_added: 0,
      unplaced: run1.first.unplaced,
    });
    expect(run1.first.unplaced).toBeGreaterThanOrEqual(2);
  });

  it('sorts threads by their last message and flags the ones where the candidate wrote last', async () => {
    const flags = Object.fromEntries(
      (await threads()).map((t) => [t.candidate, t.lastFromCandidate]),
    );
    expect(flags).toEqual({
      [L.ann]: false,
      [L.ben]: false,
      [L.cat]: true,
      [L.dan]: true,
      [L.ivy]: false,
      [L.jon]: true,
      [L.kim]: true,
      [L.hal]: true,
    });
    expect((await threadOf(L.roomR, L.ann)).lastMessageAt).toEqual(
      new Date('2026-11-01T10:07:00Z'),
    );
  });

  it('points chat notifications at the reader’s own thread and drops links to threads that do not exist', async () => {
    const ann = await threadOf(L.roomR, L.ann);
    const ben = await threadOf(L.roomR, L.ben);
    expect(await payload(L.annUnread)).toEqual({
      chatAreaId: L.roomR,
      chatThreadId: ann.id,
      areaId: L.roomR,
      message: 'm',
    });
    expect(await payload(L.benAdded)).toMatchObject({ chatThreadId: ben.id, areaId: L.roomR });
    expect(await payload(L.fayAdded)).toEqual({ message: 'm' });
    expect(await payload(L.louUnread)).toEqual({ message: 'm' });
    expect(await payload(L.annMalformed)).toEqual({ chatAreaId: { id: L.roomR } });
  });

  it('keeps the link of a candidate shortlisted while the backfill runs', async () => {
    const added = '00000000-0000-4000-8000-00000000c0df';
    const link = await withNewcomer(async (tx) => {
      // Each step of the function reads fresh data, so a shortlisting can
      // commit after step 1 has made the threads. The trigger stands in for it.
      await tx.$executeRawUnsafe(`
        CREATE FUNCTION shortlist_midway() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO chat_participants ("chatAreaId", "userId")
          VALUES ('${L.roomR}', '${NEWCOMER}') ON CONFLICT DO NOTHING;
          INSERT INTO notifications (id, "userId", kind, payload)
          VALUES ('${added}', '${NEWCOMER}', 'CHAT_AREA_ADDED', '{"chatAreaId":"${L.roomR}"}')
          ON CONFLICT DO NOTHING;
          RETURN NULL;
        END $$`);
      await tx.$executeRawUnsafe(`
        CREATE TRIGGER shortlist_midway AFTER INSERT ON chat_thread_messages
        FOR EACH STATEMENT EXECUTE FUNCTION shortlist_midway()`);
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill()`;
      const [row] = await tx.$queryRaw<{ payload: unknown }[]>`
        SELECT payload FROM notifications WHERE id = ${added}::uuid`;
      return row!.payload;
    });
    expect(link).toEqual({ chatAreaId: L.roomR });
  });

  it('a rerun changes no thread, message or notification', async () => {
    const snapshot = async () => ({
      threads: await threads(),
      messages: await messages(),
      notes: await Promise.all(
        [L.annUnread, L.benAdded, L.fayAdded, L.annMalformed, L.louUnread].map(payload),
      ),
    });
    const before = await snapshot();
    await db.$queryRaw`SELECT * FROM chat_threads_backfill()`;
    expect(await snapshot()).toEqual(before);
  });

  it('copies what room-era code wrote after a run, and never undoes a thread-era write', async () => {
    const ann = await threadOf(L.roomR, L.ann);
    const ben = await threadOf(L.roomR, L.ben);
    const later = new Date('2026-11-02T09:00:00Z');
    const latest = new Date('2026-11-03T09:00:00Z');
    await db.$executeRaw`
      INSERT INTO chat_thread_messages ("threadId", "senderId", body, "createdAt")
      VALUES (${ann.id}::uuid, ${L.acme}::uuid, 'thread-era to ann', ${latest})`;
    await db.$executeRaw`
      UPDATE chat_threads SET "lastMessageAt" = ${latest}, "lastFromCandidate" = false WHERE id = ${ann.id}::uuid`;
    await db.$executeRaw`
      INSERT INTO chat_messages ("chatAreaId", "senderId", body, "createdAt") VALUES
        (${L.roomR}::uuid, ${L.acme}::uuid, 'R acme straggler', ${later}),
        (${L.roomR}::uuid, ${L.ben}::uuid, 'R ben late', ${new Date(later.getTime() + 60_000)})`;
    await db.$executeRaw`
      INSERT INTO notifications ("userId", kind, payload) VALUES
        (${L.ben}::uuid, 'CHAT_MESSAGE', ${JSON.stringify({ chatThreadId: ben.id, areaId: L.roomR, message: 'new' })}::jsonb),
        (${L.ben}::uuid, 'CHAT_MESSAGE', ${JSON.stringify({ chatAreaId: L.roomR, message: 'old' })}::jsonb)`;

    const { first, second } = await backfillTwice();
    expect(first.copies_added).toBeGreaterThanOrEqual(3);
    expect(second).toMatchObject({ threads_added: 0, copies_added: 0 });

    expect((await bodies(L.roomR, L.ann)).slice(-2)).toEqual([
      'R acme straggler',
      'thread-era to ann',
    ]);
    expect((await bodies(L.roomR, L.ben)).slice(-2)).toEqual(['R acme straggler', 'R ben late']);
    expect(await bodies(L.roomR, L.cat)).toEqual(['R acme welcome', 'R cat hello']);
    expect(await threadOf(L.roomR, L.ann)).toMatchObject({
      lastMessageAt: latest,
      lastFromCandidate: false,
    });
    expect(await threadOf(L.roomR, L.ben)).toMatchObject({ lastFromCandidate: true });

    const benUnread = await db.notification.findMany({
      where: { userId: L.ben, kind: 'CHAT_MESSAGE', readAt: null },
      orderBy: { createdAt: 'asc' },
    });
    expect(benUnread.map((n) => n.payload)).toEqual(
      expect.arrayContaining([
        { chatThreadId: ben.id, areaId: L.roomR, message: 'new' },
        { chatAreaId: L.roomR, message: 'old' },
      ]),
    );
  });

  it('marks as left only a candidate the room-era leave action removed after the backfill', async () => {
    const leftOf = async () =>
      Object.fromEntries((await threads()).map((t) => [t.candidate, t.left]));
    const unseat = (room: string, user: string) =>
      db.$executeRaw`DELETE FROM chat_participants WHERE "chatAreaId" = ${room}::uuid AND "userId" = ${user}::uuid`;
    const seat = (room: string, user: string) =>
      db.$executeRaw`INSERT INTO chat_participants ("chatAreaId", "userId") VALUES (${room}::uuid, ${user}::uuid)`;
    const stage = (user: string, status: string) =>
      db.$executeRaw`UPDATE job_applications SET status = ${status}::"ApplicationStatus" WHERE "jobSeekerId" = ${user}::uuid`;
    // What room-era leaveChat writes: the seat goes, and an audit row in the same transaction.
    const leave = async (room: string, user: string) => {
      await unseat(room, user);
      await db.$executeRaw`
        INSERT INTO audit_events ("actorId", action, entity, "entityId", after)
        VALUES (${user}::uuid, 'CHAT_PARTICIPANT_REMOVED', 'chat_area', ${room}, ${JSON.stringify({ userId: user })}::jsonb)`;
    };

    await leave(L.roomR, L.ben);
    // Left, then the company added her back.
    await leave(L.roomV, L.ivy);
    await seat(L.roomV, L.ivy);
    // Thread code already wrote to Ann, so her room-era leave changes nothing.
    await leave(L.roomR, L.ann);
    // Rejection deletes the seat but records no leave.
    await stage(L.kim, 'REJECTED');
    await unseat(L.roomX, L.kim);
    // Rejected before the backfill, re-shortlisted and re-seated by room-era code, then left.
    await stage(L.cat, 'SHORTLISTED');
    await seat(L.roomR, L.cat);
    await leave(L.roomR, L.cat);
    // Rejected before the backfill and re-shortlisted without a seat: never left anything.
    await stage(L.hal, 'SHORTLISTED');

    await db.$queryRaw`SELECT * FROM chat_threads_backfill()`;
    expect(await leftOf()).toMatchObject({ [L.ben]: false, [L.ivy]: false, [L.cat]: false });

    await db.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
    expect(await leftOf()).toMatchObject({
      [L.ben]: true,
      [L.ivy]: false,
      [L.cat]: true,
      [L.ann]: false,
      [L.kim]: false,
      [L.hal]: false,
    });

    // What the thread code makes of it: the one who left is closed as left, the
    // one rejected by their stage, the one re-shortlisted without a seat not at all.
    const closed = async (room: string, candidate: string) => {
      const view = await viewThread((await threadOf(room, candidate)).id, candidate);
      return view && !view.moderated ? view.closed : view;
    };
    expect(await closed(L.roomR, L.ben)).toBe('CANDIDATE_LEFT');
    expect(await closed(L.roomR, L.hal)).toBeNull();
    expect(await closed(L.roomX, L.kim)).toBe('JOB_MODERATED');
    await stage(L.hal, 'REJECTED');
    expect(await closed(L.roomR, L.hal)).toBe('NOT_IN_PROCESS');
  });

  it('does not call a re-shortlisted candidate without a seat a leaver', async () => {
    const thread = await withNewcomer(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO resumes (id, "userId", title, "fileBlobUrl", "fileMime", "fileSizeBytes", "updatedAt")
        VALUES (${NEWCOMER}::uuid, ${NEWCOMER}::uuid, 'cv', 'blob', 'application/pdf', 1, now())`;
      await tx.$executeRaw`
        INSERT INTO job_applications ("jobPostId", "jobSeekerId", "resumeId", status, "updatedAt")
        VALUES (${L.jobR}::uuid, ${NEWCOMER}::uuid, ${NEWCOMER}::uuid, 'SHORTLISTED', now())`;
      await tx.$executeRaw`
        INSERT INTO chat_messages ("chatAreaId", "senderId", body)
        VALUES (${L.roomR}::uuid, ${NEWCOMER}::uuid, 'posted before the rejection')`;
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
      return newcomerThread(tx);
    });
    expect(thread.left).toBe(false);
  });

  it('catches a leave stamped just before the run that made the thread, and forgets it on re-seating', async () => {
    const { afterLeave, afterReturn } = await withNewcomer(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO chat_participants ("chatAreaId", "userId") VALUES (${L.roomR}::uuid, ${NEWCOMER}::uuid)`;
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
      await tx.$executeRaw`DELETE FROM chat_participants WHERE "userId" = ${NEWCOMER}::uuid`;
      await tx.$executeRaw`
        INSERT INTO audit_events ("actorId", action, entity, "entityId", "createdAt")
        VALUES (${NEWCOMER}::uuid, 'CHAT_PARTICIPANT_REMOVED', 'chat_area', ${L.roomR},
                timezone('utc', now()) - interval '30 seconds')`;
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
      const afterLeave = (await newcomerThread(tx)).left;
      await tx.$executeRaw`
        INSERT INTO chat_participants ("chatAreaId", "userId") VALUES (${L.roomR}::uuid, ${NEWCOMER}::uuid)`;
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
      return { afterLeave, afterReturn: (await newcomerThread(tx)).left };
    });
    expect(afterLeave).toBe(true);
    expect(afterReturn).toBe(false);
  });

  it('lets the catch-up mark a leaver whose thread leaving itself made', async () => {
    // Left, added back and left again as the run started: no seat, the mark
    // cleared, and no backfilledAt, because leaveChat made the thread.
    const thread = await withNewcomer(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO chat_threads ("chatAreaId", "candidateId", "createdAt")
        VALUES (${L.roomR}::uuid, ${NEWCOMER}::uuid, timezone('utc', now()))`;
      await tx.$executeRaw`
        INSERT INTO audit_events ("actorId", action, entity, "entityId", "createdAt")
        VALUES (${NEWCOMER}::uuid, 'CHAT_PARTICIPANT_REMOVED', 'chat_area', ${L.roomR},
                timezone('utc', now()))`;
      for (const sql of CATCH_UP) await tx.$executeRawUnsafe(sql);
      return newcomerThread(tx);
    });
    expect(thread.left).toBe(true);
  });

  it('copies a late room post to the candidates still in the chat, not to one closed since the switch', async () => {
    const late = 'posted by the old build';
    const { readers, before, after } = await withNewcomer(async (tx) => {
      const pass = async (sql: string[]) => {
        for (const q of sql) await tx.$executeRawUnsafe(q);
      };
      // Seated when the catch-up ran. Then, under the new build, which keeps no
      // seats: Ben left, and the newcomer has only what must not count, an
      // application out of the process, one for another job, a subscription of
      // another kind, and one to another company.
      await tx.$executeRaw`
        INSERT INTO chat_participants ("chatAreaId", "userId") VALUES
          (${L.roomR}::uuid, ${L.ann}::uuid), (${L.roomR}::uuid, ${L.ben}::uuid),
          (${L.roomR}::uuid, ${L.eve}::uuid), (${L.roomR}::uuid, ${NEWCOMER}::uuid),
          (${L.roomV}::uuid, ${L.ivy}::uuid), (${L.roomV}::uuid, ${NEWCOMER}::uuid)
        ON CONFLICT DO NOTHING`;
      await tx.$executeRaw`
        UPDATE job_applications SET status = 'HIRED'
         WHERE "jobPostId" = ${L.jobR}::uuid AND "jobSeekerId" = ${L.eve}::uuid`;
      await tx.$executeRaw`
        INSERT INTO resumes (id, "userId", title, "fileBlobUrl", "fileMime", "fileSizeBytes", "updatedAt")
        VALUES (${NEWCOMER}::uuid, ${NEWCOMER}::uuid, 'cv', 'blob', 'application/pdf', 1, now())`;
      await tx.$executeRaw`
        INSERT INTO job_applications ("jobPostId", "jobSeekerId", "resumeId", status, "updatedAt") VALUES
          (${L.jobR}::uuid, ${NEWCOMER}::uuid, ${NEWCOMER}::uuid, 'VIEWED', now()),
          (${L.jobX}::uuid, ${NEWCOMER}::uuid, ${NEWCOMER}::uuid, 'SHORTLISTED', now())`;
      await tx.$executeRaw`
        INSERT INTO company_subscriptions ("companyId", "jobSeekerId", "profileType") VALUES
          (${L.acme}::uuid, ${L.ivy}::uuid, 'VIRTUAL_INTERN'),
          (${L.acme}::uuid, ${NEWCOMER}::uuid, 'EMPLOYABLE'),
          (${L.globex}::uuid, ${NEWCOMER}::uuid, 'VIRTUAL_INTERN')
        ON CONFLICT DO NOTHING`;
      await pass(CATCH_UP);
      await tx.$executeRaw`
        UPDATE chat_threads SET "candidateLeftAt" = now()
         WHERE "chatAreaId" = ${L.roomR}::uuid AND "candidateId" = ${L.ben}::uuid`;
      for (const room of [L.roomR, L.roomV]) {
        await tx.$executeRaw`
          INSERT INTO chat_messages ("chatAreaId", "senderId", body)
          VALUES (${room}::uuid, ${L.acme}::uuid, ${late})`;
      }
      const seats = () =>
        tx.$queryRaw<unknown[]>`
          SELECT * FROM chat_participants WHERE "chatAreaId" IN (${rooms})
           ORDER BY "chatAreaId", "userId"`;
      const before = await seats();
      await pass(STRAGGLERS);
      const readers = await tx.$queryRaw<{ candidate: string }[]>`
        SELECT t."candidateId" AS candidate
          FROM chat_thread_messages m JOIN chat_threads t ON t.id = m."threadId"
         WHERE m.body = ${late} ORDER BY t."chatAreaId", t."candidateId"`;
      return { readers, before, after: await seats() };
    });
    // Ann is shortlisted and Eve hired for the job, and Ivy subscribes as an intern.
    expect(readers.map((r) => r.candidate)).toEqual([L.ann, L.eve, L.ivy]);
    // The old rooms keep every seat: dropping them is a separate, approved step.
    expect(after).toEqual(before);
  });

  it('stamps threads in UTC whatever the server timezone', async () => {
    const { skewSeconds } = await withNewcomer(async (tx) => {
      await tx.$executeRaw`SET LOCAL timezone = 'Africa/Kampala'`;
      await tx.$executeRaw`
        INSERT INTO chat_participants ("chatAreaId", "userId") VALUES (${L.roomR}::uuid, ${NEWCOMER}::uuid)`;
      await tx.$queryRaw`SELECT * FROM chat_threads_backfill()`;
      return newcomerThread(tx);
    });
    expect(skewSeconds).toBeLessThan(60);
  });

  it('never marks a thread that thread code made as left, whatever the run', async () => {
    await db.$executeRaw`
      UPDATE job_applications SET status = 'SHORTLISTED'
       WHERE "jobPostId" = ${L.jobR}::uuid AND "jobSeekerId" = ${L.eve}::uuid`;
    await db.$executeRaw`
      INSERT INTO chat_threads ("chatAreaId", "candidateId") VALUES (${L.roomR}::uuid, ${L.eve}::uuid)`;
    await db.$executeRaw`
      INSERT INTO audit_events ("actorId", action, entity, "entityId")
      VALUES (${L.eve}::uuid, 'CHAT_PARTICIPANT_REMOVED', 'chat_area', ${L.roomR})`;

    await db.$queryRaw`SELECT * FROM chat_threads_backfill()`;
    expect(await threadOf(L.roomR, L.eve)).toMatchObject({ left: false });
    await db.$queryRaw`SELECT * FROM chat_threads_backfill(reconcile_departures => true)`;
    expect(await threadOf(L.roomR, L.eve)).toMatchObject({ left: false });
  });

  it('never puts a message in a thread unless one of its two parties sent it', async () => {
    expect(await invariantBreaches()).toBe(0);
  });
});
