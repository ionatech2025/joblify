import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fakeModel } from './helpers/fake-prisma';

// A candidate with more than 50 applications must still find an older one by
// its status, and every row opens that application rather than the public job
// page, which is gone once the job closes.

type Row = {
  id: string;
  jobSeekerId: string;
  jobPostId: string;
  status: string;
  appliedAt: Date;
  matchScore: number | null;
  jobPost: { slug: string; title: string; company: { companyProfile: { companyName: string } } };
};

const m = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock('@/lib/auth', () => ({
  requireRole: vi.fn(async () => ({ id: 'sam', plan: 'PRO', emailSuppressedAt: null })),
  currentUser: vi.fn(async () => ({ id: 'sam', userType: 'JOB_SEEKER' })),
}));
vi.mock('@/lib/db', () => ({
  db: {
    jobApplication: {
      findMany: vi.fn((args) => fakeModel(m.rows as Row[]).findMany(args)),
      count: vi.fn((args) => fakeModel(m.rows as Row[]).count(args)),
      groupBy: vi.fn((args) => fakeModel(m.rows as Row[]).groupBy(args)),
    },
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/jobseeker/applications',
}));
vi.mock('@/app/(authenticated)/jobseeker/recently-viewed', () => ({ RecentlyViewed: () => null }));
// The real menu is a Radix dropdown whose items render only once opened.
vi.mock('@/app/components/console/filter-menu', () => ({
  FilterMenu: ({ groups }: { groups: { items: { label: string; href: string }[] }[] }) => (
    <ul aria-label="Status filter">
      {groups
        .flatMap((g) => g.items)
        .map((i) => (
          <li key={i.href}>
            <a href={i.href}>{i.label}</a>
          </li>
        ))}
    </ul>
  ),
}));

import ApplicationsPage from '@/app/(authenticated)/jobseeker/applications/page';
import { GET } from '@/app/api/v1/applications/route';

function application(id: string, over: Partial<Row> = {}): Row {
  return {
    id,
    jobSeekerId: 'sam',
    jobPostId: `job-${id}`,
    status: 'SUBMITTED',
    appliedAt: new Date('2026-11-01T00:00:00Z'),
    matchScore: null,
    jobPost: {
      slug: `role-${id}`,
      title: `Role ${id}`,
      company: { companyProfile: { companyName: 'Acme' } },
    },
    ...over,
  };
}

const OLD_INTERVIEW = application('old-interview', {
  status: 'INTERVIEW_SCHEDULED',
  appliedAt: new Date('2026-01-10T00:00:00Z'),
  jobPost: {
    slug: 'platform-engineer',
    title: 'Platform Engineer',
    company: { companyProfile: { companyName: 'Globex' } },
  },
});

beforeEach(() => {
  const recent = Array.from({ length: 55 }, (_, i) =>
    application(`recent-${i}`, { appliedAt: new Date(Date.UTC(2026, 10, 1, 0, i)) }),
  );
  const someoneElses = application('ada-interview', {
    jobSeekerId: 'ada',
    status: 'INTERVIEW_SCHEDULED',
  });
  m.rows = [...recent, OLD_INTERVIEW, someoneElses];
});

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(
    <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>,
  );
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

const page = (sp: Record<string, string> = {}) =>
  ApplicationsPage({ searchParams: Promise.resolve(sp) });

const detailLink = (id: string, title: string) =>
  new RegExp(`<a[^>]*href="/jobseeker/applications/${id}"[^>]*>${title}</a>`);

describe('GET /api/v1/applications', () => {
  it('finds an interview older than the newest 50 when asked for that status', async () => {
    const res = await GET(
      new Request('http://localhost/api/v1/applications?status=INTERVIEW_SCHEDULED'),
    );
    const body = (await res.json()) as { id: string; status: string }[];
    expect(body.map((a) => a.id)).toEqual(['old-interview']);
    expect(body[0]!.status).toBe('INTERVIEW_SCHEDULED');
  });

  it('ignores a status that does not exist and returns the newest 50', async () => {
    const res = await GET(new Request('http://localhost/api/v1/applications?status=BOGUS'));
    const body = (await res.json()) as { id: string }[];
    expect(body).toHaveLength(50);
    expect(body[0]!.id).toBe('recent-54');
  });
});

describe('/jobseeker/applications status filter', () => {
  it('lists an interview older than the newest 50 under its status, linked to the application', async () => {
    const out = await html(await page({ status: 'INTERVIEW_SCHEDULED' }));
    expect(out).toMatch(detailLink('old-interview', 'Platform Engineer'));
    expect(out).not.toContain('Role recent-');
    expect(out).not.toContain('ada-interview');
  });

  it('offers every status in the history with its count, in the words the list uses', async () => {
    const out = await html(await page());
    expect(out).toContain('Interview scheduled (1)');
    expect(out).toContain('Submitted (55)');
    expect(out).toMatch(/href="\/jobseeker\/applications\?status=INTERVIEW_SCHEDULED"/);
    expect(out).toContain('Showing your 50 most recent applications of 56.');
  });

  it('opens each row at its application, not at the public job page', async () => {
    const out = await html(await page());
    expect(out).toMatch(detailLink('recent-54', 'Role recent-54'));
    expect(out).not.toContain('href="/jobs/role-recent-54"');
  });

  it('says nothing matches a status with no applications, not that there are none at all', async () => {
    const out = await html(await page({ status: 'OFFER_EXTENDED' }));
    expect(out).toContain('No applications at this status');
    expect(out).not.toContain('No applications yet');
  });
});
