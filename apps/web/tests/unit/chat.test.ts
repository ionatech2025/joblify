import { vi, describe, it, expect, beforeEach } from 'vitest';
import type * as AuthModule from '@/lib/auth';
import type * as ThreadModule from '@/lib/chat/thread';
import { messageForm } from './helpers/message-form';

// The chat actions as shells: who may call them, what they refuse, and what
// they hand to lib/chat/thread.ts, whose own queries the *.db.test suites check.

const m = vi.hoisted(() => {
  class AuthError extends Error {}
  class NotVerified extends Error {}
  return {
    AuthError,
    NotVerified,
    requireRole: vi.fn(),
    requireUser: vi.fn(),
    chatMessageLimit: vi.fn(),
    lockVerified: vi.fn(),
    jobFindFirst: vi.fn(),
    areaFindUnique: vi.fn(),
    areaFindFirst: vi.fn(),
    areaCreate: vi.fn(),
    companyFindUnique: vi.fn(),
    threadUpdateMany: vi.fn(),
    notifCreate: vi.fn(),
    recordAudit: vi.fn(),
    withAudit: vi.fn(),
    findThread: vi.fn(),
    lockForSend: vi.fn(),
    companyArea: vi.fn(),
    areaThreads: vi.fn(),
    ensureThread: vi.fn(),
    appendMessage: vi.fn(),
    notifyChatMessage: vi.fn(),
    updateTag: vi.fn(),
    warn: vi.fn(),
  };
});

const tx = {
  chatArea: { create: m.areaCreate },
  chatThread: { updateMany: m.threadUpdateMany },
  notification: { create: m.notifCreate },
};

vi.mock('@/lib/auth', async (original) => ({
  ...(await original<typeof AuthModule>()),
  requireRole: m.requireRole,
  requireUser: m.requireUser,
  AuthError: m.AuthError,
}));
vi.mock('@/lib/ratelimit', () => ({ chatMessageLimit: m.chatMessageLimit }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: m.warn } }));
vi.mock('@/lib/companies/verified', () => ({
  lockVerified: m.lockVerified,
  NotVerified: m.NotVerified,
}));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: { findFirst: m.jobFindFirst },
    chatArea: { findUnique: m.areaFindUnique, findFirst: m.areaFindFirst },
    companyProfile: { findUnique: m.companyFindUnique },
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  },
}));
vi.mock('@/lib/audit', () => ({ withAudit: m.withAudit, recordAudit: m.recordAudit }));
vi.mock('@/lib/chat/thread', async (original) => ({
  ...(await original<typeof ThreadModule>()),
  findThread: m.findThread,
  lockForSend: m.lockForSend,
  companyArea: m.companyArea,
  areaThreads: m.areaThreads,
  ensureThread: m.ensureThread,
  appendMessage: m.appendMessage,
  notifyChatMessage: m.notifyChatMessage,
}));
vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  unstable_rethrow: () => {},
}));

import {
  addVirtualInternToChat,
  leaveChat,
  openChatThread,
  openJobChatArea,
  openVirtualInternChatArea,
  reopenChat,
  sendChatMessage,
} from '@/app/actions/chat';
import { CLOSED_COPY } from '@/lib/chat/thread';

const AREA = {
  id: 'area1',
  kind: 'JOB',
  title: 'Engineer',
  companyId: 'company1',
  company: {
    deletedAt: null,
    companyProfile: { companyName: 'Acme', verificationStatus: 'VERIFIED' },
  },
  jobPost: { id: 'job1', deletedAt: null, reports: [] },
};
const thread = (party: 'COMPANY' | 'CANDIDATE', closed: string | null = null) => ({
  id: 'thread1',
  candidateId: 'seeker1',
  candidate: { id: 'seeker1', firstName: 'Ada', lastName: null },
  chatArea: AREA,
  party,
  closed,
});
const started = (created: boolean) => ({
  ok: true,
  created,
  thread: { id: 'thread1', chatAreaId: 'area1' },
});
const send = (body: string, kind?: string, link?: string) =>
  sendChatMessage({ threadId: 'thread1' }, null, messageForm(body, kind, link));

beforeEach(() => {
  vi.resetAllMocks();
  m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
  m.requireUser.mockResolvedValue({ id: 'company1' });
  m.chatMessageLimit.mockResolvedValue({ success: true });
  m.jobFindFirst.mockResolvedValue({ id: 'job1', title: 'Engineer' });
  m.areaFindUnique.mockResolvedValue(null);
  m.areaFindFirst.mockResolvedValue(null);
  m.companyFindUnique.mockResolvedValue({ companyName: 'Acme' });
  m.notifyChatMessage.mockImplementation(async (rows: { userId: string }[]) =>
    rows.map((r) => r.userId),
  );
  m.withAudit.mockImplementation((_ctx: unknown, _meta: unknown, fn: (t: typeof tx) => unknown) =>
    fn(tx),
  );
});

describe('openJobChatArea', () => {
  it('propagates the auth error for non-companies', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(openJobChatArea('job1')).rejects.toThrow('FORBIDDEN');
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it("rejects opening a chat area on another company's job", async () => {
    m.jobFindFirst.mockResolvedValue(null);
    await expect(openJobChatArea('job1')).rejects.toThrow('FORBIDDEN');
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it('reuses an existing area and redirects into it without creating', async () => {
    m.areaFindUnique.mockResolvedValue({ id: 'area1' });
    await expect(openJobChatArea('job1')).rejects.toThrow('/company/chats/area1');
    expect(m.areaCreate).not.toHaveBeenCalled();
  });

  it('creates the job area on first use and redirects in', async () => {
    m.areaCreate.mockResolvedValue({ id: 'area2' });
    await expect(openJobChatArea('job1')).rejects.toThrow('/company/chats/area2');
    expect(m.areaCreate.mock.calls[0]![0].data).toEqual({
      kind: 'JOB',
      companyId: 'company1',
      jobPostId: 'job1',
      title: 'Engineer',
    });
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
    expect(m.areaCreate.mock.calls[0]![0].data).toEqual({
      kind: 'VIRTUAL_INTERN',
      companyId: 'company1',
      title: expect.stringContaining('Acme'),
    });
  });
});

describe('openChatThread', () => {
  beforeEach(() => {
    m.companyArea.mockResolvedValue(AREA);
    m.ensureThread.mockResolvedValue(started(true));
  });

  it('opens the conversation, tells the candidate, and records who was added', async () => {
    await expect(openChatThread('area1', 'seeker1')).rejects.toThrow(
      'REDIRECT /company/chats/area1/thread1',
    );
    expect(m.notifCreate.mock.calls[0]![0].data).toMatchObject({
      userId: 'seeker1',
      kind: 'CHAT_AREA_ADDED',
      payload: { chatThreadId: 'thread1', areaId: 'area1' },
    });
    expect(m.recordAudit.mock.calls[0]![2]).toMatchObject({
      action: 'CHAT_PARTICIPANT_ADDED',
      entity: 'chat_thread',
      entityId: 'thread1',
    });
    expect(m.updateTag).toHaveBeenCalledTimes(1);
  });

  it('goes to an existing conversation without telling or recording anyone again', async () => {
    m.ensureThread.mockResolvedValue(started(false));
    await expect(openChatThread('area1', 'seeker1')).rejects.toThrow(
      '/company/chats/area1/thread1',
    );
    expect(m.notifCreate).not.toHaveBeenCalled();
    expect(m.recordAudit).not.toHaveBeenCalled();
  });

  it('is a premium action, for the area’s own company', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    await expect(openChatThread('area1', 'seeker1')).rejects.toThrow('UPGRADE_REQUIRED');
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(openChatThread('area1', 'seeker1')).rejects.toThrow('FORBIDDEN');
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
    m.companyArea.mockResolvedValue(null);
    await expect(openChatThread('area1', 'seeker1')).rejects.toThrow('FORBIDDEN');
    expect(m.ensureThread).not.toHaveBeenCalled();
  });

  it('refuses a company whose verification was revoked meanwhile', async () => {
    m.lockVerified.mockRejectedValue(new m.NotVerified());
    expect(await openChatThread('area1', 'seeker1')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/verified/),
    });
    expect(m.ensureThread).not.toHaveBeenCalled();
  });

  it.each([
    ['JOB_REMOVED', { deletedAt: new Date(), reports: [] }],
    ['JOB_MODERATED', { deletedAt: new Date(), reports: [{ id: 'r1' }] }],
  ] as const)(
    'refuses on a closed job (%s) before looking at the candidate',
    async (reason, job) => {
      m.companyArea.mockResolvedValue({ ...AREA, jobPost: { id: 'job1', ...job } });
      expect(await openChatThread('area1', 'seeker1')).toEqual({
        ok: false,
        error: CLOSED_COPY[reason].COMPANY,
      });
      expect(m.ensureThread).not.toHaveBeenCalled();
    },
  );

  it('returns the reason when the candidate cannot be messaged', async () => {
    m.ensureThread.mockResolvedValue({ ok: false, error: 'Not shortlisted.' });
    expect(await openChatThread('area1', 'seeker1')).toEqual({
      ok: false,
      error: 'Not shortlisted.',
    });
    expect(m.notifCreate).not.toHaveBeenCalled();
  });
});

describe('addVirtualInternToChat', () => {
  it('enforces Pro before creating an area and forwards the refusal', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    await expect(addVirtualInternToChat('seeker1')).rejects.toThrow('UPGRADE_REQUIRED');
    expect(m.areaCreate).not.toHaveBeenCalled();

    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
    m.areaFindFirst.mockResolvedValue({ id: 'area1' });
    m.companyArea.mockResolvedValue({ ...AREA, kind: 'VIRTUAL_INTERN' });
    m.ensureThread.mockResolvedValue({ ok: false, error: 'Job seeker not found.' });
    expect(await addVirtualInternToChat('seeker1')).toEqual({
      ok: false,
      error: 'Job seeker not found.',
    });
    m.ensureThread.mockResolvedValue(started(true));
    expect(await addVirtualInternToChat('seeker1')).toMatchObject({ ok: true });
  });
});

describe('sendChatMessage', () => {
  it('tells someone with no such thread that they have no access, and writes nothing', async () => {
    m.findThread.mockResolvedValue(null);
    expect(await send('hello')).toEqual({
      ok: false,
      error: 'You no longer have access to this chat.',
    });
    m.companyArea.mockResolvedValue(null);
    expect(await sendChatMessage({ everyoneIn: 'area1' }, null, messageForm('hi'))).toEqual({
      ok: false,
      error: 'You no longer have access to this chat.',
    });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  it.each(['COMPANY', 'CANDIDATE'] as const)(
    'tells the %s why a closed thread takes no message, and writes nothing',
    async (party) => {
      m.findThread.mockResolvedValue(thread(party, 'JOB_MODERATED'));
      expect(await send('hello')).toEqual({
        ok: false,
        error: CLOSED_COPY.JOB_MODERATED[party],
      });
      expect(m.appendMessage).not.toHaveBeenCalled();
    },
  );

  it('returns instead of throwing when the send-rate limit trips', async () => {
    m.chatMessageLimit.mockResolvedValue({ success: false });
    expect(await send('spam')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/quickly/),
    });
    expect(m.findThread).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty body', '   ', undefined, undefined, /empty/i],
    ['a body over the limit', 'x'.repeat(4001), undefined, undefined, /./],
    ['a script link', 'see', 'MATERIAL', 'javascript:alert(1)', /./],
    ['a plain-http link', 'see', 'MATERIAL', 'http://x.test/a', /https/],
    ['a link that hides its host', 'see', 'MATERIAL', 'https://a:b@x.test/a', /https/],
    ['an unknown kind', 'see', 'SYSTEM', undefined, /./],
  ])('refuses %s', async (_what, body, kind, link, error) => {
    m.findThread.mockResolvedValue(thread('COMPANY'));
    expect(await send(body, kind, link)).toEqual({
      ok: false,
      error: expect.stringMatching(error),
    });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  it('writes a company message to its one thread and tells the candidate', async () => {
    m.findThread.mockResolvedValue(thread('COMPANY'));
    expect(await send('Welcome', 'INTERVIEW_DETAILS')).toEqual({ ok: true });
    expect(m.appendMessage).toHaveBeenCalledWith(
      tx,
      ['thread1'],
      'company1',
      { kind: 'INTERVIEW_DETAILS', body: 'Welcome', attachmentUrl: null },
      null,
    );
    expect(m.notifyChatMessage).toHaveBeenCalledWith(
      [{ userId: 'seeker1', threadId: 'thread1' }],
      'area1',
      expect.stringContaining('Acme'),
    );
  });

  it('writes a candidate’s message and tells the company, without storing who', async () => {
    m.requireUser.mockResolvedValue({ id: 'seeker1' });
    m.findThread.mockResolvedValue(thread('CANDIDATE'));
    expect(await send('My portfolio', 'MATERIAL', 'https://x.test/me')).toEqual({ ok: true });
    expect(m.notifyChatMessage).toHaveBeenCalledWith(
      [{ userId: 'company1', threadId: 'thread1' }],
      'area1',
      'A candidate replied in “Engineer”.',
    );
  });

  it('never lets a candidate send interview details', async () => {
    m.requireUser.mockResolvedValue({ id: 'seeker1' });
    m.findThread.mockResolvedValue(thread('CANDIDATE'));
    expect(await send('Pay here first', 'INTERVIEW_DETAILS')).toMatchObject({ ok: false });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  it('sends to everyone as one broadcast, to the open threads only', async () => {
    m.companyArea.mockResolvedValue({ ...AREA, moderated: false });
    m.areaThreads.mockResolvedValue([
      { id: 't1', candidateId: 's1', closed: null },
      { id: 't2', candidateId: 's2', closed: 'CANDIDATE_LEFT' },
      { id: 't3', candidateId: 's3', closed: null },
    ]);
    expect(await sendChatMessage({ everyoneIn: 'area1' }, null, messageForm('All'))).toEqual({
      ok: true,
    });
    expect(m.appendMessage).toHaveBeenCalledTimes(1);
    const [, ids, , , broadcastId] = m.appendMessage.mock.calls[0]!;
    expect(ids).toEqual(['t1', 't3']);
    expect(broadcastId).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.notifyChatMessage.mock.calls[0]![0]).toEqual([
      { userId: 's1', threadId: 't1' },
      { userId: 's3', threadId: 't3' },
    ]);
  });

  it('refuses a message whose thread closed, or was lost, before the locks were held', async () => {
    m.findThread
      .mockResolvedValueOnce(thread('COMPANY'))
      .mockResolvedValueOnce(thread('COMPANY', 'CANDIDATE_LEFT'));
    expect(await send('hello')).toEqual({ ok: false, error: CLOSED_COPY.CANDIDATE_LEFT.COMPANY });
    m.findThread.mockResolvedValueOnce(thread('COMPANY')).mockResolvedValueOnce(null);
    expect(await send('hello')).toMatchObject({ ok: false });
    m.findThread.mockResolvedValue(thread('CANDIDATE'));
    m.lockForSend.mockRejectedValueOnce(new m.NotVerified());
    expect(await send('hello')).toEqual({
      ok: false,
      error: CLOSED_COPY.EMPLOYER_UNVERIFIED.CANDIDATE,
    });
    expect(m.appendMessage).not.toHaveBeenCalled();
    expect(m.notifyChatMessage).not.toHaveBeenCalled();
  });

  it('sends to everyone only where it is still open once the locks are held', async () => {
    const t = (id: string, closed: string | null = null) => ({
      id,
      candidateId: `s-${id}`,
      closed,
    });
    m.companyArea.mockResolvedValue({ ...AREA, moderated: false });
    m.areaThreads
      .mockResolvedValueOnce([t('t1'), t('t2')])
      .mockResolvedValueOnce([t('t1'), t('t2', 'CANDIDATE_LEFT'), t('opened-since')]);
    const all = () => sendChatMessage({ everyoneIn: 'area1' }, null, messageForm('All'));
    expect(await all()).toEqual({ ok: true });
    expect(m.lockForSend.mock.calls[0]!.slice(1)).toEqual([expect.anything(), ['t1', 't2']]);
    expect(m.appendMessage.mock.calls[0]![1]).toEqual(['t1']);
    expect(m.notifyChatMessage.mock.calls[0]![0]).toEqual([{ userId: 's-t1', threadId: 't1' }]);

    m.appendMessage.mockClear();
    m.areaThreads.mockResolvedValueOnce([t('t1')]).mockResolvedValueOnce([t('t1', 'JOB_REMOVED')]);
    expect(await all()).toMatchObject({ ok: false });
    m.areaThreads.mockResolvedValue([t('t1')]);
    m.lockForSend.mockRejectedValueOnce(new m.NotVerified());
    expect(await all()).toEqual({ ok: false, error: CLOSED_COPY.EMPLOYER_UNVERIFIED.COMPANY });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  it('says so when no conversation is open for a message to everyone', async () => {
    m.companyArea.mockResolvedValue({ ...AREA, moderated: false });
    m.areaThreads.mockResolvedValue([{ id: 't2', candidateId: 's2', closed: 'NOT_IN_PROCESS' }]);
    expect(await sendChatMessage({ everyoneIn: 'area1' }, null, messageForm('All'))).toMatchObject({
      ok: false,
    });
    expect(m.appendMessage).not.toHaveBeenCalled();
  });

  it('keeps a delivered message when the notification fails', async () => {
    m.findThread.mockResolvedValue(thread('COMPANY'));
    m.notifyChatMessage.mockRejectedValue(new Error('db down'));
    expect(await send('Welcome')).toEqual({ ok: true });
    m.companyArea.mockResolvedValue({ ...AREA, moderated: false });
    m.areaThreads.mockResolvedValue([{ id: 't1', candidateId: 's1', closed: null }]);
    expect(await sendChatMessage({ everyoneIn: 'area1' }, null, messageForm('All'))).toEqual({
      ok: true,
    });
    expect(m.warn).toHaveBeenCalledTimes(2);
  });
});

describe('leaving and reopening', () => {
  const ID = '6f1c1a52-2b9e-4d53-9a7e-3c1f0e8b2d11';

  beforeEach(() => {
    m.requireRole.mockResolvedValue({ id: 'seeker1' });
    m.threadUpdateMany.mockResolvedValue({ count: 1 });
  });

  it("marks only the caller's own thread, and leaves the page where it is", async () => {
    await expect(leaveChat(ID)).resolves.toBeUndefined();
    expect(m.requireRole).toHaveBeenCalledWith('JOB_SEEKER');
    expect(m.threadUpdateMany).toHaveBeenCalledWith({
      where: { id: ID, candidateId: 'seeker1', candidateLeftAt: null },
      data: { candidateLeftAt: expect.any(Date) },
    });
    expect(m.withAudit.mock.calls[0]![1]).toMatchObject({
      action: 'CHAT_PARTICIPANT_REMOVED',
      entity: 'chat_thread',
      entityId: ID,
    });
  });

  it('reopens only a thread the caller left', async () => {
    await expect(reopenChat(ID)).resolves.toBeUndefined();
    expect(m.threadUpdateMany).toHaveBeenCalledWith({
      where: { id: ID, candidateId: 'seeker1', candidateLeftAt: { not: null } },
      data: { candidateLeftAt: null },
    });
  });

  it('changes nothing the second time', async () => {
    m.threadUpdateMany.mockResolvedValue({ count: 0 });
    await expect(leaveChat(ID)).resolves.toBeUndefined();
    await expect(reopenChat(ID)).resolves.toBeUndefined();
    expect(m.recordAudit).not.toHaveBeenCalled();
  });

  it('is not available to a company', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(leaveChat(ID)).rejects.toThrow('FORBIDDEN');
    await expect(reopenChat(ID)).rejects.toThrow('FORBIDDEN');
    expect(m.threadUpdateMany).not.toHaveBeenCalled();
  });
});
