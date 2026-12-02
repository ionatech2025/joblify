import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { ConsoleWidth } from '@/app/components/console/shell';
import { Badge } from '@/app/components/ui/badge';
import { TimeStamp } from '@/app/components/ui/timestamp';
import {
  applicationStatusLabel,
  applicationStatusTone,
  CLOSED_APPLICATION_STATUSES,
} from '@/lib/ui/status';
import { WithdrawButton } from './withdraw-button';

export const metadata = { title: 'Application' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS_HEADING = 'application-status';

const sectionHeading =
  'border-border text-fg-muted mb-2 border-b pb-1.5 text-[12px] font-semibold tracking-wider uppercase';

/**
 * One application as its candidate sent it, and where it stands. The job is
 * read as it is in the database, so a closed, archived or deleted job still
 * shows what was applied for; its public page 404s by then.
 */
export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole('JOB_SEEKER');
  const { id } = await params;
  // The column is a uuid: anything else would make Postgres throw, not miss.
  if (!UUID.test(id)) notFound();

  const application = await db.jobApplication.findFirst({
    where: { id, jobSeekerId: user.id },
    select: {
      id: true,
      status: true,
      appliedAt: true,
      coverLetter: true,
      resume: { select: { id: true, title: true, deletedAt: true } },
      jobPost: {
        select: {
          slug: true,
          title: true,
          description: true,
          location: true,
          status: true,
          deletedAt: true,
          company: {
            select: { deletedAt: true, companyProfile: { select: { companyName: true } } },
          },
        },
      },
    },
  });
  if (!application) notFound();

  const { jobPost: job, resume } = application;
  const companyName = job.company.companyProfile?.companyName ?? 'Company';
  // The same rule as the public job page (getJobBySlug), so the link never 404s.
  const listed = job.status === 'PUBLISHED' && !job.deletedAt && !job.company.deletedAt;
  const open = !CLOSED_APPLICATION_STATUSES.includes(application.status);

  return (
    <main>
      <ControlPanel
        breadcrumb={
          <Breadcrumb
            items={[
              { label: 'Applications', href: '/jobseeker/applications' },
              { label: job.title },
            ]}
          />
        }
      />
      <ConsoleWidth className="grid max-w-6xl grid-cols-1 items-start gap-4 py-3 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-fg-muted m-0 text-[13px]">
            {companyName}
            {job.location ? ` · ${job.location}` : null}
          </p>
          {listed ? null : (
            <p className="rounded-card bg-surface-sunken text-fg border-border m-0 border px-2.5 py-1.5 text-[13px]">
              This job is no longer listed on Joblify. Its details stay here for your records.
            </p>
          )}

          <section className="o-sheet px-4 py-3">
            <h2 className={sectionHeading}>Your cover letter</h2>
            {application.coverLetter ? (
              <p className="text-fg m-0 text-[14px] leading-relaxed whitespace-pre-wrap">
                {application.coverLetter}
              </p>
            ) : (
              <p className="text-fg-muted m-0 text-[13px]">You did not include a cover letter.</p>
            )}
          </section>

          <section className="o-sheet px-4 py-3">
            <h2 className={sectionHeading}>Job description</h2>
            <p className="text-fg m-0 text-[14px] leading-relaxed whitespace-pre-wrap">
              {job.description}
            </p>
          </section>
        </div>

        <aside className="o-sheet flex flex-col gap-4 p-3.5">
          <section>
            <h2 id={STATUS_HEADING} tabIndex={-1} className={sectionHeading}>
              Status
            </h2>
            <Badge tone={applicationStatusTone(application.status)}>
              {applicationStatusLabel(application.status)}
            </Badge>
            <p className="text-fg-muted mt-2 mb-0 text-[13px]">
              Applied <TimeStamp value={application.appliedAt} />
            </p>
            {open && (
              <WithdrawButton
                userId={user.id}
                application={{
                  id: application.id,
                  status: application.status,
                  jobTitle: job.title,
                }}
                focusAfterId={STATUS_HEADING}
              />
            )}
          </section>

          <section>
            <h2 className={sectionHeading}>Résumé sent</h2>
            {resume.deletedAt ? (
              <p className="text-fg-muted m-0 text-[13px]">
                {resume.title}. You deleted this résumé, so it can no longer be downloaded.
              </p>
            ) : (
              <a
                href={`/api/v1/resumes/${resume.id}/file`}
                className="text-brand text-[13px] no-underline hover:underline"
              >
                Download {resume.title}
              </a>
            )}
          </section>

          {listed && (
            <Link
              href={`/jobs/${job.slug}`}
              className="text-brand text-[13px] no-underline hover:underline"
            >
              View the job posting
            </Link>
          )}
        </aside>
      </ConsoleWidth>
    </main>
  );
}
