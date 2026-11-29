import type { Prisma } from '@prisma/client';
import { CLOSED_APPLICATION_STATUSES } from '@/lib/ui/status';

// Nobody can move a deleted or removed job's applicants again, so the open ones
// close as Not selected instead of waiting at Interview or Offer forever.
// Returns exactly the rows it closed, so only those candidates are told.
export function closeOpenApplications(tx: Prisma.TransactionClient, jobPostId: string) {
  return tx.jobApplication.updateManyAndReturn({
    where: { jobPostId, status: { notIn: CLOSED_APPLICATION_STATUSES } },
    data: { status: 'REJECTED' },
    select: { id: true, jobSeekerId: true },
  });
}
