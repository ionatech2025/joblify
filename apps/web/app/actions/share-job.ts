'use server';

import { headers } from 'next/headers';
import { updateTag } from 'next/cache';
import { z } from 'zod';
import { requireRole, assertPlan, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import { shareJobLimit } from '@/lib/ratelimit';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import { clientIp } from '@/lib/security/client-ip';

// FormData adapter for the jobseeker-directory share form (job picked from a
// <select>, seeker id bound).
export async function shareJobFromForm(jobSeekerUserId: string, formData: FormData): Promise<void> {
  const jobPostId = z.string().uuid().parse(formData.get('jobPostId'));
  await shareJobWithJobseeker(jobPostId, jobSeekerUserId);
}

// Flowchart: "share job post link to job seekers of interest". Sends the
// seeker an in-app notification that links to the public job page.
// JOB_UC_14.0: sharing a job post is a premium outreach action. The seeker
// cannot mute a company, so a share goes only to a public profile or a
// subscriber, once per job, within a daily limit.
export async function shareJobWithJobseeker(
  jobPostId: string,
  jobSeekerUserId: string,
): Promise<ActionResult> {
  const user = await requireRole('COMPANY');
  assertPlan(user, 'PRO');

  const rl = await shareJobLimit(user.id);
  if (!rl.success) return fail('Daily share limit reached. Try again tomorrow.');

  const job = await db.jobPost.findFirst({
    where: { id: jobPostId, companyId: user.id, status: 'PUBLISHED', deletedAt: null },
    select: { id: true, slug: true, title: true },
  });
  if (!job) throw new AuthError('FORBIDDEN');

  const seeker = await db.user.findFirst({
    where: { id: jobSeekerUserId, userType: 'JOB_SEEKER', deletedAt: null },
    select: { id: true, jobSeekerProfile: { select: { visibility: true } } },
  });
  if (!seeker) return fail('Job seeker not found.');

  const profile = await db.companyProfile.findUnique({
    where: { userId: user.id },
    select: { companyName: true, verificationStatus: true },
  });
  if (profile?.verificationStatus && profile.verificationStatus !== 'VERIFIED') {
    return fail('Only verified companies can share jobs.');
  }

  const reachable =
    seeker.jobSeekerProfile?.visibility === 'PUBLIC' ||
    (await db.companySubscription.findFirst({
      where: { companyId: user.id, jobSeekerId: seeker.id },
      select: { id: true },
    }));
  if (!reachable) {
    return fail(
      'You can share jobs only with job seekers who have a public profile or subscribe to you.',
    );
  }

  // shortcut: two shares racing past this check can both notify; the button
  // locks while pending. A unique key would need its own table.
  const alreadyShared = await db.notification.findFirst({
    where: {
      userId: seeker.id,
      kind: 'JOB_SHARED',
      payload: { path: ['jobPostId'], equals: job.id },
    },
    select: { id: true },
  });
  if (alreadyShared) return fail('You already shared this job with this job seeker.');

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  await withAudit(
    { actorId: user.id, ip, ua },
    {
      action: 'JOB_SHARED',
      entity: 'job_post',
      entityId: job.id,
      after: () => ({ jobSeekerId: seeker.id }),
    },
    (tx) =>
      tx.notification.create({
        data: {
          userId: seeker.id,
          kind: 'JOB_SHARED',
          payload: {
            jobPostId: job.id,
            jobSlug: job.slug,
            message: `${profile?.companyName ?? 'A company'} shared a job with you: ${job.title}.`,
          },
        },
      }),
  );

  updateTag(tags.notifications(seeker.id));
  return succeed();
}
