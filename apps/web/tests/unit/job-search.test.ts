import { vi, describe, it, expect, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeModel } from './helpers/fake-prisma';

// Search input validation (Phase 4 gap): every param is bounded/whitelisted
// before it reaches the Algolia query builder, so a malformed value gets a
// clean 400 instead of a broken filter string or a NaN slipping through.

const m = vi.hoisted(() => ({
  searchLimit: vi.fn(),
  search: vi.fn(),
  jobPostFindMany: vi.fn(),
  jobPostCount: vi.fn(),
}));

vi.mock('@/lib/ratelimit', () => ({ searchLimit: m.searchLimit }));
vi.mock('@/lib/search/algolia', () => ({
  // The public query path uses the search-only client, not the admin one.
  searchClient: () => ({ search: m.search }),
  INDEX: { jobs: 'jobs', jobsRecent: 'jobs_recent', jobsSalaryDesc: 'jobs_salary_desc' },
}));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: {
      findMany: m.jobPostFindMany,
      count: m.jobPostCount,
    },
  },
}));

import { GET } from '@/app/api/v1/jobs/search/route';

function req(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/v1/jobs/search${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.searchLimit.mockResolvedValue({ success: true });
  m.search.mockResolvedValue({ results: [{ hits: [], nbHits: 0, page: 0, nbPages: 0 }] });
});

describe('GET /api/v1/jobs/search', () => {
  it('accepts a well-formed query', async () => {
    const res = await GET(req('?q=engineer&workMode=REMOTE&page=1'));
    expect(res.status).toBe(200);
    expect(m.search).toHaveBeenCalledTimes(1);
    const request = m.search.mock.calls[0]![0].requests[0];
    expect(request.query).toBe('engineer');
    expect(request.filters).toBe('workMode:REMOTE');
    expect(request.page).toBe(1);
  });

  it('compares salary on the ANNUALISED fields, not the raw per-period numbers', async () => {
    await GET(req('?salaryMin=60000&salaryMax=90000'));
    const request = m.search.mock.calls[0]![0].requests[0];
    expect(request.filters).toBe('salaryAnnualMax >= 60000 AND salaryAnnualMin <= 90000');
  });

  it("forwards the visitor's IP so near-me resolves their location, not the datacenter's", async () => {
    const r = new NextRequest('http://localhost/api/v1/jobs/search?q=x&location=Kampala', {
      headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' },
    });
    await GET(r);
    expect(m.search.mock.calls[0]![1]).toEqual({ headers: { 'X-Forwarded-For': '203.0.113.7' } });
  });

  it('rejects a query string over the length cap before calling Algolia', async () => {
    const res = await GET(req(`?q=${'a'.repeat(301)}`));
    expect(res.status).toBe(400);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('rejects a workMode outside the enum whitelist', async () => {
    const res = await GET(req('?workMode=DROP TABLE'));
    expect(res.status).toBe(400);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('sends the keyword and the salary bound together, so Algolia applies both', async () => {
    await GET(req('?q=rust&workMode=REMOTE&salaryMin=60000'));
    const request = m.search.mock.calls[0]![0].requests[0];
    expect(request.query).toBe('rust');
    expect(request.filters).toBe('workMode:REMOTE AND salaryAnnualMax >= 60000');
  });

  it('accepts annual Ugandan-shilling amounts and decimals as salary bounds', async () => {
    expect((await GET(req('?salaryMin=12000000&salaryMax=2000000000'))).status).toBe(200);
    expect((await GET(req('?salaryMin=50000.5'))).status).toBe(200);
  });

  it('rejects a salary bound beyond what a stored salary can hold', async () => {
    const res = await GET(req('?salaryMax=2000000001'));
    expect(res.status).toBe(400);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric salaryMin instead of coercing to NaN', async () => {
    const res = await GET(req('?salaryMin=not-a-number'));
    expect(res.status).toBe(400);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric page', async () => {
    const res = await GET(req('?page=abc'));
    expect(res.status).toBe(400);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('defaults page to 0 and trims whitespace from q when omitted/blank', async () => {
    const res = await GET(req('?q=%20%20engineer%20%20'));
    expect(res.status).toBe(200);
    const request = m.search.mock.calls[0]![0].requests[0];
    expect(request.query).toBe('engineer');
    expect(request.page).toBe(0);
  });

  it('still enforces rate limiting ahead of validation', async () => {
    m.searchLimit.mockResolvedValue({ success: false });
    const res = await GET(req('?q=engineer'));
    expect(res.status).toBe(429);
    expect(m.search).not.toHaveBeenCalled();
  });

  it('falls back to Postgres search when Algolia fails or is unconfigured', async () => {
    m.search.mockRejectedValue(new Error('Algolia down'));
    m.jobPostFindMany.mockResolvedValue([
      {
        id: 'job-1',
        slug: 'frontend-engineer',
        title: 'Frontend Engineer',
        description: 'React developer',
        companyId: 'comp-1',
        company: { companyProfile: { companyName: 'Acme', logoUrl: null, industry: 'TECH' } },
        jobType: 'FULL_TIME',
        experienceLevel: 'MID',
        workMode: 'REMOTE',
        location: 'Kampala',
        salaryMin: 50000,
        salaryMax: 80000,
        salaryCurrency: 'USD',
        publishedAt: new Date('2026-09-01'),
        createdAt: new Date('2026-09-01'),
        skills: [{ skill: { slug: 'react' } }],
      },
    ]);
    m.jobPostCount.mockResolvedValue(1);

    const res = await GET(req('?q=engineer'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.nbHits).toBe(1);
    expect(body.hits[0].title).toBe('Frontend Engineer');
  });
});

// The fallback runs against an in-memory job table, so these assert the jobs a
// jobseeker gets back, not the query that was built to find them.
describe('GET /api/v1/jobs/search on the Postgres fallback', () => {
  const DAY = 86_400_000;
  const startOfTodayUtc = () => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  };

  let published = Date.UTC(2026, 10, 1);
  function job(title: string, fields: Record<string, unknown> = {}) {
    published -= 60_000;
    return {
      id: title,
      slug: title.toLowerCase().replace(/\W+/g, '-'),
      title,
      description: '',
      companyId: 'company-1',
      status: 'PUBLISHED',
      deletedAt: null,
      company: {
        deletedAt: null,
        companyProfile: { companyName: 'Acme', logoUrl: null, industry: 'TECH' },
      },
      jobType: 'FULL_TIME',
      experienceLevel: 'MID',
      workMode: 'ONSITE',
      location: 'Kampala, Uganda',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: 'UGX',
      salaryPeriod: 'YEAR',
      applicationDeadline: null,
      publishedAt: new Date(published),
      createdAt: new Date(published),
      skills: [],
      ...fields,
    };
  }

  function useJobs(rows: ReturnType<typeof job>[]) {
    const table = fakeModel(rows);
    m.search.mockRejectedValue(new Error('algolia down'));
    m.jobPostFindMany.mockImplementation(table.findMany);
    m.jobPostCount.mockImplementation(table.count);
  }

  async function search(query: string) {
    const res = await GET(req(query));
    expect(res.status).toBe(200);
    const body = await res.json();
    return { ...body, titles: body.hits.map((h: { title: string }) => h.title) };
  }

  it('keeps the keyword and every other filter when a salary bound is set', async () => {
    const paid = { salaryMin: 120_000, salaryMax: 150_000 };
    useJobs([
      job('Rust Engineer', { ...paid, workMode: 'REMOTE' }),
      job('Nurse', { ...paid, workMode: 'REMOTE' }),
      job('Rust Engineer, Gulu', { ...paid, workMode: 'REMOTE', location: 'Gulu' }),
      job('Rust Engineer, on site', paid),
      job('Junior Rust Engineer', { salaryMin: 20_000, salaryMax: 30_000, workMode: 'REMOTE' }),
    ]);
    const r = await search('?q=rust&location=kampala&workMode=REMOTE&salaryMin=60000');
    expect(r.titles).toEqual(['Rust Engineer']);
    expect(r.nbHits).toBe(1);
  });

  it('compares salary bounds on annual pay, in shillings and with decimals', async () => {
    useJobs([
      job('Monthly 1.5M', { salaryMin: 1_000_000, salaryMax: 1_500_000, salaryPeriod: 'MONTH' }),
      job('Monthly 800k', { salaryMin: 500_000, salaryMax: 800_000, salaryPeriod: 'MONTH' }),
      job('Yearly 12M', { salaryMin: 10_000_000, salaryMax: 12_000_000 }),
      job('Unpaid'),
    ]);
    expect((await search('?salaryMin=12000000')).titles).toEqual(['Monthly 1.5M', 'Yearly 12M']);
    expect((await search('?salaryMin=12000000.5')).titles).toEqual(['Monthly 1.5M']);
  });

  it('counts and pages only jobs still open for applications', async () => {
    const today = startOfTodayUtc();
    const open = Array.from({ length: 20 }, (_, i) => job(`Open ${i}`));
    useJobs([
      job('Closed yesterday', { applicationDeadline: new Date(today.getTime() - DAY) }),
      job('Closes at the end of today', { applicationDeadline: today }),
      ...open,
    ]);
    const first = await search('?location=Kampala');
    const second = await search('?location=Kampala&page=1');
    expect(first.nbHits).toBe(21);
    expect(first.nbPages).toBe(2);
    expect(first.hits).toHaveLength(20);
    expect(second.hits).toHaveLength(1);
    const listed = [...first.titles, ...second.titles];
    expect(listed).not.toContain('Closed yesterday');
    expect(listed).toContain('Closes at the end of today');
  });

  it('ranks jobs without a salary last under "Highest salary"', async () => {
    useJobs([
      job('Unpaid'),
      job('Pays 95k', { salaryMin: 80_000, salaryMax: 95_000 }),
      job('From 60k', { salaryMin: 60_000 }),
      job('Pays 160k', { salaryMin: 120_000, salaryMax: 160_000 }),
    ]);
    expect((await search('?sort=salary')).titles).toEqual([
      'Pays 160k',
      'Pays 95k',
      'From 60k',
      'Unpaid',
    ]);
  });
});
