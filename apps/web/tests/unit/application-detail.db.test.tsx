import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The application page and the server-side status filter, against Postgres:
// the owner check, the nested select of a deleted job, and the status counts
// are Prisma queries a mocked client cannot vouch for. Skips without
// TEST_DATABASE_URL; see docs/TESTING.md.

const m = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_URL_UNPOOLED = url;
  }
  return { user: { id: '', plan: 'PRO', emailSuppressedAt: null, userType: 'JOB_SEEKER' } };
});

vi.mock('@/lib/auth', () => ({
  requireRole: vi.fn(async () => m.user),
  currentUser: vi.fn(async () => m.user),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/jobseeker/applications',
}));
vi.mock('@/app/(authenticated)/jobseeker/recently-viewed', () => ({ RecentlyViewed: () => null }));
vi.mock('@/app/components/console/filter-menu', () => ({
  FilterMenu: ({ groups }: { groups: { items: { label: string; href: string }[] }[] }) => (
    <ul>
      {groups
        .flatMap((g) => g.items)
        .map((i) => (
          <li key={i.href}>{i.label}</li>
        ))}
    </ul>
  ),
}));

import { db } from '@/lib/db';
import ApplicationPage from '@/app/(authenticated)/jobseeker/applications/[id]/page';
import ApplicationsPage from '@/app/(authenticated)/jobseeker/applications/page';
import { GET } from '@/app/api/v1/applications/route';

const run = randomUUID().slice(0, 8);
const ids = { company: randomUUID(), sam: randomUUID(), ada: randomUUID(), resume: randomUUID() };
let interviewId = '';

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('application page and filter (real SQL)', () => {
  beforeAll(async () => {
    await db.user.createMany({
      data: [
        {
          id: ids.company,
          clerkUserId: `c_${run}_co`,
          email: `co-${run}@x.test`,
          userType: 'COMPANY',
        },
        {
          id: ids.sam,
          clerkUserId: `c_${run}_sam`,
          email: `sam-${run}@x.test`,
          userType: 'JOB_SEEKER',
        },
        {
          id: ids.ada,
          clerkUserId: `c_${run}_ada`,
          email: `ada-${run}@x.test`,
          userType: 'JOB_SEEKER',
        },
      ],
    });
    await db.companyProfile.create({
      data: {
        userId: ids.company,
        slug: `globex-${run}`,
        companyName: 'Globex',
        industry: 'TECHNOLOGY',
        companySize: 'SIZE_1_10',
        description: 'x',
        verificationStatus: 'VERIFIED',
      },
    });
    await db.resume.create({
      data: {
        id: ids.resume,
        userId: ids.sam,
        title: 'Sam CV.pdf',
        fileBlobUrl: 'data:application/pdf;base64,',
        fileMime: 'application/pdf',
        fileSizeBytes: 1,
      },
    });
    const jobs = Array.from({ length: 52 }, (_, i) => ({
      id: randomUUID(),
      slug: `role-${run}-${i}`,
      companyId: ids.company,
      title: i === 0 ? 'Platform Engineer' : `Role ${i}`,
      description: i === 0 ? 'Run the platform that pays farmers.' : 'x',
      location: i === 0 ? 'Kampala' : null,
      industry: 'TECHNOLOGY' as const,
      jobType: 'FULL_TIME' as const,
      status: i === 0 ? ('ARCHIVED' as const) : ('PUBLISHED' as const),
      deletedAt: i === 0 ? new Date('2026-02-01T00:00:00Z') : null,
    }));
    await db.jobPost.createMany({ data: jobs });
    interviewId = randomUUID();
    await db.jobApplication.createMany({
      data: jobs.map((job, i) => ({
        id: i === 0 ? interviewId : randomUUID(),
        jobPostId: job.id,
        jobSeekerId: ids.sam,
        resumeId: ids.resume,
        status: i === 0 ? ('INTERVIEW_SCHEDULED' as const) : ('SUBMITTED' as const),
        coverLetter: i === 0 ? 'Six years of payments work.' : null,
        appliedAt:
          i === 0 ? new Date('2026-01-10T09:00:00Z') : new Date(Date.UTC(2026, 10, 1, 0, i)),
      })),
    });
  });

  afterAll(async () => {
    await db.jobApplication.deleteMany({ where: { jobSeekerId: ids.sam } });
    await db.user.deleteMany({ where: { id: { in: [ids.company, ids.sam, ids.ada] } } });
    await db.$disconnect();
  });

  it('shows the owner a deleted job, its cover letter, résumé and status', async () => {
    m.user.id = ids.sam;
    const out = await html(await ApplicationPage({ params: Promise.resolve({ id: interviewId }) }));
    for (const text of [
      'Platform Engineer',
      'Globex',
      'Kampala',
      'Run the platform that pays farmers.',
      'Six years of payments work.',
      'Interview scheduled',
      'no longer listed',
      `href="/api/v1/resumes/${ids.resume}/file"`,
      'Withdraw application',
    ]) {
      expect(out).toContain(text);
    }
  });

  it('is not found for another candidate', async () => {
    m.user.id = ids.ada;
    await expect(ApplicationPage({ params: Promise.resolve({ id: interviewId }) })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
  });

  it('finds the interview older than the newest 50 by its status', async () => {
    m.user.id = ids.sam;
    const res = await GET(
      new Request('http://localhost/api/v1/applications?status=INTERVIEW_SCHEDULED'),
    );
    expect(((await res.json()) as { id: string }[]).map((a) => a.id)).toEqual([interviewId]);

    const all = (await (await GET(new Request('http://localhost/api/v1/applications'))).json()) as {
      id: string;
    }[];
    expect(all).toHaveLength(50);
    expect(all.map((a) => a.id)).not.toContain(interviewId);
  });

  it('counts every status in the history for the filter menu', async () => {
    m.user.id = ids.sam;
    const out = await html(await ApplicationsPage({ searchParams: Promise.resolve({}) }));
    expect(out).toContain('Interview scheduled (1)');
    expect(out).toContain('Submitted (51)');
    expect(out).toContain('Showing your 50 most recent applications of 52.');
  });
});
