import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';

type Row = {
  id: string;
  status: string;
  appliedAt: Date;
  matchScore: number | null;
  coverLetter: string | null;
  recruiterNotes: string | null;
  jobSeekerId: string;
  resume: { id: string };
  jobSeeker: {
    firstName: string;
    lastName: string | null;
    email: string;
    deletedAt: Date | null;
    jobSeekerProfile: null;
  };
};

const m = vi.hoisted(() => ({ rows: [] as Row[] }));

// Prisma's semantics for the one filter under test: `jobSeeker: { deletedAt: null }`
// keeps only applicants whose account still exists.
function matching(where: { jobSeeker?: { deletedAt?: null } }): Row[] {
  return where.jobSeeker?.deletedAt === null
    ? m.rows.filter((r) => r.jobSeeker.deletedAt === null)
    : m.rows;
}

vi.mock('@/lib/auth', () => ({ requireRole: vi.fn(async () => ({ id: 'company-1' })) }));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: {
      findFirst: vi.fn(async () => ({
        id: 'job-1',
        title: 'Engineer',
        chatArea: { id: 'area-1' },
      })),
      findMany: vi.fn(async () => [{ id: 'job-1' }]),
    },
    jobApplication: {
      count: vi.fn(async ({ where }) => matching(where).length),
      findMany: vi.fn(async ({ where }) => matching(where)),
    },
  },
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/company/applicants/job-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/company/applicants/[jobId]/applicants-board', () => ({
  ApplicantsBoard: ({
    applications,
  }: {
    applications: Array<{ id: string; seeker: { firstName: string; email: string } }>;
  }) => (
    <ul>
      {applications.map((a) => (
        <li key={a.id}>
          {a.seeker.firstName} {a.seeker.email}
        </li>
      ))}
    </ul>
  ),
}));
vi.mock('@/app/company/chats/chat-area-button', () => ({ ChatAreaButton: () => null }));

import ApplicantsPage from '@/app/company/applicants/[jobId]/page';

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

function row(id: string, firstName: string, deletedAt: Date | null): Row {
  return {
    id,
    status: 'SUBMITTED',
    appliedAt: new Date('2026-11-20T00:00:00Z'),
    matchScore: null,
    coverLetter: null,
    recruiterNotes: null,
    jobSeekerId: `seeker-${id}`,
    resume: { id: `resume-${id}` },
    jobSeeker: {
      firstName,
      lastName: null,
      email: `${firstName.toLowerCase()}@x.test`,
      deletedAt,
      jobSeekerProfile: null,
    },
  };
}

beforeEach(() => {
  m.rows = [row('a', 'Ada', null), row('b', 'Gone', new Date('2026-11-28T00:00:00Z'))];
});

describe('/company/applicants/[jobId]', () => {
  it('leaves a candidate who deleted their account off the board at once', async () => {
    const out = await html(
      await ApplicantsPage({
        params: Promise.resolve({ jobId: 'job-1' }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(out).toContain('Ada ada@x.test');
    expect(out).not.toContain('gone@x.test');
  });
});
