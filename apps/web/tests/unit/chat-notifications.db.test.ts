import { vi, describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';

// The one-unread-row-per-chat rule lives in a partial unique index and an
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
  return { requireUser: vi.fn() };
});

vi.mock('@/lib/auth', () => ({
  requireUser: m.requireUser,
  requireRole: vi.fn(),
  assertPlan: vi.fn(),
  AuthError: class extends Error {},
}));
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: async () => ({ success: true }) }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

import { db } from '@/lib/db';
import { sendChatMessage } from '@/app/actions/chat';
import { notificationHref } from '@/lib/ui/notifications';

const run = randomUUID().slice(0, 8);
const ids = {
  acme: randomUUID(),
  globex: randomUUID(),
  sam: randomUUID(),
  ada: randomUUID(),
  acmeRoom: '',
  globexRoom: '',
};

async function company(id: string, name: string) {
  await db.user.create({
    data: {
      id,
      clerkUserId: `c_${run}_${name}`,
      email: `${name}-${run}@x.test`,
      userType: 'COMPANY',
    },
  });
  await db.companyProfile.create({
    data: {
      userId: id,
      slug: `${name}-${run}`,
      companyName: name,
      industry: 'TECHNOLOGY',
      companySize: 'SIZE_1_10',
      description: 'x',
      verificationStatus: 'VERIFIED',
    },
  });
}

async function seeker(id: string, name: string) {
  await db.user.create({
    data: {
      id,
      clerkUserId: `c_${run}_${name}`,
      email: `${name}-${run}@x.test`,
      userType: 'JOB_SEEKER',
    },
  });
}

async function room(companyId: string, title: string, members: string[]) {
  const area = await db.chatArea.create({
    data: {
      kind: 'VIRTUAL_INTERN',
      companyId,
      title,
      participants: { create: [companyId, ...members].map((userId) => ({ userId })) },
    },
  });
  return area.id;
}

function post(senderId: string, chatAreaId: string, body: string) {
  m.requireUser.mockResolvedValue({ id: senderId });
  const fd = new FormData();
  fd.set('body', body);
  return sendChatMessage(chatAreaId, null, fd);
}

async function aboutRoom(userId: string, chatAreaId: string) {
  const rows = await db.notification.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } });
  return rows
    .map((n) => ({ ...n, payload: n.payload as Record<string, unknown> }))
    .filter((n) => n.payload.chatAreaId === chatAreaId);
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('chat message notifications (real SQL)', () => {
  beforeAll(async () => {
    await company(ids.acme, 'Acme');
    await company(ids.globex, 'Globex');
    await seeker(ids.sam, 'sam');
    await seeker(ids.ada, 'ada');
    ids.acmeRoom = await room(ids.acme, 'Acme interns', [ids.sam, ids.ada]);
    ids.globexRoom = await room(ids.globex, 'Globex interns', [ids.sam]);
  });

  beforeEach(async () => {
    await db.notification.deleteMany({
      where: { userId: { in: [ids.acme, ids.globex, ids.sam, ids.ada] } },
    });
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [ids.acme, ids.globex, ids.sam, ids.ada] } } });
    await db.$disconnect();
  });

  it('gives every other participant one unread row, however many messages the company posts', async () => {
    for (const body of ['Welcome', 'Interview on Friday at 10:00', 'Bring your ID']) {
      expect(await post(ids.acme, ids.acmeRoom, body)).toEqual({ ok: true });
    }
    for (const candidate of [ids.sam, ids.ada]) {
      const rows = await aboutRoom(candidate, ids.acmeRoom);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.readAt).toBeNull();
      expect(notificationHref(rows[0]!, 'JOB_SEEKER')).toBe(`/jobseeker/chats/${ids.acmeRoom}`);
      expect(rows[0]!.payload.message).toContain('Acme');
    }
    expect(await aboutRoom(ids.acme, ids.acmeRoom)).toHaveLength(0);
  });

  it('notifies nobody when a candidate posts', async () => {
    expect(await post(ids.sam, ids.acmeRoom, 'Thanks!')).toEqual({ ok: true });
    for (const user of [ids.acme, ids.sam, ids.ada]) {
      expect(await aboutRoom(user, ids.acmeRoom)).toHaveLength(0);
    }
  });

  it('opens a new unread row after the candidate read the last one', async () => {
    await post(ids.acme, ids.acmeRoom, 'First');
    await db.notification.updateMany({ where: { userId: ids.sam }, data: { readAt: new Date() } });
    await post(ids.acme, ids.acmeRoom, 'Second');
    const rows = await aboutRoom(ids.sam, ids.acmeRoom);
    expect(rows.map((n) => n.readAt === null)).toEqual([false, true]);
  });

  it('keeps one unread row per chat, not one per person', async () => {
    await post(ids.acme, ids.acmeRoom, 'From Acme');
    await post(ids.globex, ids.globexRoom, 'From Globex');
    expect(await aboutRoom(ids.sam, ids.acmeRoom)).toHaveLength(1);
    expect(await aboutRoom(ids.sam, ids.globexRoom)).toHaveLength(1);
    expect(await aboutRoom(ids.ada, ids.globexRoom)).toHaveLength(0);
  });
});
