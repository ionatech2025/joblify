import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as ThreadModule from '@/lib/chat/thread';
import type { ClosedReason } from '@/lib/chat/thread';

// The candidate's private thread, as the server renders it. Who may read it is
// viewThread's to decide; see chat-threads-privacy.db.test.tsx.

const m = vi.hoisted(() => ({ requireRole: vi.fn(), viewThread: vi.fn(), ownThreadIn: vi.fn() }));

vi.mock('@/lib/auth', () => ({ requireRole: m.requireRole }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/chat/thread', async (original) => ({
  ...(await original<typeof ThreadModule>()),
  viewThread: m.viewThread,
  ownThreadIn: m.ownThreadIn,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  unstable_rethrow: () => {},
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/actions/chat', () => ({
  sendChatMessage: vi.fn(),
  leaveChat: vi.fn(),
  reopenChat: vi.fn(),
}));

import JobseekerChatPage from '@/app/(authenticated)/jobseeker/chats/[id]/page';

function view({
  closed = null,
  left = false,
  job = true,
}: {
  closed?: ClosedReason | null;
  left?: boolean;
  job?: boolean;
} = {}) {
  const message = (id: string, over: object) => ({
    id,
    senderId: 'company1',
    senderName: 'Jane Okello',
    employerName: 'Acme Inc.',
    broadcast: false,
    kind: 'TEXT',
    body: `body ${id}`,
    attachmentUrl: null,
    createdAt: '2026-11-20T10:00:00.000Z',
    ...over,
  });
  return {
    moderated: false,
    party: 'CANDIDATE',
    closed,
    truncated: false,
    messages: [
      message('m1', { kind: 'INTERVIEW_DETAILS', broadcast: true }),
      message('m2', { senderId: 'seeker1', senderName: 'Sam', employerName: null }),
    ],
    header: {
      threadId: 'thread1',
      areaId: 'area1',
      areaKind: job ? 'JOB' : 'VIRTUAL_INTERN',
      areaTitle: 'Backend Engineer',
      companyName: 'Acme Inc.',
      companySlug: 'acme-inc',
      job: job ? { id: 'job1', title: 'Backend Engineer', slug: 'backend-engineer' } : null,
      candidate: { id: 'seeker1', name: 'Sam' },
      stage: 'SHORTLISTED',
      left,
    },
  };
}

const page = async (id = 'thread1') => {
  const node = await JobseekerChatPage({ params: Promise.resolve({ id }) });
  const { prelude } = await prerender(
    <QueryClientProvider client={new QueryClient()}>{node as ReactNode}</QueryClientProvider>,
    { onError: () => {} },
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
};

beforeEach(() => {
  vi.clearAllMocks();
  m.requireRole.mockResolvedValue({ id: 'seeker1' });
  m.viewThread.mockResolvedValue(view());
  m.ownThreadIn.mockResolvedValue(null);
});

describe('jobseeker chat page', () => {
  it('says the chat is private, marks the employer, and shows which message went to everyone', async () => {
    const out = await page();
    expect(out).toContain('A private chat with Acme Inc.');
    expect(out).toContain('Other candidates cannot see it.');
    expect(out.split('Employer · Acme Inc.').length - 1).toBe(1);
    expect(out.split('Sent to everyone').length - 1).toBe(1);
  });

  it('lets the candidate write and share material, not send interview details', async () => {
    const out = await page();
    expect(out).toContain('name="body"');
    expect(out).toContain('value="MATERIAL"');
    expect(out).not.toContain('value="INTERVIEW_DETAILS"');
  });

  it.each<[ClosedReason, RegExp, boolean]>([
    [
      'JOB_MODERATED',
      /removed after a safety review\..*Do not send money or personal documents/,
      true,
    ],
    ['EMPLOYER_UNVERIFIED', /no longer verified on Joblify\..*Do not send money/, true],
    ['JOB_REMOVED', /This job was removed, so this chat is closed to new messages\./, false],
    ['NOT_IN_PROCESS', /only while you are shortlisted or further/, false],
    ['NOT_SUBSCRIBED', /no longer follow this company/, false],
    ['PARTY_DELETED', /account was deleted/, false],
  ])(
    'explains %s above the messages, keeps them, and hides the composer',
    async (closed, copy, warns) => {
      m.viewThread.mockResolvedValue(view({ closed }));
      const out = await page();
      expect(out).toMatch(copy);
      expect(out.search(copy)).toBeLessThan(out.indexOf('body m1'));
      expect(out).not.toContain('name="body"');
      expect(/role="note" class="[^"]*text-warn/.test(out)).toBe(warns);
    },
  );

  it('does not claim a safety review when the employer removed the job itself', async () => {
    m.viewThread.mockResolvedValue(view({ closed: 'JOB_REMOVED' }));
    expect(await page()).not.toContain('safety review');
  });

  it('offers leaving, and reopening after leaving', async () => {
    expect(await page()).toMatch(/<button[^>]*>Leave chat<\/button>/);
    m.viewThread.mockResolvedValue(view({ closed: 'CANDIDATE_LEFT', left: true }));
    const out = await page();
    expect(out).toMatch(/<button[^>]*>Reopen chat<\/button>/);
    expect(out).not.toContain('Leave chat');
    expect(out).toContain('body m1');
  });

  it('names a virtual-intern chat without a job', async () => {
    m.viewThread.mockResolvedValue(view({ job: false }));
    const out = await page();
    expect(out).toContain('Other interns cannot see it.');
    expect(out).not.toContain('/jobs/');
  });

  it('sends a room-era link to the reader’s own thread and anything else to not found', async () => {
    m.viewThread.mockResolvedValue(null);
    m.ownThreadIn.mockResolvedValue('thread9');
    await expect(page('area1')).rejects.toThrow('REDIRECT /jobseeker/chats/thread9');
    expect(m.ownThreadIn).toHaveBeenCalledWith('area1', 'seeker1');
    m.ownThreadIn.mockResolvedValue(null);
    await expect(page('area1')).rejects.toThrow('NOT_FOUND');
  });
});
