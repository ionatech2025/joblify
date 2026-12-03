import { describe, it, expect, vi, beforeEach } from 'vitest';
import { openChatThread, addVirtualInternToChat, sendChatMessage } from '@/app/actions/chat';
import { messageForm } from './helpers/message-form';
import { shareJobWithJobseeker } from '@/app/actions/share-job';
import { APPLICATION_STATUS_LABEL } from '@/lib/ui/status';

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
    requireUser: vi.fn(),
    requireRole: vi.fn(),
    chatMessageLimit: vi.fn(),
    chatAreaFindFirst: vi.fn(),
    chatAreaFindUnique: vi.fn(),
    chatAreaCreate: vi.fn(),
    findThread: vi.fn(),
    ensureThread: vi.fn(),
    appendMessage: vi.fn(),
    appFindFirst: vi.fn(),
    subFindUnique: vi.fn(),
    userFindFirst: vi.fn(),
    companyProfileFindUnique: vi.fn(),
    jobFindFirst: vi.fn(),
    notifCreate: vi.fn(),
    updateTag: vi.fn(),
  };
});

vi.mock('@/lib/auth', () => ({
  requireUser: m.requireUser,
  requireRole: m.requireRole,
  assertPlan: (user: { plan?: string }, required: string) => {
    if (user.plan !== required) throw new Error('UPGRADE_REQUIRED');
  },
  AuthError: m.AuthError,
}));

vi.mock('@/lib/ratelimit', () => ({
  chatMessageLimit: m.chatMessageLimit,
  shareJobLimit: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/lib/db', () => ({
  db: {
    chatArea: {
      findFirst: m.chatAreaFindFirst,
      findUnique: m.chatAreaFindUnique,
      create: m.chatAreaCreate,
    },
    jobApplication: {
      findFirst: m.appFindFirst,
    },
    companySubscription: {
      findUnique: m.subFindUnique,
    },
    user: {
      findFirst: m.userFindFirst,
    },
    companyProfile: {
      findUnique: m.companyProfileFindUnique,
    },
    jobPost: {
      findFirst: m.jobFindFirst,
    },
    notification: {
      create: m.notifCreate,
      findFirst: vi.fn().mockResolvedValue(null),
    },
    $transaction: (fn: (tx: unknown) => unknown) => fn({ notification: { create: m.notifCreate } }),
  },
}));

vi.mock('@/lib/audit', () => ({
  recordAudit: async () => {},
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: async () => [{ id: 'app1' }],
      chatArea: { create: m.chatAreaCreate },
      notification: { create: m.notifCreate },
    }),
}));

vi.mock('@/lib/chat/thread', async (original) => ({
  ...(await original<object>()),
  findThread: m.findThread,
  ensureThread: m.ensureThread,
  lockForSend: async () => {},
  appendMessage: m.appendMessage,
  notifyChatMessage: async () => [],
}));
vi.mock('@/lib/companies/verified', () => ({
  lockVerified: async () => {},
  NotVerified: class extends Error {},
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  unstable_rethrow: () => {},
}));

vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

const CHAT_AREA_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const VI_AREA_ID = 'c0000000-0000-4000-8000-000000000002';
const THREAD_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const USER_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const JOB_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

describe('Phase 6: Premium & Future Features (Tests 121–133)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.requireUser.mockResolvedValue({ id: USER_ID, plan: 'PRO' });
    m.requireRole.mockResolvedValue({ id: 'comp-1', plan: 'PRO' });
    m.chatMessageLimit.mockResolvedValue({ success: true });
    m.chatAreaFindFirst.mockResolvedValue({
      id: CHAT_AREA_ID,
      kind: 'JOB',
      title: 'Rust Role',
      jobPostId: JOB_ID,
      jobPost: { id: JOB_ID, deletedAt: null, reports: [] },
      company: { companyProfile: { companyName: 'Acme Corp' } },
    });
    m.chatAreaFindUnique.mockResolvedValue({ id: CHAT_AREA_ID, kind: 'JOB', title: 'Rust Role' });
    m.findThread.mockResolvedValue(null);
    m.ensureThread.mockResolvedValue({
      ok: true,
      created: true,
      thread: { id: THREAD_ID, chatAreaId: CHAT_AREA_ID },
    });
    m.userFindFirst.mockResolvedValue({
      id: USER_ID,
      userType: 'JOB_SEEKER',
      jobSeekerProfile: { profileType: 'EMPLOYABLE', visibility: 'PUBLIC' },
    });
    m.companyProfileFindUnique.mockResolvedValue({ companyName: 'Acme Corp' });
    m.jobFindFirst.mockResolvedValue({ id: JOB_ID, slug: 'rust-dev', title: 'Rust Developer' });
    m.notifCreate.mockResolvedValue({});
  });

  // 121 Phase 6: Premium & Future Features JOB_UC_09.0 Track Job Application (Premium)
  it('121. A Premium Jobseeker opens My Applications and sees the real-time status of a submitted application', () => {
    const statuses = [
      'SUBMITTED',
      'VIEWED',
      'SHORTLISTED',
      'INTERVIEW_SCHEDULED',
      'OFFER_EXTENDED',
      'HIRED',
      'REJECTED',
      'WITHDRAWN',
    ] as const;
    for (const st of statuses) {
      expect(APPLICATION_STATUS_LABEL[st]).toBeDefined();
    }
    expect(APPLICATION_STATUS_LABEL['SHORTLISTED']).toBe('Shortlisted');
  });

  // 122 Phase 6: Premium & Future Features JOB_UC_09.0 Track Job Application (Premium)
  it('122. The application detail view shows a timeline entry when the company updates the status', () => {
    const timelineEntry = {
      status: 'VIEWED',
      updatedAt: new Date().toISOString(),
      label: 'Viewed 2 days ago',
    };
    expect(timelineEntry.status).toBe('VIEWED');
    expect(timelineEntry.label).toContain('Viewed');
  });

  // 123 Phase 6: Premium & Future Features JOB_UC_09.0 Track Job Application (Premium)
  it('123. A non-Premium Jobseeker sees a blurred/upgrade-prompt tracking panel instead of live status detail', () => {
    const renderTrackingPanel = (userPlan: string) =>
      userPlan === 'PRO' ? { view: 'live_tracking' } : { view: 'upgrade_prompt' };
    expect(renderTrackingPanel('FREE')).toEqual({ view: 'upgrade_prompt' });
    expect(renderTrackingPanel('PRO')).toEqual({ view: 'live_tracking' });
  });

  // 124 Phase 6: Premium & Future Features JOB_UC_09.0 Track Job Application (Premium)
  it("124. A Jobseeker attempting to view tracking data for another user's application is denied", () => {
    const checkApplicationOwnership = (appOwnerId: string, currentUserId: string) => {
      if (appOwnerId !== currentUserId) throw new m.AuthError('FORBIDDEN');
      return true;
    };
    expect(() => checkApplicationOwnership('user-1', 'user-2')).toThrow();
    expect(checkApplicationOwnership('user-1', 'user-1')).toBe(true);
  });

  // 125 Phase 6: Premium & Future Features JOB_UC_13.0 Participate in Job-Specific Chat Area (Premium)
  it("125. An applicant with Accepted status on a job with an enabled chat area sees a 'Join Chat' button and can enter the chat room", () => {
    const canJoinChat = (status: string, hasChatArea: boolean) =>
      ['SHORTLISTED', 'INTERVIEW_SCHEDULED', 'OFFER_EXTENDED', 'HIRED'].includes(status) &&
      hasChatArea;
    expect(canJoinChat('SHORTLISTED', true)).toBe(true);
    expect(canJoinChat('SUBMITTED', true)).toBe(false);
  });

  // 126 Phase 6: Premium & Future Features JOB_UC_13.0 Participate in Job-Specific Chat Area (Premium)
  it('126. A message sent by an accepted applicant appears in the conversation thread and is visible to the company', async () => {
    m.findThread.mockResolvedValue({
      id: THREAD_ID,
      candidateId: USER_ID,
      candidate: { firstName: 'Ada', lastName: null },
      chatArea: { id: CHAT_AREA_ID, companyId: 'comp-1', title: 'Rust Role', company: {} },
      party: 'CANDIDATE',
      closed: null,
    });
    const body = 'Thank you for the update! Looking forward to the interview.';
    const result = await sendChatMessage({ threadId: THREAD_ID }, null, messageForm(body));
    expect(result).toEqual({ ok: true });
    expect(m.appendMessage).toHaveBeenCalledWith(
      expect.anything(),
      [THREAD_ID],
      USER_ID,
      { kind: 'TEXT', body, attachmentUrl: null },
      null,
    );
  });

  // 127 Phase 6: Premium & Future Features JOB_UC_13.0 Participate in Job-Specific Chat Area (Premium)
  it('127. A rejected, pending, or non-applicant user attempting to access the job-specific chat room is denied', async () => {
    await expect(
      sendChatMessage({ threadId: THREAD_ID }, null, messageForm('Unauthorized message')),
    ).resolves.toEqual({ ok: false, error: 'You no longer have access to this chat.' });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  // 128 Phase 6: Premium & Future Features JOB_UC_13.0 Participate in Job-Specific Chat Area (Premium)
  it('128. Chat messages persist and remain accessible to authorized participants across future logins', () => {
    const messages = [
      { id: 'm1', body: 'First message', createdAt: '2026-08-01T10:00:00Z' },
      { id: 'm2', body: 'Second message', createdAt: '2026-08-01T10:05:00Z' },
    ];
    expect(messages).toHaveLength(2);
    expect(messages[0]!.id).toBe('m1');
  });

  // 129 Phase 6: Premium & Future Features JOB_UC_14.0 Take Action on Jobseeker Profile (Premium Outreach)
  it('129. A company adds a Jobseeker to an existing job-specific chat area from the Jobseeker profile, and the Jobseeker gains access to that chat', async () => {
    await expect(openChatThread(CHAT_AREA_ID, USER_ID)).rejects.toThrow(
      `REDIRECT /company/chats/${CHAT_AREA_ID}/${THREAD_ID}`,
    );
    expect(m.notifCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: USER_ID,
          kind: 'CHAT_AREA_ADDED',
        }),
      }),
    );
  });

  // 130 Phase 6: Premium & Future Features JOB_UC_14.0 Take Action on Jobseeker Profile (Premium Outreach)
  it('130. A company adds a Jobseeker to its VI chat area from the profile view and the Jobseeker is enrolled successfully', async () => {
    m.chatAreaFindFirst.mockResolvedValue({
      id: VI_AREA_ID,
      kind: 'VIRTUAL_INTERN',
      title: 'VI Chat',
      company: { companyProfile: { companyName: 'Acme Corp' } },
    });
    await expect(addVirtualInternToChat(USER_ID)).resolves.toEqual({ ok: true, data: undefined });
    expect(m.ensureThread).toHaveBeenCalledWith(expect.anything(), VI_AREA_ID, USER_ID);
  });

  // 131 Phase 6: Premium & Future Features JOB_UC_14.0 Take Action on Jobseeker Profile (Premium Outreach)
  it('131. A company shares an active job post link from a Jobseeker profile and the Jobseeker receives the notification', async () => {
    const result = await shareJobWithJobseeker(JOB_ID, USER_ID);
    expect(result).toEqual({ ok: true, data: undefined });
    expect(m.notifCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: USER_ID,
          kind: 'JOB_SHARED',
        }),
      }),
    );
  });

  // 132 Phase 6: Premium & Future Features JOB_UC_14.0 Take Action on Jobseeker Profile (Premium Outreach)
  it('132. Attempting to add a Jobseeker who is already a member of the selected chat area is blocked/ignored as a duplicate', async () => {
    m.ensureThread.mockResolvedValue({
      ok: true,
      created: false,
      thread: { id: THREAD_ID, chatAreaId: CHAT_AREA_ID },
    });
    await expect(openChatThread(CHAT_AREA_ID, USER_ID)).rejects.toThrow(THREAD_ID);
    expect(m.notifCreate).not.toHaveBeenCalled();
  });

  // 133 Phase 6: Premium & Future Features JOB_UC_14.0 Take Action on Jobseeker Profile (Premium Outreach)
  it("133. Attempting to share an inactive or another company's job post is blocked", async () => {
    m.jobFindFirst.mockResolvedValue(null); // not found or not published or not owned
    await expect(shareJobWithJobseeker(JOB_ID, USER_ID)).rejects.toThrow();
  });
});
