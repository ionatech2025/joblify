import { clerkClient } from '@clerk/nextjs/server';
import type { User } from '@prisma/client';
import { db } from '@/lib/db';
import { logger } from '@/lib/observability/logger';

/**
 * Relinks a person's existing row to their new Clerk user ID after they sign
 * up again in another Clerk instance (dev to production gives everyone a new
 * ID). Their old active row still holds the email, and the partial unique
 * index on active emails would otherwise refuse every new row for them.
 *
 * Claims only before CLERK_ORPHAN_CLAIM_UNTIL (an ISO date-time), when the
 * email is verified and the row's Clerk ID no longer exists in this instance.
 * Returns the claimed row, or null.
 */
export async function claimOrphanedUser(input: {
  clerkUserId: string;
  email: string;
  emailVerified: boolean;
}): Promise<User | null> {
  // Previews share production's database but sign in on the dev instance, so
  // only Production sets the window, and the claim ends when it passes.
  // A secret key that is not live shuts it: that is not the production instance.
  const until = process.env.CLERK_ORPHAN_CLAIM_UNTIL ?? '';
  const windowOpen =
    /^\d{4}-\d{2}-\d{2}T/.test(until) &&
    Date.parse(until) > Date.now() &&
    (process.env.CLERK_SECRET_KEY ?? '').startsWith('sk_live_');
  if (!windowOpen || !input.emailVerified) return null;

  const row = await db.user.findFirst({
    where: { email: input.email, deletedAt: null, NOT: { clerkUserId: input.clerkUserId } },
    select: { id: true, clerkUserId: true },
  });
  if (!row) return null;

  try {
    await (await clerkClient()).users.getUser(row.clerkUserId);
    // The old account is alive here (an email change the webhook missed, say):
    // the row is still that account's, not this one's.
    return null;
  } catch (err) {
    // A gateway page or an unknown route is a 404 too; only Clerk's
    // resource_not_found says the old account is gone.
    const e = err as { status?: unknown; errors?: { code?: unknown }[] } | null;
    if (e?.status !== 404 || !e.errors?.some((x) => x.code === 'resource_not_found')) {
      logger.error({ err, userId: row.id }, 'orphaned user claim: clerk lookup failed');
      return null;
    }
  }

  // Sign-in and the webhook can claim the same row at once; matching on the
  // old ID lets only one write land, and either caller then reads the row.
  const { count } = await db.user.updateMany({
    where: { id: row.id, clerkUserId: row.clerkUserId, deletedAt: null },
    data: { clerkUserId: input.clerkUserId },
  });
  if (count === 1) {
    logger.warn(
      { userId: row.id, oldClerkUserId: row.clerkUserId, newClerkUserId: input.clerkUserId },
      'orphaned user claimed by a new clerk id',
    );
  }
  return db.user.findUnique({ where: { clerkUserId: input.clerkUserId } });
}
