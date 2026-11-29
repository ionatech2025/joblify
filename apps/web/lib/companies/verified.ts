import type { Prisma } from '@prisma/client';

export class NotVerified extends Error {}

// A verification read before the write lets a revocation commit in between.
// The share lock makes this transaction wait for a revocation that already
// holds the row (and then read REJECTED), or makes the revocation wait for
// this write, after which it takes the company's jobs down with the rest.
export async function lockVerified(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ verificationStatus: string }[]>`
    SELECT "verificationStatus"::text AS "verificationStatus"
      FROM company_profiles
     WHERE "userId" = ${userId}::uuid
       FOR SHARE`;
  if (rows[0]?.verificationStatus !== 'VERIFIED') throw new NotVerified();
}
