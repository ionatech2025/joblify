import { vi, describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';

// The claim against the real partial unique index on active emails (citext):
// which rows it sees, and that two requests claiming at once both end on the
// same row. Skips without TEST_DATABASE_URL; see docs/TESTING.md.

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
  process.env.CLERK_ORPHAN_CLAIM_UNTIL = '2999-01-01T00:00:00Z';
  process.env.CLERK_SECRET_KEY = 'sk_live_placeholder';
  return {
    signedIn: { clerkUserId: '', email: '' },
    // Every old Clerk ID here is from another instance, so this one has none.
    getUser: vi.fn().mockRejectedValue(
      Object.assign(new Error('Not Found'), {
        status: 404,
        errors: [{ code: 'resource_not_found' }],
      }),
    ),
  };
});

vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: m.signedIn.clerkUserId }),
  currentUser: async () => ({
    firstName: null,
    lastName: null,
    imageUrl: null,
    primaryEmailAddress: {
      emailAddress: m.signedIn.email,
      verification: { status: 'verified' },
    },
    emailAddresses: [],
  }),
  clerkClient: async () => ({ users: { getUser: m.getUser } }),
}));
vi.mock('@/lib/observability/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { claimOrphanedUser } from '@/lib/claim-orphaned-user';

const run = randomUUID().slice(0, 8);
const clerkId = (name: string) => `c_${run}_${name}`;
const email = (name: string) => `${name}-${run}@x.test`;

describe.skipIf(!process.env.TEST_DATABASE_URL)('claimOrphanedUser (real SQL)', () => {
  afterAll(async () => {
    await db.user.deleteMany({ where: { clerkUserId: { startsWith: `c_${run}_` } } });
    await db.$disconnect();
  });

  it('relinks the active row holding the email, matched case-insensitively', async () => {
    const old = await db.user.create({
      data: { clerkUserId: clerkId('ada_dev'), email: email('ada') },
    });
    // The active-email index is what made a new row impossible.
    await expect(
      db.user.create({ data: { clerkUserId: clerkId('ada_prod'), email: email('ada') } }),
    ).rejects.toThrow();

    const claimed = await claimOrphanedUser({
      clerkUserId: clerkId('ada_prod'),
      email: email('ada').toUpperCase(),
      emailVerified: true,
    });

    expect(claimed).toMatchObject({ id: old.id, clerkUserId: clerkId('ada_prod') });
    await expect(db.user.findUnique({ where: { id: old.id } })).resolves.toMatchObject({
      clerkUserId: clerkId('ada_prod'),
    });
  });

  it('ignores a soft-deleted row with the email', async () => {
    const gone = await db.user.create({
      data: { clerkUserId: clerkId('sam_dev'), email: email('sam'), deletedAt: new Date() },
    });

    await expect(
      claimOrphanedUser({
        clerkUserId: clerkId('sam_prod'),
        email: email('sam'),
        emailVerified: true,
      }),
    ).resolves.toBeNull();
    await expect(db.user.findUnique({ where: { id: gone.id } })).resolves.toMatchObject({
      clerkUserId: clerkId('sam_dev'),
    });
  });

  it('is a no-op the second time', async () => {
    const old = await db.user.create({
      data: { clerkUserId: clerkId('kim_dev'), email: email('kim') },
    });
    const input = { clerkUserId: clerkId('kim_prod'), email: email('kim'), emailVerified: true };

    const first = await claimOrphanedUser(input);
    await expect(claimOrphanedUser(input)).resolves.toBeNull();

    await expect(db.user.findUnique({ where: { id: old.id } })).resolves.toEqual(first);
  });

  it('gives two racing first requests after sign-up the same old row', async () => {
    const old = await db.user.create({
      data: { clerkUserId: clerkId('lee_dev'), email: email('lee') },
    });
    m.signedIn.clerkUserId = clerkId('lee_prod');
    m.signedIn.email = email('lee');

    const [a, b] = await Promise.all([currentUser(), currentUser()]);

    expect(a).toMatchObject({ id: old.id, clerkUserId: clerkId('lee_prod') });
    expect(b).toEqual(a);
    await expect(db.user.count({ where: { email: email('lee') } })).resolves.toBe(1);
  });
});
