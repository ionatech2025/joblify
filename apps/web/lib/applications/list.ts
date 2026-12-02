import type { ApplicationStatus } from '@prisma/client';
import { db } from '@/lib/db';
import { APPLICATIONS_PAGE_CAP } from '@/lib/query/client';
import type { ApplicationListItem } from '@/lib/query/applications';
import { APPLICATION_STATUS_LABEL } from '@/lib/ui/status';

/** A `?status=` value as a status, or null when it names none. */
export function parseStatusFilter(value: unknown): ApplicationStatus | null {
  return typeof value === 'string' && Object.hasOwn(APPLICATION_STATUS_LABEL, value)
    ? (value as ApplicationStatus)
    : null;
}

/**
 * One candidate's newest applications, for the list page and the route that
 * refetches it. The status filter runs in the query, so an interview older
 * than the newest APPLICATIONS_PAGE_CAP is still found by filtering.
 */
export async function listApplications(
  jobSeekerId: string,
  status: ApplicationStatus | null,
): Promise<ApplicationListItem[]> {
  const rows = await db.jobApplication.findMany({
    where: { jobSeekerId, status: status ?? undefined },
    orderBy: { appliedAt: 'desc' },
    take: APPLICATIONS_PAGE_CAP,
    select: {
      id: true,
      jobPostId: true,
      status: true,
      appliedAt: true,
      matchScore: true,
      jobPost: {
        select: {
          title: true,
          company: { select: { companyProfile: { select: { companyName: true } } } },
        },
      },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    jobPostId: r.jobPostId,
    jobTitle: r.jobPost.title,
    companyName: r.jobPost.company.companyProfile?.companyName ?? 'Company',
    status: r.status,
    appliedAt: r.appliedAt.toISOString(),
    matchScore: r.matchScore,
  }));
}
