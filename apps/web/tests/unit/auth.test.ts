import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  redirectToSignIn: vi.fn(),
  userFindUnique: vi.fn(),
  userCreate: vi.fn(),
  userFindFirst: vi.fn(),
  userUpdateMany: vi.fn(),
  clerkCurrentUser: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock('@clerk/nextjs/server', () => ({
  auth: m.auth,
  currentUser: m.clerkCurrentUser,
  clerkClient: async () => ({ users: { getUser: m.getUser } }),
}));
vi.mock('@/lib/db', () => ({
  db: {
    user: {
      findUnique: m.userFindUnique,
      create: m.userCreate,
      findFirst: m.userFindFirst,
      updateMany: m.userUpdateMany,
    },
  },
}));
vi.mock('@/lib/observability/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { AuthError, currentUser, requireUser } from '@/lib/auth';

// Clerk's redirectToSignIn() throws Next's redirect and never returns. Like the
// real one, it sends the caller back to the request's own URL unless the
// caller passes another, or null for none.
class Redirected extends Error {}
const PAGE = 'https://joblify.test/jobs/eng/apply';

describe('AuthError', () => {
  it('carries a code', () => {
    const e = new AuthError('FORBIDDEN');
    expect(e.code).toBe('FORBIDDEN');
    expect(e.name).toBe('AuthError');
  });
});

describe('requireUser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.redirectToSignIn.mockImplementation((opts: { returnBackUrl?: string | null } = {}) => {
      const back = opts.returnBackUrl === null ? '' : (opts.returnBackUrl ?? PAGE);
      throw new Redirected(`/sign-in?redirect_url=${encodeURIComponent(back)}`);
    });
  });

  it('returns the local user when signed in', async () => {
    m.auth.mockResolvedValue({ userId: 'clerk_1', redirectToSignIn: m.redirectToSignIn });
    m.userFindUnique.mockResolvedValue({ id: 'u1', deletedAt: null });
    await expect(requireUser()).resolves.toMatchObject({ id: 'u1' });
  });

  it('sends a signed-out caller to sign-in with a way back to the page it was on', async () => {
    m.auth.mockResolvedValue({ userId: null, redirectToSignIn: m.redirectToSignIn });
    await expect(requireUser()).rejects.toThrow(`redirect_url=${encodeURIComponent(PAGE)}`);
  });
});

describe('currentUser for a person returning from another Clerk instance', () => {
  // Their row from the old instance still holds the email, so creating a row
  // for the new Clerk ID collides with the active-email unique index.
  let row: { id: string; clerkUserId: string; email: string; deletedAt: Date | null };
  type Verification = { status: string } | null | undefined;
  const address = (emailAddress: string, verification: Verification) => ({
    emailAddress,
    verification,
  });
  const signedUpAgain = (
    primary: ReturnType<typeof address>,
    emailAddresses: ReturnType<typeof address>[] = [primary],
  ) =>
    m.clerkCurrentUser.mockResolvedValue({
      firstName: 'Ada',
      lastName: null,
      imageUrl: null,
      primaryEmailAddress: primary,
      emailAddresses,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CLERK_ORPHAN_CLAIM_UNTIL', '2999-01-01T00:00:00Z');
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_live_placeholder');
    row = { id: 'u_old', clerkUserId: 'user_dev', email: 'back@x.com', deletedAt: null };
    m.auth.mockResolvedValue({ userId: 'user_prod' });
    m.userFindUnique.mockImplementation(async ({ where }) =>
      where.clerkUserId === row.clerkUserId ? { ...row } : null,
    );
    m.userCreate.mockRejectedValue(new Error('Unique constraint failed on the fields: (`email`)'));
    m.userFindFirst.mockImplementation(async ({ where }) =>
      where.email === row.email ? { id: row.id, clerkUserId: row.clerkUserId } : null,
    );
    m.getUser.mockRejectedValue(
      Object.assign(new Error('Not Found'), {
        status: 404,
        errors: [{ code: 'resource_not_found' }],
      }),
    );
    m.userUpdateMany.mockImplementation(async ({ where, data }) => {
      if (where.clerkUserId !== row.clerkUserId) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('gets their old row back, linked to the new Clerk ID', async () => {
    signedUpAgain(address('back@x.com', { status: 'verified' }));
    await expect(currentUser()).resolves.toMatchObject({ id: 'u_old', clerkUserId: 'user_prod' });
  });

  it.each<[string, Verification]>([
    ['unverified', { status: 'unverified' }],
    ['transferable', { status: 'transferable' }],
    ['failed', { status: 'failed' }],
    ['expired', { status: 'expired' }],
    ['null', null],
    ['missing', undefined],
  ])('gets nothing while their email verification is %s', async (_, verification) => {
    signedUpAgain(address('back@x.com', verification));
    await expect(currentUser()).resolves.toBeNull();
    expect(row.clerkUserId).toBe('user_dev');
  });

  it('takes the email and its verification from the primary address, not the first', async () => {
    const primary = address('back@x.com', { status: 'verified' });
    signedUpAgain(primary, [address('other@x.com', { status: 'unverified' }), primary]);
    await expect(currentUser()).resolves.toMatchObject({ id: 'u_old', clerkUserId: 'user_prod' });
  });
});
