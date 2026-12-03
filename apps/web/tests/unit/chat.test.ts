import { vi, describe, it, expect, beforeEach } from 'vitest';
import type * as AuthModule from '@/lib/auth';

// Chat areas (JOB_UC_11-14 / flowchart chat flows): companies open a
// job-specific or virtual-intern chat area, add seekers, and everyone in an
// area can post messages. openJobChatArea / openVirtualInternChatArea redirect
// into the area on success.

const m = vi.hoisted(() => {
  class AuthError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.name = 'AuthError';
      this.code = code;
    }
  }
  class RedirectError extends Error {
    constructor(public url: string) {
      super(url);
      this.name = 'RedirectError';
    }
  }
  return {
    AuthError,
    RedirectError,
    requireRole: vi.fn(),
    requireUser: vi.fn(),
    chatMessageLimit: vi.fn(),
    jobFindFirst: vi.fn(),
    areaFindUnique: vi.fn(),
    areaFindFirst: vi.fn(),
    companyFindUnique: vi.fn(),
    userFindFirst: vi.fn(),
    partFindUnique: vi.fn(),
    appFindFirst: vi.fn(),
    subFindUnique: vi.fn(),
    queryRaw: vi.fn(),
    msgCreate: vi.fn(),
    areaUpdate: vi.fn(),
    transaction: vi.fn(),
    areaCreate: vi.fn(),
    partCreate: vi.fn(),
    partDeleteMany: vi.fn(),
    threadUpsert: vi.fn(),
    /** The last audited transaction; it rolls back if this rejects. */
    audited: { run: undefined as unknown },
    notifCreate: vi.fn(),
    updateTag: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new RedirectError(url);
    }),
  };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthModule>();
  return {
    ...actual,
    requireRole: m.requireRole,
    requireUser: m.requireUser,
    AuthError: m.AuthError,
  };
});
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: m.chatMessageLimit }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: { findFirst: m.jobFindFirst },
    chatArea: { findUnique: m.areaFindUnique, findFirst: m.areaFindFirst, update: m.areaUpdate },
    companyProfile: { findUnique: m.companyFindUnique },
    user: { findFirst: m.userFindFirst },
    jobApplication: { findFirst: m.appFindFirst },
    companySubscription: { findUnique: m.subFindUnique },
    chatParticipant: { findUnique: m.partFindUnique },
    chatMessage: { create: m.msgCreate },
    $queryRaw: m.queryRaw,
    $transaction: m.transaction,
  },
}));
vi.mock('@/lib/audit', () => ({
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    (m.audited.run = fn({
      $queryRaw: m.queryRaw,
      chatArea: { create: m.areaCreate },
      chatParticipant: { create: m.partCreate, deleteMany: m.partDeleteMany },
      chatThread: { upsert: m.threadUpsert },
      notification: { create: m.notifCreate },
    })),
}));
vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('next/navigation', () => ({ redirect: m.redirect }));

import {
  openJobChatArea,
  openVirtualInternChatArea,
  addChatParticipant,
  addVirtualInternToChat,
  sendChatMessage,
  leaveChat,
} from '@/app/actions/chat';

beforeEach(() => {
  vi.clearAllMocks();
  m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
  m.requireUser.mockResolvedValue({ id: 'seeker1' });
  m.chatMessageLimit.mockResolvedValue({ success: true });
  m.jobFindFirst.mockResolvedValue({ id: 'job1', title: 'Engineer' });
  m.areaFindUnique.mockResolvedValue(null);
  m.areaFindFirst.mockResolvedValue(null);
  m.companyFindUnique.mockResolvedValue({ companyName: 'Acme' });
  m.userFindFirst.mockResolvedValue({
    id: 'seeker1',
    jobSeekerProfile: { profileType: 'EMPLOYABLE' },
  });
  m.partFindUnique.mockResolvedValue(null);
  m.subFindUnique.mockResolvedValue(null);
  m.areaCreate.mockResolvedValue({ id: 'area1' });
  m.partCreate.mockResolvedValue({});
  m.notifCreate.mockResolvedValue({});
  m.msgCreate.mockReturnValue({ __op: 'msg' });
  m.areaUpdate.mockReturnValue({ __op: 'bump' });
  m.transaction.mockResolvedValue([]);
});

describe('openJobChatArea', () => {
  it('propagates the auth error for non-companies', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(openJobChatArea('job1')).rejects.toThrow();
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it("rejects opening a chat area on another company's job", async () => {
    m.jobFindFirst.mockResolvedValue(null);
    await expect(openJobChatArea('job1')).rejects.toThrow();
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it('reuses an existing area and redirects into it without creating', async () => {
    m.areaFindUnique.mockResolvedValue({ id: 'area1' });
    await expect(openJobChatArea('job1')).rejects.toThrow('/company/chats/area1');
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it('creates the job area (company joined) on first use and redirects in', async () => {
    m.areaCreate.mockResolvedValue({ id: 'area2' });
    await expect(openJobChatArea('job1')).rejects.toThrow('/company/chats/area2');
    const data = m.areaCreate.mock.calls[0]![0].data;
    expect(data.kind).toBe('JOB');
    expect(data.companyId).toBe('company1');
    expect(data.jobPostId).toBe('job1');
    expect(data.title).toBe('Engineer');
    expect(data.participants.create).toEqual({ userId: 'company1' });
  });
});

describe('openVirtualInternChatArea', () => {
  it('reuses the company’s existing VI area', async () => {
    m.areaFindFirst.mockResolvedValue({ id: 'vi1' });
    await expect(openVirtualInternChatArea()).rejects.toThrow('/company/chats/vi1');
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it('creates a single VI area titled from the company name', async () => {
    m.areaCreate.mockResolvedValue({ id: 'vi2' });
    await expect(openVirtualInternChatArea()).rejects.toThrow('/company/chats/vi2');
    const data = m.areaCreate.mock.calls[0]![0].data;
    expect(data.kind).toBe('VIRTUAL_INTERN');
    expect(data.title).toContain('Acme');
    expect(data.participants.create).toEqual({ userId: 'company1' });
  });
});

describe('addChatParticipant', () => {
  beforeEach(() => {
    m.areaFindFirst.mockResolvedValue({
      id: 'area1',
      kind: 'JOB',
      title: 'Engineer',
      jobPostId: 'job1',
    });
    m.appFindFirst.mockResolvedValue({ id: 'app1' });
    m.queryRaw.mockResolvedValue([{ id: 'app1' }]);
  });

  it("refuses an applicant who isn't shortlisted (or further) for the area's job", async () => {
    m.appFindFirst.mockResolvedValue(null);
    expect(await addChatParticipant('area1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/shortlisted/),
    });
    expect(m.appFindFirst.mock.calls[0]![0].where).toMatchObject({
      jobPostId: 'job1',
      jobSeekerId: 'seeker1',
      status: { in: ['SHORTLISTED', 'INTERVIEW_SCHEDULED', 'OFFER_EXTENDED', 'HIRED'] },
    });
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('adds no seat when the application leaves the chat stages before the seat is written', async () => {
    m.queryRaw.mockResolvedValue([]);
    expect(await addChatParticipant('area1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/shortlisted/),
    });
    expect(m.queryRaw.mock.calls[0]![0].join('?')).toMatch(/FOR UPDATE/);
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.updateTag).not.toHaveBeenCalled();
  });

  it('propagates the auth error for non-companies', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(addChatParticipant('area1', 'seeker1')).rejects.toThrow();
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('requires a Pro plan (JOB_UC_14.0 outreach action)', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    await expect(addChatParticipant('area1', 'seeker1')).rejects.toThrow('UPGRADE_REQUIRED');
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it("rejects adding to another company's area (tenancy)", async () => {
    m.areaFindFirst.mockResolvedValue(null);
    await expect(addChatParticipant('area1', 'seeker1')).rejects.toThrow();
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('rejects when the target is not a job seeker', async () => {
    m.userFindFirst.mockResolvedValue(null);
    expect(await addChatParticipant('area1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching('Job seeker not found'),
    });
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('only lets virtual interns into a VI area', async () => {
    m.areaFindFirst.mockResolvedValue({ id: 'vi1', kind: 'VIRTUAL_INTERN', title: 'VI' });
    m.userFindFirst.mockResolvedValue({
      id: 'seeker1',
      jobSeekerProfile: { profileType: 'EMPLOYABLE' },
    });
    expect(await addChatParticipant('vi1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching('virtual-intern'),
    });
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  // The directory offered "Add to VI chat" on every public virtual intern, so a
  // company could seat a stranger in its group chat without asking.
  it('refuses a virtual intern who does not subscribe to the company as one', async () => {
    m.areaFindFirst.mockResolvedValue({ id: 'vi1', kind: 'VIRTUAL_INTERN', title: 'VI' });
    m.userFindFirst.mockResolvedValue({
      id: 'seeker1',
      jobSeekerProfile: { profileType: 'VIRTUAL_INTERN' },
    });
    m.subFindUnique.mockResolvedValue(null);
    expect(await addChatParticipant('vi1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/subscribe/),
    });
    expect(m.subFindUnique.mock.calls[0]![0].where).toEqual({
      companyId_jobSeekerId_profileType: {
        companyId: 'company1',
        jobSeekerId: 'seeker1',
        profileType: 'VIRTUAL_INTERN',
      },
    });
    expect(m.partCreate).not.toHaveBeenCalled();
    expect(m.notifCreate).not.toHaveBeenCalled();
  });

  it('seats a virtual intern who subscribes to the company as one', async () => {
    m.areaFindFirst.mockResolvedValue({ id: 'vi1', kind: 'VIRTUAL_INTERN', title: 'VI' });
    m.userFindFirst.mockResolvedValue({
      id: 'seeker1',
      jobSeekerProfile: { profileType: 'VIRTUAL_INTERN' },
    });
    m.subFindUnique.mockResolvedValue({ id: 'sub1' });
    expect(await addChatParticipant('vi1', 'seeker1')).toEqual({ ok: true, data: undefined });
    expect(m.partCreate).toHaveBeenCalledWith({ data: { chatAreaId: 'vi1', userId: 'seeker1' } });
  });

  it('is idempotent when the seeker is already a participant', async () => {
    m.partFindUnique.mockResolvedValue({ chatAreaId: 'area1' });
    await addChatParticipant('area1', 'seeker1');
    expect(m.partCreate).not.toHaveBeenCalled();
  });

  it('adds the seeker, notifies them, and invalidates their cache', async () => {
    await addChatParticipant('area1', 'seeker1');
    expect(m.partCreate).toHaveBeenCalledWith({ data: { chatAreaId: 'area1', userId: 'seeker1' } });
    const notif = m.notifCreate.mock.calls[0]![0].data;
    expect(notif.userId).toBe('seeker1');
    expect(notif.kind).toBe('CHAT_AREA_ADDED');
    expect(notif.payload.chatAreaId).toBe('area1');
    expect(m.updateTag).toHaveBeenCalledWith('user:seeker1:notifications');
  });

  it('addVirtualInternToChat enforces Pro before creating an area and forwards the ActionResult', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    await expect(addVirtualInternToChat('seeker1')).rejects.toThrow('UPGRADE_REQUIRED');
    expect(m.areaCreate).not.toHaveBeenCalled();

    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
    m.areaFindFirst.mockResolvedValue({ id: 'vi1', kind: 'VIRTUAL_INTERN', title: 'VI' });
    m.userFindFirst.mockResolvedValue(null);
    expect(await addVirtualInternToChat('seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching('Job seeker not found'),
    });
  });
});

// The caller's seat, with the area facts sendChatMessage checks.
function seat(jobDeletedAt: Date | null = null, verificationStatus = 'VERIFIED') {
  return {
    chatArea: {
      companyId: 'company1',
      company: { companyProfile: { verificationStatus } },
      jobPost: { deletedAt: jobDeletedAt },
    },
  };
}

describe('sendChatMessage', () => {
  // A seat goes away routinely (rejection, withdrawal, leaving). A thrown error
  // reaches the composer redacted, where it read as "check your connection".
  it('tells a caller whose seat is gone that they lost access, without sending', async () => {
    m.partFindUnique.mockResolvedValue(null);
    const fd = new FormData();
    fd.set('body', 'hello');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: 'You no longer have access to this chat.',
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
  });

  // An admin removes a fraudulent job; its company must not keep messaging the
  // shortlist in the same room.
  it.each([
    ['the company', 'company1'],
    ['a candidate', 'seeker1'],
  ])('refuses %s a send into the chat of a removed job', async (_who, id) => {
    m.requireUser.mockResolvedValue({ id });
    m.partFindUnique.mockResolvedValue(seat(new Date('2026-11-20T00:00:00Z')));
    const fd = new FormData();
    fd.set('body', 'Still hiring, send the fee to this number.');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: expect.stringMatching(/job was removed/i),
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
  });

  // An admin revokes a company caught running a scam. Its job rooms and its
  // virtual-intern room must stop carrying messages at once, or it keeps
  // working the people it already reached.
  it.each([
    ['the company', 'REJECTED', 'company1'],
    ['a candidate', 'REJECTED', 'seeker1'],
    ['the company', 'PENDING', 'company1'],
  ])('refuses %s a send into the chat of a %s company', async (_who, status, id) => {
    m.requireUser.mockResolvedValue({ id });
    m.partFindUnique.mockResolvedValue(seat(null, status));
    const fd = new FormData();
    fd.set('body', 'Send the onboarding fee to this number.');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: expect.stringMatching(/no longer verified/i),
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('returns { ok: false } instead of throwing when the send-rate limit trips', async () => {
    m.chatMessageLimit.mockResolvedValue({ success: false });
    const fd = new FormData();
    fd.set('body', 'spam');
    // Expected failure: the composer shows this inline and keeps the draft —
    // a throw here would swap the whole page for the error boundary.
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: expect.stringMatching(/too quickly/i),
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it('returns { ok: false } for an empty message body', async () => {
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', '   ');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: expect.stringMatching(/empty/i),
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
  });

  it('posts a TEXT message, bumps the area for recency, and returns { ok: true }', async () => {
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', 'Welcome to the team');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({ ok: true });
    const data = m.msgCreate.mock.calls[0]![0].data;
    expect(data).toMatchObject({
      chatAreaId: 'area1',
      senderId: 'seeker1',
      kind: 'TEXT',
      body: 'Welcome to the team',
      attachmentUrl: null,
    });
    expect(m.areaUpdate).toHaveBeenCalledWith({
      where: { id: 'area1' },
      data: { updatedAt: expect.any(Date) },
    });
    expect(m.transaction).toHaveBeenCalledTimes(1);
  });

  it('carries the attachment link on a MATERIAL message from the company', async () => {
    m.requireUser.mockResolvedValue({ id: 'company1' });
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', 'Prep material');
    fd.set('kind', 'MATERIAL');
    fd.set('attachmentUrl', 'https://files.example.com/prep.pdf');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({ ok: true });
    const data = m.msgCreate.mock.calls[0]![0].data;
    expect(data.kind).toBe('MATERIAL');
    expect(data.attachmentUrl).toBe('https://files.example.com/prep.pdf');
  });

  // One room per job holds every shortlisted candidate. A candidate who could
  // send these kinds could pose as the employer to all the others, which is how
  // a fake "interview fee" message reaches a whole shortlist.
  it.each(['INTERVIEW_DETAILS', 'MATERIAL'])('refuses %s from a candidate', async (kind) => {
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', 'HR here. Pay the 50 USD onboarding fee before your interview.');
    fd.set('kind', kind);
    fd.set('attachmentUrl', 'https://acme-careers-onboarding.example/pay');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({
      ok: false,
      error: expect.stringMatching(/only the employer/i),
    });
    expect(m.msgCreate).not.toHaveBeenCalled();
    expect(m.transaction).not.toHaveBeenCalled();
  });

  // The company posts interview details and next steps here; a candidate who
  // is not looking at the room must still hear about them.
  it('tells everyone else in the room when the company posts', async () => {
    m.requireUser.mockResolvedValue({ id: 'company1' });
    m.partFindUnique.mockResolvedValue(seat());
    m.queryRaw.mockResolvedValue([{ userId: 'seeker1' }, { userId: 'seeker2' }]);
    const fd = new FormData();
    fd.set('body', 'Interview on Friday at 10:00.');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({ ok: true });
    expect(m.updateTag).toHaveBeenCalledWith('user:seeker1:notifications');
    expect(m.updateTag).toHaveBeenCalledWith('user:seeker2:notifications');
  });

  it('notifies nobody when a candidate posts', async () => {
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', 'Thank you!');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({ ok: true });
    expect(m.updateTag).not.toHaveBeenCalled();
  });

  it('lets the company send interview details', async () => {
    m.requireUser.mockResolvedValue({ id: 'company1' });
    m.partFindUnique.mockResolvedValue(seat());
    const fd = new FormData();
    fd.set('body', 'Interview on Friday at 10:00, Plot 4 Kampala Road.');
    fd.set('kind', 'INTERVIEW_DETAILS');
    await expect(sendChatMessage('area1', null, fd)).resolves.toEqual({ ok: true });
    expect(m.msgCreate.mock.calls[0]![0].data).toMatchObject({
      senderId: 'company1',
      kind: 'INTERVIEW_DETAILS',
    });
  });
});

describe('leaveChat', () => {
  const AREA_ID = '6f1c1a52-2b9e-4d53-9a7e-3c1f0e8b2d11';

  beforeEach(() => {
    m.requireRole.mockResolvedValue({ id: 'seeker1' });
    m.partDeleteMany.mockResolvedValue({ count: 1 });
  });

  it("removes only the caller's own seat and returns them to their chats list", async () => {
    await expect(leaveChat(AREA_ID)).rejects.toThrow('/jobseeker/chats');
    expect(m.requireRole).toHaveBeenCalledWith('JOB_SEEKER');
    expect(m.partDeleteMany).toHaveBeenCalledWith({
      where: { chatAreaId: AREA_ID, userId: 'seeker1' },
    });
  });

  it('records the departure on their private thread, so it opens closed', async () => {
    await expect(leaveChat(AREA_ID)).rejects.toThrow('/jobseeker/chats');
    const { where, create, update } = m.threadUpsert.mock.calls[0]![0];
    expect(where).toEqual({
      chatAreaId_candidateId: { chatAreaId: AREA_ID, candidateId: 'seeker1' },
    });
    expect(create).toEqual({
      chatAreaId: AREA_ID,
      candidateId: 'seeker1',
      candidateLeftAt: expect.any(Date),
    });
    expect(update).toEqual({ candidateLeftAt: expect.any(Date) });
    // The other order deadlocked with the copy into threads and a rejection.
    expect(m.threadUpsert.mock.invocationCallOrder[0]).toBeLessThan(
      m.partDeleteMany.mock.invocationCallOrder[0]!,
    );
  });

  it('still returns to the chats list when the seat is already gone, and records nothing', async () => {
    m.partDeleteMany.mockResolvedValue({ count: 0 });
    await expect(leaveChat(AREA_ID)).rejects.toThrow('/jobseeker/chats');
    await expect(m.audited.run).rejects.toThrow();
  });

  it('is not available to a company', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(leaveChat(AREA_ID)).rejects.toThrow('FORBIDDEN');
    expect(m.partDeleteMany).not.toHaveBeenCalled();
  });
});
