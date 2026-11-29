import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';
import { fakeModel } from './helpers/fake-prisma';

type Job = {
  id: string;
  companyId: string;
  slug: string;
  title: string;
  status: string;
  location: string | null;
  applicationDeadline: Date | null;
  publishedAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
  _count: { applications: number };
};

const m = vi.hoisted(() => ({ jobs: [] as unknown[] }));

vi.mock('@/lib/auth', () => ({ requireRole: vi.fn(async () => ({ id: 'company-1' })) }));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: {
      count: vi.fn((args) => fakeModel(m.jobs as Job[]).count(args)),
      findMany: vi.fn((args) => fakeModel(m.jobs as Job[]).findMany(args)),
      groupBy: vi.fn(async ({ where }) => {
        const rows = await fakeModel(m.jobs as Job[]).findMany({ where });
        const counts = new Map<string, number>();
        for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
        return [...counts].map(([status, n]) => ({ status, _count: { _all: n } }));
      }),
    },
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/company/jobs',
  useSearchParams: () => new URLSearchParams(),
}));

import CompanyJobsPage from '@/app/company/jobs/page';

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

function job(id: string, title: string, over: Partial<Job> = {}): Job {
  return {
    id,
    companyId: 'company-1',
    slug: `${id}-slug`,
    title,
    status: 'PUBLISHED',
    location: null,
    applicationDeadline: null,
    publishedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    deletedAt: null,
    _count: { applications: 2 },
    ...over,
  };
}

beforeEach(() => {
  m.jobs = [
    job('live', 'Data Analyst'),
    job('gone', 'Rust Engineer', {
      status: 'ARCHIVED',
      deletedAt: new Date('2026-11-20T00:00:00Z'),
    }),
  ];
});

describe('/company/jobs', () => {
  it('lists a deleted job under Archived, linked to its applicants rather than a dead edit page', async () => {
    const out = await html(
      await CompanyJobsPage({ searchParams: Promise.resolve({ status: 'ARCHIVED' }) }),
    );
    expect(out).toContain('Rust Engineer');
    expect(out).toContain('href="/company/applicants/gone"');
    expect(out).not.toContain('href="/company/jobs/gone/edit"');
    expect(out).not.toContain('Data Analyst');
  });
});
