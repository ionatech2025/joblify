import { vi, describe, it, expect, beforeEach } from 'vitest';
import type * as ResendModule from '@/lib/email/resend';

// Money path (pipeline): company moves an applicant through stages — tenancy →
// audit'd status write + in-app notification → cache invalidation → best-effort
// email. Also covers recruiter notes.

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
    requireRole: vi.fn(),
    appFindFirst: vi.fn(),
    appUpdate: vi.fn(),
    appUpdateMany: vi.fn(),
    queryRaw: vi.fn(),
    notifCreate: vi.fn(),
    areaFindUnique: vi.fn(),
    partFindUnique: vi.fn(),
    partCreate: vi.fn(),
    partDeleteMany: vi.fn(),
    send: vi.fn(),
    isEmailSuppressed: vi.fn(),
    statusChangeTemplate: vi.fn(),
    notSelectedTemplate: vi.fn(),
    updateTag: vi.fn(),
    warn: vi.fn(),
    captureException: vi.fn(),
    afterCallbacks: [] as Array<() => unknown>,
  };
});

vi.mock('@/lib/auth', () => ({ requireRole: m.requireRole, AuthError: m.AuthError }));
vi.mock('@/lib/db', () => ({ db: { jobApplication: { findFirst: m.appFindFirst } } }));
vi.mock('@/lib/audit', () => ({
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: m.queryRaw,
      jobApplication: { update: m.appUpdate, updateMany: m.appUpdateMany },
      notification: { create: m.notifCreate },
      chatArea: { findUnique: m.areaFindUnique },
      chatParticipant: {
        findUnique: m.partFindUnique,
        create: m.partCreate,
        deleteMany: m.partDeleteMany,
      },
    }),
}));
// The SDK is the boundary: lib/email/resend.ts runs for real, so a send the
// API refuses reaches the action the way it does in production.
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
  statusChange: (t: unknown) => {
    m.statusChangeTemplate(t);
    return { subject: 's', text: 't', html: 'h' };
  },
  notSelected: (t: unknown) => {
    m.notSelectedTemplate(t);
    return { subject: 'n', text: 't', html: 'h' };
  },
}));
// Side effects must be registered through after() (a floating promise is
// dropped on Fluid Compute); the mock captures them so tests run them on purpose.
vi.mock('next/server', () => ({
  after: (fn: () => unknown) => {
    m.afterCallbacks.push(fn);
  },
}));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: m.warn } }));
vi.mock('@sentry/nextjs', () => ({ captureException: m.captureException }));
vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));

import { updateApplicantStatus, saveApplicantNote } from '@/app/actions/update-applicant-status';

async function runAfter(): Promise<void> {
  for (const cb of m.afterCallbacks.splice(0)) await cb();
}

const APP_ID = '33333333-3333-3333-3333-333333333333';

const APPLICATION = {
  id: APP_ID,
  status: 'SUBMITTED',
  jobSeekerId: 'seeker1',
  jobPostId: 'job1',
  jobSeeker: { email: 'seeker@x.com', firstName: 'Sam' },
  jobPost: { title: 'Engineer', company: { companyProfile: { companyName: 'Acme' } } },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('RESEND_API_KEY', 're_test');
  m.afterCallbacks.length = 0;
  m.isEmailSuppressed.mockResolvedValue(false);
  m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
  m.appFindFirst.mockResolvedValue({ ...APPLICATION });
  m.appUpdate.mockResolvedValue({});
  m.appUpdateMany.mockResolvedValue({ count: 1 });
  m.queryRaw.mockResolvedValue([{ verificationStatus: 'VERIFIED' }]);
  m.partDeleteMany.mockResolvedValue({ count: 0 });
  m.notifCreate.mockResolvedValue({});
  m.areaFindUnique.mockResolvedValue(null);
  m.partFindUnique.mockResolvedValue(null);
  m.partCreate.mockResolvedValue({});
  m.send.mockResolvedValue({ data: { id: 'email1' }, error: null });
});

describe('updateApplicantStatus', () => {
  it('propagates the auth error for non-companies', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED')).rejects.toThrow();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects an application on another company's job (tenancy)", async () => {
    m.appFindFirst.mockResolvedValue(null);
    await expect(updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED')).rejects.toThrow();
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
  });

  it('refuses to move a candidate who deleted their account, and sends them nothing', async () => {
    m.areaFindUnique.mockResolvedValue({ id: 'area1', title: 'Engineer chat' });
    m.appFindFirst.mockResolvedValue({
      ...APPLICATION,
      jobSeeker: { ...APPLICATION.jobSeeker, deletedAt: new Date('2026-11-28T00:00:00Z') },
    });
    const res = await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    await runAfter();
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/deleted their account/) });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('refuses to move an applicant on a deleted job, and sends the candidate nothing', async () => {
    m.appFindFirst.mockResolvedValue({
      ...APPLICATION,
      status: 'REJECTED',
      jobPost: { ...APPLICATION.jobPost, deletedAt: new Date('2026-11-28T00:00:00Z') },
    });
    const res = await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'REJECTED');
    await runAfter();
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/deleted/i) });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('refuses a company whose verification was revoked, and sends the candidate nothing', async () => {
    m.queryRaw.mockResolvedValue([{ verificationStatus: 'REJECTED' }]);
    const res = await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'SUBMITTED');
    await runAfter();
    expect(res).toEqual({ ok: false, error: expect.stringMatching(/no longer verified/i) });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('refuses to set WITHDRAWN on a candidate’s behalf', async () => {
    const res = await updateApplicantStatus(APP_ID, 'WITHDRAWN', 'SUBMITTED');
    expect(res).toMatchObject({
      ok: false,
      error: expect.stringMatching(/candidate can withdraw/i),
    });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
  });

  it('refuses to reopen an application the candidate withdrew', async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'WITHDRAWN' });
    const res = await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'WITHDRAWN');
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/withdrew/i) });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled(); // and no "you were shortlisted" email
  });

  it('is a no-op when the status is unchanged', async () => {
    await updateApplicantStatus(APP_ID, 'SUBMITTED', 'SUBMITTED');
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
    expect(m.updateTag).not.toHaveBeenCalled();
  });

  it('writes the status and notifies the jobseeker on the happy path', async () => {
    const res = await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    expect(res).toEqual({ ok: true, data: undefined });
    expect(m.appUpdateMany).toHaveBeenCalledWith({
      where: {
        id: APP_ID,
        status: 'SUBMITTED',
        jobSeeker: { deletedAt: null },
        jobPost: { deletedAt: null },
      },
      data: { status: 'SHORTLISTED' },
    });
    const notif = m.notifCreate.mock.calls[0]![0].data;
    expect(notif.userId).toBe('seeker1');
    expect(notif.kind).toBe('APPLICATION_STATUS_CHANGED');
    expect(notif.payload.status).toBe('SHORTLISTED');
    expect(notif.payload.jobTitle).toBe('Engineer');
    // The message is written for a person — a label, not the enum.
    expect(notif.payload.message).toContain('Shortlisted');
  });

  it('invalidates the applicant, notification, and pipeline caches', async () => {
    await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'SUBMITTED');
    expect(m.updateTag).toHaveBeenCalledWith('user:seeker1:applications');
    expect(m.updateTag).toHaveBeenCalledWith('user:seeker1:notifications');
    expect(m.updateTag).toHaveBeenCalledWith('job:job1:applicants');
  });

  it('emails the jobseeker (best-effort, post-write)', async () => {
    await updateApplicantStatus(APP_ID, 'OFFER_EXTENDED', 'SUBMITTED');
    expect(m.afterCallbacks).toHaveLength(1); // registered via after(), not floated
    await runAfter();
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.send.mock.calls[0]![0].to).toBe('seeker@x.com');
  });

  it('emails the label a person reads ("Interview scheduled"), not the enum', async () => {
    await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'SUBMITTED');
    await runAfter();
    expect(m.statusChangeTemplate.mock.calls[0]![0].status).toBe('Interview scheduled');
  });

  it('links the status email to the application page', async () => {
    await updateApplicantStatus(APP_ID, 'OFFER_EXTENDED', 'SUBMITTED');
    await runAfter();
    expect(m.statusChangeTemplate.mock.calls[0]![0].applicationUrl).toMatch(
      new RegExp(`/jobseeker/applications/${APP_ID}$`),
    );
  });

  it('sends the dedicated not-selected email on rejection, not a bare status line', async () => {
    await updateApplicantStatus(APP_ID, 'REJECTED', 'SUBMITTED');
    await runAfter();
    expect(m.statusChangeTemplate).not.toHaveBeenCalled();
    expect(m.notSelectedTemplate.mock.calls[0]![0]).toMatchObject({
      jobseekerName: 'Sam',
      jobTitle: 'Engineer',
      companyName: 'Acme',
    });
    expect(m.send.mock.calls[0]![0].subject).toBe('n');
  });

  it('does not email for VIEWED, only the in-app notification', async () => {
    await updateApplicantStatus(APP_ID, 'VIEWED', 'SUBMITTED');
    expect(m.notifCreate).toHaveBeenCalledTimes(1);
    expect(m.afterCallbacks).toHaveLength(0);
  });

  it('does not email for a backward correction', async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'INTERVIEW_SCHEDULED' });
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'INTERVIEW_SCHEDULED');
    expect(m.appUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.afterCallbacks).toHaveLength(0);
  });

  it.each([
    ['OFFER_EXTENDED', 'SHORTLISTED', 'Shortlisted'],
    ['HIRED', 'OFFER_EXTENDED', 'Offer extended'],
    ['REJECTED', 'VIEWED', 'Viewed'],
  ] as const)(
    'emails the new status when a move from %s to %s takes back the last email',
    async (from, to, label) => {
      m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: from });
      await updateApplicantStatus(APP_ID, to, from);
      await runAfter();
      expect(m.send).toHaveBeenCalledTimes(1);
      expect(m.statusChangeTemplate.mock.calls[0]![0].status).toBe(label);
    },
  );

  it('emails a rejected candidate who is brought back into the pipeline', async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'REJECTED' });
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'REJECTED');
    await runAfter();
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it('refuses a move from a status the recruiter no longer sees, and tells the candidate nothing', async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'REJECTED' });
    const res = await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'SUBMITTED');
    await runAfter();
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/changed before/i) });
    expect(m.appUpdateMany).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
    expect(m.updateTag).toHaveBeenCalledWith('job:job1:applicants');
  });

  it('refuses, without notifying anyone, when the status moved after it was read', async () => {
    m.appUpdateMany.mockResolvedValue({ count: 0 });
    const res = await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/changed before/i) });
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.afterCallbacks).toHaveLength(0);
    expect(m.updateTag).toHaveBeenCalledWith('job:job1:applicants');
  });

  it('does not email an address that bounced or complained (suppression applies here too)', async () => {
    m.isEmailSuppressed.mockResolvedValue(true);
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    await runAfter();
    expect(m.send).not.toHaveBeenCalled();
  });

  it('logs and reports a status email that Resend refuses', async () => {
    m.send.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'The to address is invalid' },
    });
    await updateApplicantStatus(APP_ID, 'OFFER_EXTENDED', 'SUBMITTED');
    await runAfter();
    expect(m.warn).toHaveBeenCalledWith(
      expect.objectContaining({ applicationId: APP_ID }),
      'status email send failed (non-blocking)',
    );
    expect(m.captureException).toHaveBeenCalledTimes(1);
  });

  it('keys each status email to one change, so a retried send cannot repeat it', async () => {
    await updateApplicantStatus(APP_ID, 'OFFER_EXTENDED', 'SUBMITTED');
    await runAfter();
    expect(m.send.mock.calls[0]![1].idempotencyKey).toMatch(
      new RegExp(`^status/${APP_ID}/OFFER_EXTENDED/`),
    );
  });

  // A key of application and status alone would make Resend drop the second
  // rejection below for 24 hours, leaving "Shortlisted" as the candidate's last
  // email although they were rejected.
  it('still emails a status the candidate already had once, after a move back', async () => {
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    await updateApplicantStatus(APP_ID, 'REJECTED', 'SUBMITTED');
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'REJECTED' });
    vi.setSystemTime(new Date('2026-12-02T09:01:00Z'));
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'REJECTED');
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'SHORTLISTED' });
    vi.setSystemTime(new Date('2026-12-02T09:02:00Z'));
    await updateApplicantStatus(APP_ID, 'REJECTED', 'SHORTLISTED');
    vi.useRealTimers();
    await runAfter();
    const keys = m.send.mock.calls.map(([, options]) => options.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });

  it('does not fail the transition when the email send fails', async () => {
    m.send.mockRejectedValue(new Error('resend down'));
    await expect(updateApplicantStatus(APP_ID, 'REJECTED', 'SUBMITTED')).resolves.toEqual({
      ok: true,
      data: undefined,
    });
    await expect(runAfter()).resolves.toBeUndefined(); // the failure is contained
    expect(m.appUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("adds a shortlisted applicant to the job's chat area and tells them", async () => {
    m.areaFindUnique.mockResolvedValue({ id: 'area1', title: 'Engineer' });
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    expect(m.partCreate).toHaveBeenCalledWith({ data: { chatAreaId: 'area1', userId: 'seeker1' } });
    const chatNotif = m.notifCreate.mock.calls
      .map((c) => c[0].data)
      .find((d) => d.kind === 'CHAT_AREA_ADDED');
    expect(chatNotif?.userId).toBe('seeker1');
    expect(chatNotif?.payload.chatAreaId).toBe('area1');
  });

  it('skips the chat join when the job has no chat area', async () => {
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('skips the chat auto-join for a FREE-plan company but still updates the status', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    m.areaFindUnique.mockResolvedValue({ id: 'area1', title: 'Engineer' });
    await updateApplicantStatus(APP_ID, 'SHORTLISTED', 'SUBMITTED');
    expect(m.appUpdateMany).toHaveBeenCalledTimes(1);
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('does not re-add an existing chat participant', async () => {
    m.areaFindUnique.mockResolvedValue({ id: 'area1', title: 'Engineer' });
    m.partFindUnique.mockResolvedValue({ chatAreaId: 'area1' });
    await updateApplicantStatus(APP_ID, 'HIRED', 'SUBMITTED');
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it("removes a rejected candidate from the job's chat area and never adds them", async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'SHORTLISTED' });
    m.areaFindUnique.mockResolvedValue({ id: 'area1', title: 'Engineer' });
    await updateApplicantStatus(APP_ID, 'REJECTED', 'SHORTLISTED');
    expect(m.partDeleteMany).toHaveBeenCalledWith({
      where: { userId: 'seeker1', chatArea: { jobPostId: 'job1' } },
    });
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('removes the chat seat even for a FREE-plan company', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'SHORTLISTED' });
    await updateApplicantStatus(APP_ID, 'VIEWED', 'SHORTLISTED');
    expect(m.partDeleteMany).toHaveBeenCalledTimes(1);
  });

  it('keeps the chat seat while the candidate moves within the chat-join stages', async () => {
    m.appFindFirst.mockResolvedValue({ ...APPLICATION, status: 'SHORTLISTED' });
    await updateApplicantStatus(APP_ID, 'INTERVIEW_SCHEDULED', 'SHORTLISTED');
    expect(m.partDeleteMany).not.toHaveBeenCalled();
  });
});

describe('saveApplicantNote', () => {
  it("rejects notes on another company's applicant (tenancy)", async () => {
    m.appFindFirst.mockResolvedValue(null);
    await expect(saveApplicantNote(APP_ID, 'great candidate')).rejects.toThrow();
    expect(m.appUpdate).not.toHaveBeenCalled();
  });

  it('saves the note and invalidates the pipeline cache', async () => {
    await saveApplicantNote(APP_ID, 'great candidate');
    expect(m.appUpdate.mock.calls[0]![0].data.recruiterNotes).toBe('great candidate');
    expect(m.updateTag).toHaveBeenCalledWith('job:job1:applicants');
  });

  it('truncates to 5000 chars and stores an empty note as null', async () => {
    await saveApplicantNote(APP_ID, 'x'.repeat(6000));
    expect(m.appUpdate.mock.calls[0]![0].data.recruiterNotes).toHaveLength(5000);
    await saveApplicantNote(APP_ID, '');
    expect(m.appUpdate.mock.calls[1]![0].data.recruiterNotes).toBeNull();
  });
});
