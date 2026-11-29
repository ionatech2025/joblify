import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { ConsoleWidth } from '@/app/components/console/shell';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { VerificationQueue } from './verification-queue';
import { JobReportsQueue } from './job-reports';
import { VerifiedCompanies } from './verified-companies';

export const metadata = { title: 'Admin' };

const VERIFICATION_HEADING = 'verification-queue-heading';
const REPORTS_HEADING = 'job-reports-heading';
const VERIFIED_HEADING = 'verified-companies-heading';
const VERIFIED_SHOWN = 50;

export default async function AdminPage() {
  await requireRole('ADMIN');

  const [pending, verified, reports, jobSeekerCount, companyCount, publishedJobCount] =
    await Promise.all([
      db.companyProfile.findMany({
        where: { verificationStatus: 'PENDING' },
        // Oldest first, so a ceiling here trims the newest arrivals rather than
        // the ones that have been waiting longest.
        orderBy: { createdAt: 'asc' },
        take: 100,
        select: {
          id: true,
          companyName: true,
          industry: true,
          companySize: true,
          description: true,
          website: true,
          address: true,
          contactPersonName: true,
          contactPersonPosition: true,
          createdAt: true,
          updatedAt: true,
          rejectionReason: true,
          user: { select: { phone: true } },
        },
      }),
      // shortcut: only the most recently verified are listed (a scam tends to
      // surface soon after verification, and an older one through a report);
      // add a name search when there are more verified companies than this.
      db.companyProfile.findMany({
        where: { verificationStatus: 'VERIFIED' },
        orderBy: { reviewedAt: { sort: 'desc', nulls: 'last' } },
        take: VERIFIED_SHOWN,
        select: {
          id: true,
          companyName: true,
          slug: true,
          updatedAt: true,
          reviewedAt: true,
          user: {
            select: {
              _count: {
                select: { jobsPosted: { where: { status: 'PUBLISHED', deletedAt: null } } },
              },
            },
          },
        },
      }),
      db.jobReport.findMany({
        where: { status: 'OPEN' },
        orderBy: { createdAt: 'asc' },
        take: 100,
        select: {
          id: true,
          reason: true,
          details: true,
          createdAt: true,
          jobPost: {
            select: {
              title: true,
              slug: true,
              company: {
                select: {
                  companyProfile: { select: { companyName: true, verificationStatus: true } },
                },
              },
            },
          },
        },
      }),
      db.user.count({ where: { userType: 'JOB_SEEKER', deletedAt: null } }),
      db.user.count({ where: { userType: 'COMPANY', deletedAt: null } }),
      db.jobPost.count({ where: { status: 'PUBLISHED', deletedAt: null } }),
    ]);

  return (
    <main>
      <ControlPanel
        breadcrumb={<Breadcrumb items={[{ label: 'Company verification' }]} />}
        // Platform totals as control-panel context rather than a stat card
        // above the queue: they are reference figures, not the work on the page.
        pager={
          <dl className="text-fg-muted m-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
            <Metric label="Jobseekers" value={jobSeekerCount} />
            <Metric label="Companies" value={companyCount} />
            <Metric label="Published jobs" value={publishedJobCount} />
          </dl>
        }
      />
      <ConsoleWidth className="max-w-6xl py-3">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <div>
            <h2
              id={VERIFICATION_HEADING}
              tabIndex={-1}
              className="text-fg text-[14px] font-semibold"
            >
              Pending company verifications
            </h2>
            <p className="text-fg-muted text-[12px]">
              Unverified companies don&apos;t appear in the public directory or job search.
            </p>
          </div>
          <span className="text-fg-muted text-[12px] font-semibold tabular-nums">
            {pending.length} pending
          </span>
        </div>
        <VerificationQueue
          headingId={VERIFICATION_HEADING}
          initial={pending.map(({ user, createdAt, updatedAt, ...p }) => ({
            ...p,
            phone: user.phone,
            createdAt: createdAt.toISOString(),
            updatedAt: updatedAt.toISOString(),
          }))}
        />

        <div className="mt-6 mb-2 flex items-baseline justify-between gap-2">
          <h2 id={REPORTS_HEADING} tabIndex={-1} className="text-fg text-[14px] font-semibold">
            Reported job postings
          </h2>
          <span className="text-fg-muted text-[12px] font-semibold tabular-nums">
            {reports.length} open
          </span>
        </div>
        <JobReportsQueue
          headingId={REPORTS_HEADING}
          initial={reports.map((r) => ({
            id: r.id,
            reason: r.reason,
            details: r.details,
            createdAt: r.createdAt.toISOString(),
            jobTitle: r.jobPost.title,
            jobSlug: r.jobPost.slug,
            companyName: r.jobPost.company.companyProfile?.companyName ?? 'Company',
            companyVerified: r.jobPost.company.companyProfile?.verificationStatus === 'VERIFIED',
          }))}
        />

        <div className="mt-6 mb-2">
          <h2 id={VERIFIED_HEADING} tabIndex={-1} className="text-fg text-[14px] font-semibold">
            Verified companies
          </h2>
          <p className="text-fg-muted text-[12px]">
            The {VERIFIED_SHOWN} most recently verified. Revoking one takes down its published jobs,
            warns their applicants and closes its chats.
          </p>
        </div>
        <VerifiedCompanies
          headingId={VERIFIED_HEADING}
          initial={verified.map(({ user, updatedAt, reviewedAt, ...c }) => ({
            ...c,
            updatedAt: updatedAt.toISOString(),
            reviewedAt: reviewedAt?.toISOString() ?? null,
            liveJobs: user._count.jobsPosted,
          }))}
        />
      </ConsoleWidth>
    </main>
  );
}

// A <dl> only permits dt/dd/div as children, so the pair is wrapped in a div.
// dt comes first in the DOM (a term precedes its description); order-first
// keeps the figure visually ahead of its label.
function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="inline-flex items-baseline gap-1">
      <dt>{label}</dt>
      <dd className="text-fg order-first m-0 font-semibold tabular-nums">
        {value.toLocaleString('en-US')}
      </dd>
    </div>
  );
}
