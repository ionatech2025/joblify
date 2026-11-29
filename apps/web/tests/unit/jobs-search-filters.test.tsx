// @vitest-environment jsdom
//
// /jobs on a phone: the secondary filters fold behind a toggle so results start
// on the first screen. The toggle must expose its state and say how many of the
// folded filters are narrowing the results, so nothing hidden is a surprise.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const m = vi.hoisted(() => ({ qs: '' }));

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(m.qs) }));
vi.mock('@/app/actions/saved-searches', () => ({ saveSearch: vi.fn() }));

import { JobsSearch } from '@/app/(marketing)/jobs/jobs-search';
import { canonicalSearchString } from '@/lib/search/job-search-query';

function renderAt(qs: string) {
  m.qs = qs;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <JobsSearch
        initialQs={canonicalSearchString(new URLSearchParams(qs))}
        initialData={{ hits: [], nbHits: 0, page: 0, nbPages: 0 }}
      />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('JobsSearch secondary filters', () => {
  it('starts folded and toggles open, controlling the folded region', async () => {
    renderAt('');
    const toggle = screen.getByRole('button', { name: 'More filters' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const region = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(region?.contains(screen.getByLabelText('Minimum salary'))).toBe(true);

    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps keyword and location outside the folded region', () => {
    renderAt('');
    const region = document.getElementById('job-filters-more');
    expect(region?.contains(screen.getByLabelText('Location'))).toBe(false);
    expect(
      region?.contains(screen.getByLabelText('Search jobs by title, company, or keyword')),
    ).toBe(false);
  });

  it('counts the folded filters that are narrowing the results', () => {
    renderAt('q=react&workMode=REMOTE&salaryMin=1000');
    expect(screen.getByRole('button', { name: 'More filters (2 on)' })).toBeTruthy();
  });
});

describe('JobsSearch salary bounds', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says on the field when a typed salary is out of range', async () => {
    renderAt('');
    const min = screen.getByLabelText('Minimum salary');
    await userEvent.type(min, '2000000001');
    expect(screen.getByRole('alert').textContent).toBe(
      'Minimum salary not applied. Use 2,000,000,000 or less.',
    );
    expect(min.getAttribute('aria-invalid')).toBe('true');
  });

  it('searches without an out-of-range bound from the URL instead of failing', async () => {
    const nurse = {
      objectID: 'job-1',
      slug: 'registered-nurse',
      title: 'Registered Nurse',
      description: '',
      companyName: 'Mulago',
      companyLogoUrl: null,
      location: 'Kampala',
      workMode: 'ONSITE',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: 'UGX',
      salaryPeriod: 'YEAR',
      publishedAt: Date.now(),
      skills: [],
    };
    // The API refuses that bound with a 400, as /api/v1/jobs/search does.
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('salaryMin')
        ? new Response('{"error":"invalid search parameters"}', { status: 400 })
        : new Response(JSON.stringify({ hits: [nurse], nbHits: 1, page: 0, nbPages: 1 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    m.qs = 'q=nurse&salaryMin=3000000000';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <JobsSearch initialQs={canonicalSearchString(m.qs)} initialData={null} />
      </QueryClientProvider>,
    );

    await screen.findByText(/Registered Nurse|Search is unavailable/);
    expect(screen.queryByText(/Search is unavailable/)).toBeNull();
    expect(screen.getByText('Registered Nurse')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(
      'Minimum salary not applied. Use 2,000,000,000 or less.',
    );
  });
});
