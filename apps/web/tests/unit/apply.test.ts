import { vi, describe, it, expect, beforeEach } from 'vitest';
import type * as ResendModule from '@/lib/email/resend';
import { Prisma } from '@prisma/client';

const m = vi.hoisted(() => {
  class AuthError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.name = 'AuthError';
      this.code = code;
    }
  }
  return {
    AuthError,
    checkBotId: vi.fn(),
    requireRole: vi.fn(),
    applyLimit: vi.fn(),
    resumeFindFirst: vi.fn(),
    liveResume: vi.fn(),
    jobFindFirst: vi.fn(),
    appFindUnique: vi.fn(),
    appCreate: vi.fn(),
    confirmTemplate: vi.fn(),
    appFindFirst: vi.fn(),
    appUpdate: vi.fn(),
    appUpdateMany: vi.fn(),
    chatPartDeleteMany: vi.fn(),
    notifCreate: vi.fn(),
    isEmailSuppressed: vi.fn(),
    send: vi.fn(),
    runResumeParse: vi.fn(),
    runMatchScore: vi.fn(),
    captureException: vi.fn(),
    afterCallbacks: [] as Array<() => unknown>,
  };
});

vi.mock('botid/server', () => ({ checkBotId: m.checkBotId }));
vi.mock('@/lib/auth', () => ({ requireRole: m.requireRole, AuthError: m.AuthError }));
vi.mock('@/lib/ratelimit', () => ({ applyLimit: m.applyLimit }));
vi.mock('@/lib/db', () => ({
  db: {
    resume: { findFirst: m.resumeFindFirst },
    jobPost: { findFirst: m.jobFindFirst },
    jobApplication: {
      findUnique: m.appFindUnique,
      findFirst: m.appFindFirst,
      update: m.appUpdate,
    },
  },
}));
vi.mock('@/lib/audit', () => ({
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: m.liveResume,
      jobApplication: { create: m.appCreate, update: m.appUpdate, updateMany: m.appUpdateMany },
      notification: { create: m.notifCreate },
      chatParticipant: { deleteMany: m.chatPartDeleteMany },
    }),
}));
vi.mock('@/lib/cache', () => ({
  tags: {
    userApplications: () => 'u',
    jobApplicants: () => 'j',
    notifications: () => 'n',
  },
}));
vi.mock('resend', () => ({
  Resend: class {
    emails = { send: m.send };
  },
}));
vi.mock('@/lib/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof ResendModule>()),
  isEmailSuppressed: m.isEmailSuppressed,
}));
vi.mock('@/lib/email/templates', () => ({
  applicationConfirm: (t: unknown) => {
    m.confirmTemplate(t);
    return { subject: 's', text: 't', html: 'h' };
  },
}));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@sentry/nextjs', () => ({ captureException: m.captureException }));
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('next/server', () => ({
  after: (fn: () => unknown) => {
    m.afterCallbacks.push(fn);
  },
}));
vi.mock('@/workflows/resume-parse.workflow', () => ({ runResumeParse: m.runResumeParse }));
vi.mock('@/workflows/match-score.workflow', () => ({ runMatchScore: m.runMatchScore }));

import { submitApplication, withdrawApplication } from '@/app/actions/apply';

const JOB_ID = '11111111-1111-1111-1111-111111111111';
const RESUME_ID = '22222222-2222-2222-2222-222222222222';

function fd(over: Record<string, string | null> = {}) {
  const f = new FormData();
  f.set('jobId', JOB_ID);
  f.set('jobSlug', 'engineer');
  f.set('resumeId', RESUME_ID);
  f.set('acknowledgedDataUse', 'on');
  for (const [k, v] of Object.entries(over)) {
    if (v === null) f.delete(k);
    else f.set(k, v);
  }
  return f;
}

describe('submitApplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('RESEND_API_KEY', 're_test');
    m.afterCallbacks.length = 0;
    m.checkBotId.mockResolvedValue({ isBot: false });
    m.requireRole.mockResolvedValue({ id: 'user1', email: 'a@x.com', firstName: 'A' });
    m.applyLimit.mockResolvedValue({ success: true });
    m.resumeFindFirst.mockResolvedValue({ id: RESUME_ID });
    m.liveResume.mockResolvedValue([{ id: RESUME_ID }]);
    m.jobFindFirst.mockResolvedValue({
      id: JOB_ID,
      title: 'Engineer',
      company: {
        deletedAt: null,
        companyProfile: { companyName: 'Acme', verificationStatus: 'VERIFIED' },
      },
    });
    m.appFindUnique.mockResolvedValue(null);
    m.appCreate.mockResolvedValue({ id: 'app1', status: 'SUBMITTED' });
    m.isEmailSuppressed.mockResolvedValue(false);
    m.send.mockResolvedValue({ data: { id: 'email1' }, error: null });
  });

  it('fails CLOSED: a job whose company has no profile row cannot be applied to', async () => {
    m.jobFindFirst.mockResolvedValue({
      id: JOB_ID,
      title: 'Engineer',
      company: { deletedAt: null, companyProfile: null },
    });
    const res = await submitApplication(fd());
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/unverified/i) });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('rejects a job whose company account has been deleted', async () => {
    m.jobFindFirst.mockResolvedValue({
      id: JOB_ID,
      title: 'Engineer',
      company: {
        deletedAt: new Date(),
        companyProfile: { companyName: 'Acme', verificationStatus: 'VERIFIED' },
      },
    });
    const res = await submitApplication(fd());
    expect(res.ok).toBe(false);
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('rejects detected bots before creating anything', async () => {
    m.checkBotId.mockResolvedValue({ isBot: true });
    expect(await submitApplication(fd())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/suspicious/i),
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('propagates the auth error for non-jobseekers', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(submitApplication(fd())).rejects.toThrow();
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('enforces the per-user daily rate limit', async () => {
    m.applyLimit.mockResolvedValue({ success: false });
    expect(await submitApplication(fd())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/limit/i),
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('rejects invalid input (non-uuid resume id)', async () => {
    expect(await submitApplication(fd({ resumeId: 'nope' }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/invalid/i),
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('rejects a missing data-use acknowledgement', async () => {
    expect(await submitApplication(fd({ acknowledgedDataUse: null }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/invalid/i),
    });
  });

  it('refuses a résumé that is not the caller’s, or was deleted in another tab, with a message', async () => {
    m.resumeFindFirst.mockResolvedValue(null);
    expect(await submitApplication(fd())).toEqual({
      ok: false,
      error: 'That résumé is no longer available. Choose another.',
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('refuses a résumé deleted after the check but before the insert, creating nothing', async () => {
    m.liveResume.mockResolvedValue([]);
    expect(await submitApplication(fd())).toEqual({
      ok: false,
      error: 'That résumé is no longer available. Choose another.',
    });
    expect(m.appCreate).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
  });

  it('does not spend the daily quota on a request it refuses for another reason', async () => {
    m.appFindUnique.mockResolvedValue({ id: 'existing-app' });
    await submitApplication(fd());
    m.jobFindFirst.mockResolvedValue(null);
    await submitApplication(fd());
    await submitApplication(fd({ resumeId: 'nope' }));
    expect(m.applyLimit).not.toHaveBeenCalled();
  });

  it('treats a double submit that loses the race on the unique index as applied', async () => {
    m.appCreate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    expect(await submitApplication(fd())).toEqual({ ok: true, data: 'already-applied' });
  });

  it('rejects a job that is not live', async () => {
    m.jobFindFirst.mockResolvedValue(null);
    expect(await submitApplication(fd())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not available/i),
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('rejects applying after the application deadline has passed', async () => {
    m.jobFindFirst.mockResolvedValue({
      id: JOB_ID,
      title: 'Engineer',
      applicationDeadline: new Date('2020-01-01T00:00:00Z'),
      company: {
        deletedAt: null,
        companyProfile: { companyName: 'Acme', verificationStatus: 'VERIFIED' },
      },
    });
    expect(await submitApplication(fd())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/deadline/i),
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('allows applying when the deadline is still in the future', async () => {
    m.jobFindFirst.mockResolvedValue({
      id: JOB_ID,
      title: 'Engineer',
      applicationDeadline: new Date('2099-01-01T00:00:00Z'),
      company: {
        deletedAt: null,
        companyProfile: { companyName: 'Acme', verificationStatus: 'VERIFIED' },
      },
    });
    await expect(submitApplication(fd())).resolves.toEqual({ ok: true, data: 'submitted' });
    expect(m.appCreate).toHaveBeenCalledTimes(1);
  });

  it('tells a retry that finds the application that it was received, and creates nothing', async () => {
    m.appFindUnique.mockResolvedValue({ id: 'existing-app' });
    expect(await submitApplication(fd())).toEqual({ ok: true, data: 'already-applied' });
    expect(m.appCreate).not.toHaveBeenCalled();
    expect(m.applyLimit).not.toHaveBeenCalled();
  });

  it('accepts a letter that fits the 5,000-character counter though the browser sends CRLF', async () => {
    // The textarea counts a line break as one character; form submission sends two.
    const asTyped = `${'x'.repeat(99)}\n`.repeat(50);
    expect(asTyped).toHaveLength(5000);
    const sent = asTyped.replaceAll('\n', '\r\n');

    expect(await submitApplication(fd({ coverLetter: sent }))).toMatchObject({ ok: true });
    expect(m.appCreate.mock.calls[0]![0].data.coverLetter).toBe(asTyped);
  });

  it('still refuses a cover letter over 5,000 characters', async () => {
    expect(await submitApplication(fd({ coverLetter: 'x'.repeat(5001) }))).toMatchObject({
      ok: false,
    });
    expect(m.appCreate).not.toHaveBeenCalled();
  });

  it('creates the application with the right ownership on the happy path', async () => {
    await submitApplication(fd({ coverLetter: 'hi' }));
    expect(m.appCreate).toHaveBeenCalledTimes(1);
    const data = m.appCreate.mock.calls[0]![0].data;
    expect(data.jobPostId).toBe(JOB_ID);
    expect(data.jobSeekerId).toBe('user1');
    expect(data.resumeId).toBe(RESUME_ID);
    expect(data.coverLetter).toBe('hi');
    expect(data.status).toBe('SUBMITTED');
  });

  it('links the confirmation email to the new application', async () => {
    await submitApplication(fd());
    for (const cb of m.afterCallbacks.splice(0)) await cb();
    expect(m.confirmTemplate.mock.calls[0]![0].applicationUrl).toMatch(
      /\/jobseeker\/applications\/app1$/,
    );
  });

  it('reports a confirmation email that Resend refuses', async () => {
    m.send.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'The to address is invalid' },
    });
    await submitApplication(fd());
    for (const cb of m.afterCallbacks.splice(0)) await cb();
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('validation_error') }),
    );
  });
});

describe('withdrawApplication', () => {
  const APP_ID = '33333333-3333-3333-3333-333333333333';

  beforeEach(() => {
    vi.clearAllMocks();
    m.requireRole.mockResolvedValue({ id: 'user1', email: 'a@x.com', firstName: 'A' });
    m.appFindFirst.mockResolvedValue({
      id: APP_ID,
      status: 'SUBMITTED',
      jobPost: { id: JOB_ID, title: 'Engineer', companyId: 'company1' },
    });
    m.appUpdateMany.mockResolvedValue({ count: 1 });
    m.notifCreate.mockResolvedValue({});
  });

  it('propagates the auth error for non-jobseekers', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(withdrawApplication(APP_ID, 'SUBMITTED')).rejects.toThrow();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects an application that isn't the caller's own", async () => {
    m.appFindFirst.mockResolvedValue(null);
    await expect(withdrawApplication(APP_ID, 'SUBMITTED')).rejects.toThrow();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it('rejects withdrawing an already-closed application', async () => {
    m.appFindFirst.mockResolvedValue({
      id: APP_ID,
      status: 'HIRED',
      jobPost: { id: JOB_ID, title: 'Engineer', companyId: 'company1' },
    });
    expect(await withdrawApplication(APP_ID, 'HIRED')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/already closed/i),
    });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it('sets WITHDRAWN and notifies the company on the happy path', async () => {
    await withdrawApplication(APP_ID, 'SUBMITTED');
    expect(m.appUpdateMany).toHaveBeenCalledWith({
      where: { id: APP_ID, status: 'SUBMITTED' },
      data: { status: 'WITHDRAWN' },
    });
    expect(m.notifCreate).toHaveBeenCalledTimes(1);
    expect(m.notifCreate.mock.calls[0]![0].data.userId).toBe('company1');
  });

  it("removes the candidate from the job's chat area", async () => {
    await withdrawApplication(APP_ID, 'SUBMITTED');
    expect(m.chatPartDeleteMany).toHaveBeenCalledWith({
      where: { userId: 'user1', chatArea: { jobPostId: JOB_ID } },
    });
  });
  it('keeps an offer the candidate never saw: a withdrawal sent from an older status changes nothing', async () => {
    m.appFindFirst.mockResolvedValue({
      id: APP_ID,
      status: 'OFFER_EXTENDED',
      jobPost: { id: JOB_ID, title: 'Engineer', companyId: 'company1' },
    });
    expect(await withdrawApplication(APP_ID, 'SUBMITTED')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changed before your withdrawal.*Refresh/),
    });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.chatPartDeleteMany).not.toHaveBeenCalled();
  });

  it('does not overwrite a recruiter decision that landed after the candidate loaded the page', async () => {
    m.appUpdateMany.mockResolvedValue({ count: 0 });
    expect(await withdrawApplication(APP_ID, 'SUBMITTED')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changed before your withdrawal/i),
    });
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.chatPartDeleteMany).not.toHaveBeenCalled();
  });
});
