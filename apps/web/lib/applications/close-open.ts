import type { Prisma } from '@prisma/client';
import { CLOSED_APPLICATION_STATUSES } from '@/lib/ui/status';

// Nobody can move a deleted or removed job's applicants again, so the open ones
// close as Not selected instead of waiting at Interview or Offer forever.
// Returns exactly the rows it closed, so only those candidates are told.
//
// Every application of a live account is locked first, in the order lockForSend
// takes them: an update in scan order deadlocked with a message to everyone, a
// hired candidate's row is not updated but must still hold off their chat, and
// a rejected one may be moving back to Shortlisted. A deleted account's rows are
// neither locked nor closed: nobody can reach that candidate, and the nightly
// retention run deletes those rows in its own order.
export async function closeOpenApplications(tx: Prisma.TransactionClient, jobPostId: string) {
  await tx.$queryRaw`
    SELECT id FROM job_applications
     WHERE "jobPostId" = ${jobPostId}::uuid
       AND "jobSeekerId" IN (SELECT id FROM users WHERE "deletedAt" IS NULL)
     ORDER BY id
       FOR NO KEY UPDATE`;
  return tx.jobApplication.updateManyAndReturn({
    where: {
      jobPostId,
      status: { notIn: CLOSED_APPLICATION_STATUSES },
      jobSeeker: { deletedAt: null },
    },
    data: { status: 'REJECTED' },
    select: { id: true, jobSeekerId: true },
  });
}
