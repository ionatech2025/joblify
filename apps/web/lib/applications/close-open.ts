import type { Prisma } from '@prisma/client';
import { CLOSED_APPLICATION_STATUSES } from '@/lib/ui/status';

// Nobody can move a deleted or removed job's applicants again, so the open ones
// close as Not selected instead of waiting at Interview or Offer forever.
// Returns exactly the rows it closed, so only those candidates are told.
//
// Every application that can hold a chat open is locked first, in the order
// lockForSend takes them: an update in scan order deadlocked with a message to
// everyone, and a hired candidate's row is not updated but must still hold off
// their chat. Rejected and withdrawn rows are left alone: their chats are
// closed already, and retention deletes them at night in its own order.
export async function closeOpenApplications(tx: Prisma.TransactionClient, jobPostId: string) {
  await tx.$queryRaw`
    SELECT id FROM job_applications
     WHERE "jobPostId" = ${jobPostId}::uuid
       AND status NOT IN ('REJECTED', 'WITHDRAWN')
     ORDER BY id
       FOR NO KEY UPDATE`;
  return tx.jobApplication.updateManyAndReturn({
    where: { jobPostId, status: { notIn: CLOSED_APPLICATION_STATUSES } },
    data: { status: 'REJECTED' },
    select: { id: true, jobSeekerId: true },
  });
}
