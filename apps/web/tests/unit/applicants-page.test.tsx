import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { fakeModel, matches } from './helpers/fake-prisma';

type Row = {
  id: string;
  jobPostId: string;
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

type Job = {
  id: string;
  companyId: string;
  title: string;
  status: string;
  deletedAt: Date | null;
  chatArea: { id: string } | null;
};

type Report = { jobPostId: string; status: 'OPEN' | 'ACTIONED' | 'DISMISSED' };

const m = vi.hoisted(() => ({
  rows: [] as unknown[],
  job: {} as unknown,
  reports: [] as unknown[],
}));

vi.mock('@/lib/auth', () => ({ requireRole: vi.fn(async () => ({ id: 'company-1' })) }));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: {
      findFirst: vi.fn(async ({ where }) => (matches(m.job, where) ? m.job : null)),
      findMany: vi.fn(async () => [{ id: 'job-1' }]),
    },
    jobApplication: {
      count: vi.fn((args) => fakeModel(m.rows as Row[]).count(args)),
      findMany: vi.fn((args) => fakeModel(m.rows as Row[]).findMany(args)),
    },
    jobReport: { count: vi.fn((args) => fakeModel(m.reports as Report[]).count(args)) },
  },
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/company/applicants/job-1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/company/applicants/[jobId]/applicants-board', () => ({
  ApplicantsBoard: ({
    applications,
    readOnly,
  }: {
    applications: Array<{ id: string; seeker: { firstName: string; email: string } }>;
    readOnly?: boolean;
  }) => (
    <ul data-read-only={readOnly ? 'yes' : 'no'}>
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

const board = async (searchParams: Record<string, string> = {}) =>
  html(
    await ApplicantsPage({
      params: Promise.resolve({ jobId: 'job-1' }),
      searchParams: Promise.resolve(searchParams),
    }),
  );

function row(
  id: string,
  firstName: string,
  over: { status?: string; deletedAt?: Date | null } = {},
): Row {
  return {
    id,
    jobPostId: 'job-1',
    status: over.status ?? 'SUBMITTED',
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
      deletedAt: over.deletedAt ?? null,
      jobSeekerProfile: null,
    },
  };
}

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    companyId: 'company-1',
    title: 'Engineer',
    status: 'PUBLISHED',
    deletedAt: null,
    chatArea: { id: 'area-1' },
    ...over,
  };
}

beforeEach(() => {
  m.reports = [];
  m.job = job();
  m.rows = [row('a', 'Ada'), row('b', 'Gone', { deletedAt: new Date('2026-11-28T00:00:00Z') })];
});

describe('/company/applicants/[jobId]', () => {
  it('leaves a candidate who deleted their account off the board at once', async () => {
    const out = await board();
    expect(out).toContain('Ada ada@x.test');
    expect(out).not.toContain('gone@x.test');
  });

  it("keeps a deleted job's board open, read-only, with the applications it closed", async () => {
    m.job = job({ status: 'ARCHIVED', deletedAt: new Date('2026-11-28T00:00:00Z') });
    m.rows = [row('a', 'Ada', { status: 'REJECTED' }), row('c', 'Cy', { status: 'HIRED' })];
    const out = await board();
    expect(out).toContain('Ada ada@x.test');
    expect(out).toContain('Cy cy@x.test');
    expect(out).toContain('data-read-only="yes"');
    expect(out).toMatch(/deleted, so its applicants are read-only/);
    expect(out).not.toContain('href="/company/jobs/job-1/edit"');
  });

  it('shows a job an admin removed after a report only as its number of applications', async () => {
    m.job = job({ status: 'ARCHIVED', deletedAt: new Date('2026-11-28T00:00:00Z') });
    m.reports = [{ jobPostId: 'job-1', status: 'ACTIONED' }];
    m.rows = [row('a', 'Ada', { status: 'REJECTED' }), row('c', 'Cy', { status: 'HIRED' })];
    const out = await board();
    expect(out).toMatch(/removed after a report was reviewed/);
    expect(out).toMatch(/2 people applied/);
    expect(out).not.toContain('Ada');
    expect(out).not.toContain('cy@x.test');
  });

  it('keeps the board of a deleted job whose own report was dismissed', async () => {
    m.job = job({ status: 'ARCHIVED', deletedAt: new Date('2026-11-28T00:00:00Z') });
    m.reports = [
      { jobPostId: 'job-1', status: 'DISMISSED' },
      { jobPostId: 'job-2', status: 'ACTIONED' },
    ];
    m.rows = [row('a', 'Ada', { status: 'REJECTED' })];
    const out = await board();
    expect(out).toContain('Ada ada@x.test');
    expect(out).toMatch(/deleted, so its applicants are read-only/);
  });

  it("shows an archived job's applicants read-only", async () => {
    m.job = job({ status: 'ARCHIVED' });
    const out = await board();
    expect(out).toContain('Ada ada@x.test');
    expect(out).toContain('data-read-only="yes"');
    expect(out).toMatch(/archived, so its applicants are read-only/);
  });

  it('keeps the oldest open applicant on the board when hidden closed ones fill the cap', async () => {
    const newer = (i: number) => ({
      ...row(`r${i}`, `Closed${i}`, { status: i % 2 ? 'REJECTED' : 'HIRED' }),
      appliedAt: new Date(Date.UTC(2026, 10, 25, 0, i)),
    });
    m.rows = [row('a', 'Ada'), ...Array.from({ length: 200 }, (_, i) => newer(i))];
    const out = await board();
    expect(out).toContain('Ada ada@x.test');
    expect(out).not.toContain('closed0@x.test');
    expect(out).not.toMatch(/Showing the first/);
  });

  it('lets the recruiter act on a live job', async () => {
    const out = await board();
    expect(out).toContain('data-read-only="no"');
  });
});
