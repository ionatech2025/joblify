import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createCompanyProfile, updateCompanyProfile } from '@/app/actions/company';

const m = vi.hoisted(() => ({
  requireUser: vi.fn(),
  requireRole: vi.fn(),
  companyFindUnique: vi.fn(),
  companyFindFirst: vi.fn(),
  companyCreate: vi.fn(),
  companyUpdateMany: vi.fn(),
  userUpdate: vi.fn(),
  seekerProfileFindUnique: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireUser: m.requireUser,
  requireRole: m.requireRole,
  AuthError: class extends Error {
    constructor(public code: string) {
      super(code);
    }
  },
}));

vi.mock('@/lib/db', () => ({
  db: {
    companyProfile: {
      findUnique: m.companyFindUnique,
      findFirst: m.companyFindFirst,
    },
    user: {
      update: m.userUpdate,
    },
    jobSeekerProfile: { findUnique: m.seekerProfileFindUnique },
  },
}));

vi.mock('@/lib/audit', () => ({
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      user: { update: m.userUpdate },
      companyProfile: { create: m.companyCreate, updateMany: m.companyUpdateMany },
    }),
}));

vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

const PROFILE = {
  companyName: 'Acme Technologies',
  industry: 'TECHNOLOGY' as const,
  companySize: 'SIZE_51_200' as const,
  description: 'Building world class technology solutions for enterprises.',
  website: 'https://acme.example',
};

beforeEach(() => {
  vi.clearAllMocks();
  m.requireUser.mockResolvedValue({ id: 'user-1', email: 'jim@ymail.com', userType: 'JOB_SEEKER' });
  m.seekerProfileFindUnique.mockResolvedValue(null);
  m.requireRole.mockResolvedValue({ id: 'user-1', email: 'jim@ymail.com' });
  m.companyFindUnique.mockResolvedValue(null);
  m.companyFindFirst.mockResolvedValue(null);
  m.companyCreate.mockResolvedValue({ id: 'comp-1' });
  m.companyUpdateMany.mockResolvedValue({ count: 1 });
  m.userUpdate.mockResolvedValue({});
});

describe('createCompanyProfile', () => {
  it('creates the profile', async () => {
    expect(await createCompanyProfile(PROFILE)).toEqual({ ok: true, data: undefined });
    expect(m.companyCreate).toHaveBeenCalled();
  });

  it('turns a brand-new account with no jobseeker profile into a company', async () => {
    expect(await createCompanyProfile(PROFILE)).toEqual({ ok: true, data: undefined });
    expect(m.userUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userType: 'COMPANY' }) }),
    );
  });

  it('refuses to convert a jobseeker who has a profile, so their applications stay theirs', async () => {
    m.seekerProfileFindUnique.mockResolvedValue({ id: 'seeker-profile-1' });
    const res = await createCompanyProfile(PROFILE);
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/separate account/) });
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.companyCreate).not.toHaveBeenCalled();
  });

  it('refuses to convert an admin account', async () => {
    m.requireUser.mockResolvedValue({ id: 'admin-1', email: 'a@joblify.test', userType: 'ADMIN' });
    const res = await createCompanyProfile(PROFILE);
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/separate account/) });
    expect(m.userUpdate).not.toHaveBeenCalled();
    expect(m.companyCreate).not.toHaveBeenCalled();
  });

  it('returns, not throws, a company name that is already registered', async () => {
    m.companyFindFirst.mockResolvedValue({ id: 'existing-id' });
    expect(await createCompanyProfile(PROFILE)).toEqual({
      ok: false,
      error: 'A company with this name is already registered.',
    });
    expect(m.companyCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['website', 'javascript:alert(1)'],
    ['website', 'data:text/html,hi'],
    ['website', 'ftp://acme.example'],
    ['linkedin', 'javascript:alert(1)'],
    ['linkedin', 'data:text/html,hi'],
  ])('refuses a %s that is not an http(s) address (%s)', async (field, url) => {
    expect(await createCompanyProfile({ ...PROFILE, [field]: url })).toEqual({
      ok: false,
      error: 'Use an address that starts with http:// or https://',
    });
    expect(m.companyCreate).not.toHaveBeenCalled();
  });

  it('returns the schema message for invalid input', async () => {
    expect(await createCompanyProfile({ ...PROFILE, description: 'short' })).toEqual({
      ok: false,
      error: 'Description must be at least 20 characters',
    });
    expect(m.companyCreate).not.toHaveBeenCalled();
  });
});

describe('updateCompanyProfile', () => {
  const stored = (verificationStatus: 'PENDING' | 'VERIFIED' | 'REJECTED') => ({
    id: 'comp-1',
    logoUrl: null,
    companyName: PROFILE.companyName,
    website: PROFILE.website,
    verificationStatus,
  });

  it("saves other fields for a verified company whose imported name and website fail today's rules", async () => {
    m.companyFindUnique.mockResolvedValue({
      ...stored('VERIFIED'),
      companyName: '  Legacy Co ',
      website: '',
    });
    const res = await updateCompanyProfile({
      industry: PROFILE.industry,
      companySize: PROFILE.companySize,
      description: PROFILE.description,
      address: 'Plot 9, Jinja Road',
    });
    expect(res).toEqual({ ok: true, data: undefined });
    const { data } = m.companyUpdateMany.mock.calls[0]![0];
    expect(data.address).toBe('Plot 9, Jinja Road');
    expect(data).not.toHaveProperty('companyName');
    expect(data).not.toHaveProperty('website');
  });

  it('keeps a verified company verified under its name and website, whatever the request sends', async () => {
    m.companyFindUnique.mockResolvedValue(stored('VERIFIED'));
    const res = await updateCompanyProfile({
      ...PROFILE,
      companyName: 'Acme Bank',
      website: 'acme-bank.example',
      description: 'A new, longer company story.',
    });
    expect(res).toEqual({ ok: true, data: undefined });
    const { data } = m.companyUpdateMany.mock.calls[0]![0];
    expect(data.description).toBe('A new, longer company story.');
    expect(data).not.toHaveProperty('companyName');
    expect(data).not.toHaveProperty('website');
    expect(data).not.toHaveProperty('verificationStatus');
  });

  it('resubmits a rejected company: back to PENDING, keeping the old reason for the reviewer', async () => {
    m.companyFindUnique.mockResolvedValue(stored('REJECTED'));
    const res = await updateCompanyProfile({ ...PROFILE, companyName: 'Acme Technologies Ltd' });
    expect(res).toEqual({ ok: true, data: undefined });
    const { data } = m.companyUpdateMany.mock.calls[0]![0];
    expect(data).toMatchObject({
      companyName: 'Acme Technologies Ltd',
      verificationStatus: 'PENDING',
    });
    expect(data).not.toHaveProperty('rejectionReason');
  });

  it('writes only while the profile still has the status the rules were checked against', async () => {
    m.companyFindUnique.mockResolvedValue(stored('PENDING'));
    await updateCompanyProfile(PROFILE);
    expect(m.companyUpdateMany.mock.calls[0]![0].where).toEqual({
      id: 'comp-1',
      verificationStatus: 'PENDING',
    });
  });

  it('refuses a rename that races an admin approval (read PENDING, verified before the write)', async () => {
    m.companyFindUnique.mockResolvedValue(stored('PENDING'));
    m.companyUpdateMany.mockResolvedValue({ count: 0 });
    const res = await updateCompanyProfile({ ...PROFILE, companyName: 'Acme Bank' });
    expect(res).toMatchObject({
      ok: false,
      error: expect.stringMatching(/verification status changed/i),
    });
    expect(m.userUpdate).not.toHaveBeenCalled();
  });

  it('returns the schema message for invalid input', async () => {
    m.companyFindUnique.mockResolvedValue(stored('PENDING'));
    expect(await updateCompanyProfile({ ...PROFILE, website: 'not a url' })).toEqual({
      ok: false,
      error: 'Invalid website URL',
    });
    expect(m.companyUpdateMany).not.toHaveBeenCalled();
  });
});
