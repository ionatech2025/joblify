import { Suspense } from 'react';
import Link from 'next/link';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { ApplicationsList } from './applications-list';
import { RecentlyViewed } from '../recently-viewed';
import { listApplications, parseStatusFilter } from '@/lib/applications/list';
import { ConsoleWidth } from '@/app/components/console/shell';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { FacetChips, type Facet } from '@/app/components/console/search-view';
import { FilterMenu } from '@/app/components/console/filter-menu';
import { makeHref } from '@/lib/ui/list-params';
import { APPLICATION_STAGES, applicationStatusLabel } from '@/lib/ui/status';

export const metadata = { title: 'My applications' };

const PATH = '/jobseeker/applications';

export default async function JobseekerApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireRole('JOB_SEEKER');
  const emailPaused = Boolean(user.emailSuppressedAt);
  const sp = await searchParams;
  const href = makeHref(PATH, sp);
  const status = parseStatusFilter(sp.status);

  // JOB_UC_09.0: real-time application tracking is a premium feature. Every
  // account defaults to PRO today, so this renders the list for everyone —
  // the banner only appears once a FREE tier actually exists.
  if (user.plan !== 'PRO') {
    return (
      <main>
        <ControlPanel breadcrumb={<Breadcrumb items={[{ label: 'Applications' }]} />} />
        <ConsoleWidth className="max-w-3xl py-3">
          <div className="o-sheet bg-brand-subtle px-4 py-5 text-center">
            <p className="text-fg m-0 font-semibold">Track your applications with Pro</p>
            <p className="text-fg-muted mt-1 mb-0 text-[13px]">
              See real-time status — viewed, shortlisted, interview, and outcome — for every job
              you&apos;ve applied to.
            </p>
          </div>
        </ConsoleWidth>
      </main>
    );
  }

  const [initialData, byStatus] = await Promise.all([
    listApplications(user.id, status),
    // Over the whole history, not the loaded page: the menu offers an older
    // interview too, and the list can say "50 of 137" rather than truncating
    // at the cap with nothing on screen admitting it.
    db.jobApplication.groupBy({
      by: ['status'],
      where: { jobSeekerId: user.id },
      _count: { _all: true },
    }),
  ]);
  const counts = new Map(byStatus.map((g) => [g.status, g._count._all]));
  const total = status
    ? (counts.get(status) ?? 0)
    : byStatus.reduce((n, g) => n + g._count._all, 0);

  const facets: Facet[] = status
    ? [
        {
          group: 'Status',
          label: applicationStatusLabel(status),
          removeHref: href({ status: null }),
        },
      ]
    : [];

  return (
    <main>
      <ControlPanel
        breadcrumb={<Breadcrumb items={[{ label: 'Applications' }]} />}
        search={
          <>
            <FilterMenu
              label="Status"
              icon="Filter"
              activeCount={status ? 1 : 0}
              groups={[
                {
                  items: APPLICATION_STAGES.filter((s) => (counts.get(s.status) ?? 0) > 0).map(
                    (s) => ({
                      label: `${applicationStatusLabel(s.status)} (${counts.get(s.status)})`,
                      href: href({ status: status === s.status ? null : s.status }),
                      active: status === s.status,
                    }),
                  ),
                },
              ]}
            />
            <FacetChips facets={facets} clearHref={href({ status: null })} />
          </>
        }
        actions={
          <Link
            href="/jobs"
            className="border-border text-fg-muted hover:bg-surface-sunken hover:text-fg rounded-control border px-2.5 py-1 text-[13px] no-underline transition-colors"
          >
            Find a role
          </Link>
        }
      />
      <ConsoleWidth className="max-w-6xl py-3">
        {emailPaused && (
          <p className="rounded-card bg-danger-subtle text-danger border-danger/25 mb-2 border px-2.5 py-1.5 text-[13px]">
            Email to {user.email} bounced, so interview, offer and status emails are paused. Change
            your email address under Manage account in the account menu at the top right, and they
            start again. Status changes still show in the list below.
          </p>
        )}
        {sp.just_applied && (
          <p
            role="status"
            className="rounded-card bg-success-subtle text-success-subtle-fg border-success/25 mb-2 border px-2.5 py-1.5 text-[13px]"
          >
            {emailPaused
              ? 'Application submitted.'
              : 'Application submitted — you’ll get an email when the team updates the status.'}
          </p>
        )}
        {sp.already_applied && (
          <p
            role="status"
            className="rounded-card bg-surface-sunken text-fg border-border mb-2 border px-2.5 py-1.5 text-[13px]"
          >
            You already applied to that job. Its status is in the list below.
          </p>
        )}
        <ApplicationsList
          userId={user.id}
          status={status}
          initialData={initialData}
          total={total}
        />
        <Suspense fallback={null}>
          <RecentlyViewed userId={user.id} />
        </Suspense>
      </ConsoleWidth>
    </main>
  );
}
