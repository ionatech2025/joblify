import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The seeker's view of a chat area, as the server renders it. One job chat
// holds the company and every shortlisted candidate, so what each candidate
// sees of the others, and what marks the employer, is decided here.

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  partFindUnique: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireRole: m.requireRole }));
vi.mock('@/lib/db', () => ({ db: { chatParticipant: { findUnique: m.partFindUnique } } }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  unstable_rethrow: () => {},
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/actions/chat', () => ({ sendChatMessage: vi.fn(), leaveChat: vi.fn() }));

import JobseekerChatAreaPage from '@/app/(authenticated)/jobseeker/chats/[id]/page';

async function html(node: ReactNode): Promise<string> {
  const client = new QueryClient();
  const { prelude } = await prerender(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    { onError: () => {} },
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

const sender = (firstName: string, lastName: string, email: string) => ({
  firstName,
  lastName,
  email,
});

// Newest first, as the page queries them.
const MESSAGES = [
  {
    id: 'm3',
    senderId: 'seeker1',
    kind: 'TEXT',
    body: 'Thanks, see you then.',
    attachmentUrl: null,
    createdAt: new Date('2026-11-20T10:02:00Z'),
    sender: sender('Sam', 'Mukasa', 'sam@x.test'),
  },
  {
    id: 'm2',
    senderId: 'seeker2',
    kind: 'TEXT',
    body: 'Is anyone else interviewing on Friday?',
    attachmentUrl: null,
    createdAt: new Date('2026-11-20T10:01:00Z'),
    sender: sender('Ada', 'Lovelace', 'ada@x.test'),
  },
  {
    id: 'm1',
    senderId: 'company1',
    kind: 'INTERVIEW_DETAILS',
    body: 'Interviews are on Friday at 10:00.',
    attachmentUrl: null,
    createdAt: new Date('2026-11-20T10:00:00Z'),
    sender: sender('Jane', 'Okello', 'jane@acme.test'),
  },
];

function membership(jobPost: Record<string, unknown> = {}) {
  return {
    chatAreaId: 'area1',
    userId: 'seeker1',
    chatArea: {
      id: 'area1',
      kind: 'JOB',
      title: 'Backend Engineer',
      companyId: 'company1',
      company: { companyProfile: { companyName: 'Acme Inc.', slug: 'acme-inc' } },
      jobPost: {
        title: 'Backend Engineer',
        slug: 'backend-engineer',
        deletedAt: null,
        reports: [],
        ...jobPost,
      },
      messages: MESSAGES,
    },
  };
}

const page = async () =>
  html(await JobseekerChatAreaPage({ params: Promise.resolve({ id: 'area1' }) }));

beforeEach(() => {
  vi.clearAllMocks();
  m.requireRole.mockResolvedValue({ id: 'seeker1' });
  m.partFindUnique.mockResolvedValue(membership());
});

describe('jobseeker chat page', () => {
  it('shows other candidates as "Candidate" and marks the employer', async () => {
    const out = await page();
    expect(out).toContain('Employer · Acme Inc.');
    expect(out).toContain('Candidate');
    expect(out).not.toMatch(/Ada|Lovelace|ada@x\.test/);
  });

  it('gives the candidate no message type to pick', async () => {
    const out = await page();
    expect(out).toContain('name="body"');
    expect(out).not.toContain('name="kind"');
  });
});
