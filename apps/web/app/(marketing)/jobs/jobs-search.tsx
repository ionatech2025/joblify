'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, SearchX, SlidersHorizontal } from 'lucide-react';
import {
  canonicalSearchString,
  salaryFilterError,
  type JobCardRecord,
  type JobSearchPage,
} from '@/lib/search/job-search-query';
import { Badge } from '@/app/components/ui/badge';
import { Card } from '@/app/components/ui/card';
import { Button } from '@/app/components/ui/button';
import { Input, Select } from '@/app/components/ui/form';
import { EmptyState } from '@/app/components/ui/empty-state';
import { SaveSearchButton } from './save-search-button';
import { JobResultsSkeleton } from './jobs-search-skeleton';
import { formatSalary } from '@/lib/ui/salary';
import { useAuthHint } from '@/lib/stores/auth-hint';
import { cn } from '@/lib/cn';

// Folded behind "More filters" on phones; counted so the toggle says when any
// of them is narrowing the results.
const MORE_FILTER_KEYS = [
  'workMode',
  'jobType',
  'experienceLevel',
  'salaryMin',
  'salaryMax',
] as const;

const SALARY_KEYS = ['salaryMin', 'salaryMax'] as const;

const SELECTS = {
  workMode: [
    ['', 'Any work mode'],
    ['REMOTE', 'Remote'],
    ['HYBRID', 'Hybrid'],
    ['ONSITE', 'On-site'],
  ],
  jobType: [
    ['', 'Any job type'],
    ['FULL_TIME', 'Full-time'],
    ['PART_TIME', 'Part-time'],
    ['CONTRACT', 'Contract'],
    ['INTERNSHIP', 'Internship'],
    ['TEMPORARY', 'Temporary'],
  ],
  experienceLevel: [
    ['', 'Any experience'],
    ['ENTRY', 'Entry'],
    ['MID', 'Mid'],
    ['SENIOR', 'Senior'],
    ['STAFF', 'Staff'],
    ['EXECUTIVE', 'Executive'],
  ],
} as const;

const FILTER_LABELS: Record<keyof typeof SELECTS, string> = {
  workMode: 'Work mode',
  jobType: 'Job type',
  experienceLevel: 'Experience level',
};

// The URL is the single source of truth for a search, so results are shareable,
// bookmarkable, and survive refresh / back-forward. Text + salary inputs keep
// local state for smooth typing and debounce back into the URL; selects, sort,
// and pagination write to the URL directly. Results query off the URL string.
//
// `initialData` is the server-rendered first page for `initialQs` (see
// page.tsx). It seeds the query for that exact search only: once the URL moves
// to a different one the query key changes and the page is fetched as usual.
export function JobsSearch({
  initialQs = '',
  initialData = null,
}: {
  initialQs?: string;
  initialData?: JobSearchPage | null;
}) {
  const searchParams = useSearchParams();
  const qs = searchParams.toString();
  // Whether the server saw a signed-in visitor (see app/components/auth-hint.tsx).
  const signedIn = useAuthHint((s) => Boolean(s.userId));
  // A salary bound the API would refuse stays in the URL and its field, with a
  // message there, but is left out of the search. Sent, it made the whole
  // search a 400 that read as "Search is unavailable".
  const usableParams = new URLSearchParams(searchParams);
  for (const k of SALARY_KEYS) {
    if (salaryFilterError(usableParams.get(k) ?? '')) usableParams.delete(k);
  }
  // The search's identity, independent of parameter order or a spelled-out
  // `page=0`; this, not `qs`, is what the query is keyed and fetched by.
  const searchKey = canonicalSearchString(usableParams);
  const getp = (k: string) => searchParams.get(k) ?? '';
  const page = Number(searchParams.get('page') ?? '0') || 0;

  const [qText, setQText] = useState(getp('q'));
  const [locText, setLocText] = useState(getp('location'));
  const [salMin, setSalMin] = useState(getp('salaryMin'));
  const [salMax, setSalMax] = useState(getp('salaryMax'));
  const [moreOpen, setMoreOpen] = useState(false);
  const activeMore = MORE_FILTER_KEYS.filter((k) => getp(k)).length;
  const salMinError = salaryFilterError(salMin);
  const salMaxError = salaryFilterError(salMax);

  // Resync local inputs to the URL when it changes externally (shared link,
  // back/forward, clear). Adjusting state during render — guarded so it can't
  // loop — is React's recommended alternative to a setState-in-effect.
  const [syncedQs, setSyncedQs] = useState(qs);
  if (qs !== syncedQs) {
    setSyncedQs(qs);
    setQText(getp('q'));
    setLocText(getp('location'));
    setSalMin(getp('salaryMin'));
    setSalMax(getp('salaryMax'));
  }

  // Debounce the free-text / number inputs into the URL (resetting to page 0).
  useEffect(() => {
    const cur = {
      q: searchParams.get('q') ?? '',
      location: searchParams.get('location') ?? '',
      salaryMin: searchParams.get('salaryMin') ?? '',
      salaryMax: searchParams.get('salaryMax') ?? '',
    };
    if (
      qText === cur.q &&
      locText === cur.location &&
      salMin === cur.salaryMin &&
      salMax === cur.salaryMax
    ) {
      return;
    }
    const t = setTimeout(
      () =>
        patch({
          q: qText,
          location: locText,
          salaryMin: salMin || null,
          salaryMax: salMax || null,
          page: '',
        }),
      400,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qText, locText, salMin, salMax]);

  function patch(updates: Record<string, string | number | null>) {
    const next = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v === '' || v == null) next.delete(k);
      else next.set(k, String(v));
    }
    navigate(next.toString());
  }

  // history.replaceState rather than router.replace(). The page is a server
  // component that runs the first search, so a router navigation would re-run
  // that search on the server for every filter change — while the query below
  // fetches the same page from the API. Next integrates native history calls
  // with useSearchParams(), so the URL and everything keyed off it update
  // exactly as before, without the round trip.
  function navigate(query: string) {
    window.history.replaceState(null, '', query ? `/jobs?${query}` : '/jobs');
  }

  const { data, isLoading, isError } = useQuery({
    queryKey: ['jobs-search', searchKey],
    queryFn: async (): Promise<JobSearchPage> => {
      const res = await fetch(`/api/v1/jobs/search?${searchKey}`);
      if (!res.ok) throw Object.assign(new Error('search failed'), { status: res.status });
      return res.json();
    },
    initialData: initialData && searchKey === initialQs ? initialData : undefined,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="grid grid-cols-1 items-start gap-8 md:grid-cols-[260px_minmax(0,1fr)]">
      {/* role="search": the filters are the page's search, so assistive tech can
          jump to them by landmark (they were an unnamed <aside>). */}
      <div
        role="search"
        aria-label="Filter jobs"
        className="rounded-card border-border bg-surface/80 shadow-soft flex min-w-0 flex-col gap-3 border p-4 backdrop-blur-sm"
      >
        <p aria-hidden="true" className="caption m-0">
          Search &amp; location
        </p>
        <Input
          type="search"
          placeholder="Title, company, or keyword"
          aria-label="Search jobs by title, company, or keyword"
          value={qText}
          onChange={(e) => setQText(e.target.value)}
        />
        <Input
          type="text"
          placeholder="City or country"
          aria-label="Location"
          value={locText}
          onChange={(e) => setLocText(e.target.value)}
        />
        {/* On phones the secondary filters fold away so results start on the
            first screen; from md up the rail always shows them. */}
        <Button
          variant="secondary"
          size="sm"
          className="md:hidden"
          aria-expanded={moreOpen}
          aria-controls="job-filters-more"
          onClick={() => setMoreOpen((o) => !o)}
          icon={<SlidersHorizontal aria-hidden className="size-4" />}
        >
          {activeMore > 0 ? `More filters (${activeMore} on)` : 'More filters'}
        </Button>
        <div
          id="job-filters-more"
          className={cn('flex-col gap-3', moreOpen ? 'flex' : 'hidden md:flex')}
        >
          <p aria-hidden="true" className="caption m-0 pt-1">
            Role preferences
          </p>
          {(['workMode', 'jobType', 'experienceLevel'] as const).map((field) => (
            <Select
              key={field}
              aria-label={FILTER_LABELS[field]}
              value={getp(field)}
              onChange={(e) => patch({ [field]: e.target.value, page: '' })}
            >
              {SELECTS[field].map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </Select>
          ))}
          <p aria-hidden="true" className="caption m-0 pt-1">
            Annual salary
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Input
              type="number"
              min={0}
              placeholder="Min salary"
              aria-label="Minimum salary"
              aria-invalid={salMinError ? true : undefined}
              aria-describedby={salMinError ? 'salary-min-error' : undefined}
              value={salMin}
              onChange={(e) => setSalMin(e.target.value)}
            />
            <Input
              type="number"
              min={0}
              placeholder="Max salary"
              aria-label="Maximum salary"
              aria-invalid={salMaxError ? true : undefined}
              aria-describedby={salMaxError ? 'salary-max-error' : undefined}
              value={salMax}
              onChange={(e) => setSalMax(e.target.value)}
            />
          </div>
          {salMinError && (
            <p id="salary-min-error" role="alert" className="text-danger m-0 text-sm">
              Minimum salary not applied. {salMinError}
            </p>
          )}
          {salMaxError && (
            <p id="salary-max-error" role="alert" className="text-danger m-0 text-sm">
              Maximum salary not applied. {salMaxError}
            </p>
          )}
        </div>
        {qs.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => navigate('')}>
            Clear filters
          </Button>
        )}
      </div>

      <section className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-fg-muted m-0 text-sm font-medium tabular-nums">
            {isLoading && !data
              ? 'Searching…'
              : data
                ? `${data.nbHits.toLocaleString('en-US')} ${data.nbHits === 1 ? 'job' : 'jobs'}`
                : ''}
          </p>
          {/* Visually-hidden twin of the count above: politely announces the
              result count to screen readers whenever results settle. */}
          <p role="status" aria-live="polite" className="sr-only">
            {data
              ? `${data.nbHits.toLocaleString('en-US')} ${data.nbHits === 1 ? 'job' : 'jobs'} found`
              : ''}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {qs.length > 0 && signedIn && <SaveSearchButton key={qs} query={qs} />}
            <label className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              Sort
              <span className="w-40 max-w-full">
                <Select
                  value={getp('sort')}
                  onChange={(e) => patch({ sort: e.target.value, page: '' })}
                >
                  <option value="">Relevance</option>
                  <option value="recent">Most recent</option>
                  <option value="salary">Highest salary</option>
                </Select>
              </span>
            </label>
          </div>
        </div>

        {isLoading && !data && <JobResultsSkeleton />}

        {isError && (
          <p className="rounded-card border border-danger/30 bg-danger-subtle px-4 py-3 text-danger">
            Search is unavailable right now. Try again shortly.
          </p>
        )}
        {data && data.hits.length === 0 && !isLoading && (
          <EmptyState
            icon={<SearchX />}
            title="No jobs match these filters"
            description="Try a broader keyword, widen the location radius, or clear a filter or two."
          />
        )}

        {data && data.hits.length > 0 && (
          <>
            <ul className="grid list-none grid-cols-1 gap-3 p-0">
              {data.hits.map((hit) => (
                <JobCard key={hit.objectID} hit={hit} />
              ))}
            </ul>
            {data.nbPages > 1 && (
              <nav className="mt-8 flex items-center justify-center gap-4" aria-label="Pagination">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 0}
                  onClick={() => patch({ page: page - 1 })}
                  icon={<ChevronLeft aria-hidden className="size-4" />}
                >
                  Prev
                </Button>
                <span className="text-fg-muted text-sm tabular-nums">
                  Page {page + 1} of {data.nbPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page >= data.nbPages - 1}
                  onClick={() => patch({ page: page + 1 })}
                  icon={<ChevronRight aria-hidden className="size-4" />}
                  iconPosition="end"
                >
                  Next
                </Button>
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function JobCard({ hit }: { hit: JobCardRecord }) {
  return (
    <li>
      <Link href={`/jobs/${hit.slug}`} className="block no-underline">
        <Card className="flex gap-4 p-5 transition-shadow hover:shadow-md">
          {hit.companyLogoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- remote logo, fixed small size
            <img
              src={hit.companyLogoUrl}
              alt=""
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-control object-cover"
            />
          ) : (
            <div
              className="size-12 shrink-0 rounded-control bg-surface-sunken"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {/* h2: the page h1 is "Search jobs"; card titles are the next level */}
            <h2 className="m-0 text-base font-semibold text-fg">{hit.title}</h2>
            {/* "3 days ago" is computed from the clock at render time, so the
                server's HTML and the browser's first render can straddle a day
                boundary; the text is a label, not state, so let it differ. */}
            <p className="m-0 text-sm text-fg-muted" suppressHydrationWarning>
              {hit.companyName}
              {hit.location ? ` · ${hit.location}` : ''}
              {hit.workMode === 'REMOTE'
                ? ' · Remote'
                : hit.workMode === 'HYBRID'
                  ? ' · Hybrid'
                  : ''}
              {hit.publishedAt ? ` · ${relativeDate(hit.publishedAt)}` : ''}
            </p>
            {(() => {
              const pay = formatSalary({
                min: hit.salaryMin,
                max: hit.salaryMax,
                currency: hit.salaryCurrency,
                period: hit.salaryPeriod,
              });
              return pay ? (
                <Badge tone="dark" className="mt-2">
                  {pay}
                </Badge>
              ) : null;
            })()}
            {hit.description ? (
              <p className="mt-1.5 mb-0 line-clamp-2 text-sm leading-snug text-fg-subtle">
                {hit.description.slice(0, 150)}
                {hit.description.length > 150 ? '…' : ''}
              </p>
            ) : null}
            {hit.skills?.length ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {hit.skills.slice(0, 5).map((s) => (
                  <Badge key={s} tone="neutral">
                    {s}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </Card>
      </Link>
    </li>
  );
}

function relativeDate(ms: number): string {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? '1 month ago' : `${months} months ago`;
}
