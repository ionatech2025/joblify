import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock('@clerk/nextjs/server', () => ({
  clerkClient: async () => ({ users: { getUser: m.getUser } }),
}));
vi.mock('@/lib/db', () => ({
  db: { user: { findFirst: m.findFirst, updateMany: m.updateMany, findUnique: m.findUnique } },
}));
vi.mock('@/lib/observability/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { claimOrphanedUser } from '@/lib/claim-orphaned-user';

// The shape of the backend SDK's ClerkAPIResponseError for a deleted user.
const notFound = (errors: { code: string }[] = [{ code: 'resource_not_found' }]) =>
  Object.assign(new Error('Not Found'), { status: 404, errors });
const claim = (emailVerified = true) =>
  claimOrphanedUser({ clerkUserId: 'user_prod', email: 'back@x.com', emailVerified });

describe('claimOrphanedUser', () => {
  let row: { id: string; clerkUserId: string; email: string; deletedAt: Date | null };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CLERK_ORPHAN_CLAIM_UNTIL', '2999-01-01T00:00:00Z');
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_live_placeholder');
    row = { id: 'u_old', clerkUserId: 'user_dev', email: 'back@x.com', deletedAt: null };
    m.findFirst.mockImplementation(async () => ({ id: row.id, clerkUserId: row.clerkUserId }));
    m.getUser.mockRejectedValue(notFound());
    m.updateMany.mockImplementation(async ({ where, data }) => {
      if (
        where.id !== row.id ||
        where.clerkUserId !== row.clerkUserId ||
        where.deletedAt !== null
      ) {
        return { count: 0 };
      }
      Object.assign(row, data);
      return { count: 1 };
    });
    m.findUnique.mockImplementation(async ({ where }) =>
      where.clerkUserId === row.clerkUserId ? { ...row } : null,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('relinks a verified email’s row whose old Clerk account is gone from this instance', async () => {
    await expect(claim()).resolves.toMatchObject({ id: 'u_old', clerkUserId: 'user_prod' });
    expect(m.getUser).toHaveBeenCalledWith('user_dev');
    expect(m.updateMany).toHaveBeenCalledWith({
      where: { id: 'u_old', clerkUserId: 'user_dev', deletedAt: null },
      data: { clerkUserId: 'user_prod' },
    });
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['unparseable', 'next month'],
    ['not an ISO date-time', '12/31/2999'],
    ['ISO-shaped but invalid', '2027-13-45T00:00:00Z'],
    ['in the past', '2000-01-01T00:00:00Z'],
  ])('claims nothing when the claim window is %s', async (_, until) => {
    vi.stubEnv('CLERK_ORPHAN_CLAIM_UNTIL', until);
    await expect(claim()).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it.each([
    ['a test key', 'sk_test_placeholder'],
    ['unset', undefined],
  ])('claims nothing inside the window when the Clerk secret key is %s', async (_, key) => {
    vi.stubEnv('CLERK_SECRET_KEY', key);
    await expect(claim()).resolves.toBeNull();
    expect(m.getUser).not.toHaveBeenCalled();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it('claims nothing for an unverified email', async () => {
    await expect(claim(false)).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it('claims nothing when the old Clerk account still exists here', async () => {
    m.getUser.mockResolvedValue({ id: 'user_dev' });
    await expect(claim()).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it('claims nothing when Clerk fails with anything but a 404', async () => {
    m.getUser.mockRejectedValue(Object.assign(new Error('Too Many Requests'), { status: 429 }));
    await expect(claim()).resolves.toBeNull();
    m.getUser.mockRejectedValue(new TypeError('fetch failed'));
    await expect(claim()).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it.each([
    ['a gateway page with no Clerk errors', []],
    ['an unknown route', [{ code: 'route_not_found' }]],
  ])('claims nothing for a 404 from %s', async (_, errors) => {
    m.getUser.mockRejectedValue(notFound(errors));
    await expect(claim()).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it('claims nothing when no other active row has the email', async () => {
    m.findFirst.mockResolvedValue(null);
    await expect(claim()).resolves.toBeNull();
    expect(m.updateMany).not.toHaveBeenCalled();
  });
});
