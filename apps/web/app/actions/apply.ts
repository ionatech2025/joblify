'use server';

import { updateTag } from 'next/cache';
import { z } from 'zod';
import { headers } from 'next/headers';
import { Prisma, type ApplicationStatus } from '@prisma/client';
import { requireRole, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { applyLimit } from '@/lib/ratelimit';
import { withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import { sendEmail, EMAIL_FROM, isEmailSuppressed } from '@/lib/email/resend';
import { applicationConfirm } from '@/lib/email/templates';
import { logger } from '@/lib/observability/logger';
import * as Sentry from '@sentry/nextjs';
import { checkBotId } from 'botid/server';
import { after } from 'next/server';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import { runResumeParse } from '@/workflows/resume-parse.workflow';
import { runMatchScore } from '@/workflows/match-score.workflow';
import { CLOSED_APPLICATION_STATUSES } from '@/lib/ui/status';
import { clientIp } from '@/lib/security/client-ip';
import { applicationsClosed } from '@/lib/jobs/deadline';

const ApplySchema = z.object({
  jobId: z.string().uuid(),
  jobSlug: z.string().min(1),
  resumeId: z.string().uuid(),
  // Form submission sends each line break as CRLF; the textarea's counter
  // counts one character, so the limit has to as well.
  coverLetter: z
    .string()
    .transform((s) => s.replaceAll('\r\n', '\n'))
    .pipe(z.string().max(5000))
    .optional(),
  acknowledgedDataUse: z.literal('on'),
});

const RESUME_GONE = 'That résumé is no longer available. Choose another.';
class ResumeGone extends Error {}

// 'already-applied' is a success: it is how a retry after a dropped
// connection learns the first attempt went through.
export type ApplyOutcome = 'submitted' | 'already-applied';

export async function submitApplication(formData: FormData): Promise<ActionResult<ApplyOutcome>> {
  // 1. BotID Pro on the apply funnel.
  const verdict = await checkBotId();
  if (verdict.isBot) return fail('Suspicious traffic. Please try again.');

  // 2. Auth.
  const user = await requireRole('JOB_SEEKER');

  // 3. Validate.
  const parsed = ApplySchema.safeParse({
    jobId: formData.get('jobId'),
    jobSlug: formData.get('jobSlug'),
    resumeId: formData.get('resumeId'),
    coverLetter: formData.get('coverLetter') || undefined,
    acknowledgedDataUse: formData.get('acknowledgedDataUse'),
  });
  if (!parsed.success) return fail('Invalid application data.');

  // 4. Ownership: resume must belong to this user.
  const resume = await db.resume.findFirst({
    where: { id: parsed.data.resumeId, userId: user.id, deletedAt: null },
    select: { id: true },
  });
  if (!resume) return fail(RESUME_GONE);

  // 5. Job must be live and, if it has a deadline, still open.
  const job = await db.jobPost.findFirst({
    where: { id: parsed.data.jobId, status: 'PUBLISHED', deletedAt: null },
    include: { company: { include: { companyProfile: true } } },
  });
  if (!job) return fail('Job not available for application.');

  // JOB_UC_08.1 Test 96: Applying to a post from an unverified company is denied.
  // Fails CLOSED: a company with no profile row is not a verified company. (The
  // check used to read `status && status !== 'VERIFIED'`, which a missing
  // profile slid straight past.)
  if (job.company.companyProfile?.verificationStatus !== 'VERIFIED') {
    return fail('Cannot apply to a job post from an unverified company.');
  }
  // A job whose owner has deleted their account is closed to new applications
  // even though the row lives on until the retention sweep removes it.
  if (job.company.deletedAt) return fail('Job not available for application.');

  if (applicationsClosed(job.applicationDeadline)) {
    return fail('The application deadline for this job has passed.');
  }

  // The UI already blocks re-applying, but check here too — the compound
  // unique constraint is the backstop, not the primary UX.
  const existing = await db.jobApplication.findUnique({
    where: { jobPostId_jobSeekerId: { jobPostId: job.id, jobSeekerId: user.id } },
    select: { id: true },
  });
  if (existing) return succeed('already-applied');

  // 6. Rate limit per user (20/day).
  const rl = await applyLimit(user.id);
  if (!rl.success) return fail('Daily application limit reached. Try again tomorrow.');

  // 7. Capture audit context.
  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  // 8. Insert + audit in a single tx.
  const application = await withAudit(
    { actorId: user.id, ip, ua },
    {
      action: 'APPLICATION_SUBMITTED',
      entity: 'job_application',
      after: (r) => ({ id: r.id, status: r.status }),
    },
    async (tx) => {
      const stillLive = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM resumes WHERE id = ${resume.id}::uuid AND "deletedAt" IS NULL FOR SHARE
      `;
      if (stillLive.length === 0) throw new ResumeGone();

      const app = await tx.jobApplication.create({
        data: {
          jobPostId: job.id,
          jobSeekerId: user.id,
          resumeId: resume.id,
          coverLetter: parsed.data.coverLetter ?? null,
          status: 'SUBMITTED',
        },
      });

      // JOB_UC_08.1 Test 95: Notification to company upon application
      await tx.notification.create({
        data: {
          userId: job.companyId,
          kind: 'NEW_APPLICANT',
          payload: {
            jobId: job.id,
            jobTitle: job.title,
            applicationId: app.id,
            message: `${user.firstName ?? 'A candidate'} applied for ${job.title}.`,
          },
        },
      });

      return app;
    },
  ).catch((err: unknown) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
    if (err instanceof ResumeGone) return 'resume-gone' as const;
    throw err;
  });
  if (application === 'resume-gone') return fail(RESUME_GONE);
  if (!application) return succeed('already-applied');

  // 9. Invalidate downstream caches.
  updateTag(tags.userApplications(user.id));
  updateTag(tags.jobApplicants(job.id));
  updateTag(tags.notifications(job.companyId));

  // 10 + 11. Off the response path, inside after(). A floating promise (the
  // old `resendSafe(...)`) can be dropped the moment the response is sent on
  // Fluid Compute — the confirmation email was best-effort in name and
  // intermittent in practice. Each step has its own try/catch so one failure
  // does not skip the next.
  after(async () => {
    // Email confirmation (best-effort — never blocks the apply path).
    try {
      if (!(await isEmailSuppressed(user.email))) {
        const { subject, text, html } = applicationConfirm({
          jobseekerName: user.firstName ?? user.email,
          jobTitle: job.title,
          companyName: job.company.companyProfile?.companyName ?? 'the team',
          applicationUrl: `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}/jobseeker/applications/${application.id}`,
        });
        await sendEmail({ from: EMAIL_FROM, to: user.email, subject, text, html });
      }
    } catch (err) {
      logger.warn({ err }, 'email send failed (non-blocking)');
      Sentry.captureException(err);
    }

    // Ensure the resume is parsed/embedded, then score it against this job.
    try {
      await runResumeParse({ resumeId: resume.id });
    } catch (err) {
      logger.warn({ err, resumeId: resume.id }, 'resume-parse failed (post-apply)');
      Sentry.captureException(err, { tags: { resumeId: resume.id, userId: user.id } });
    }
    try {
      await runMatchScore({ jobPostId: job.id, jobSeekerId: user.id, resumeId: resume.id });
    } catch (err) {
      logger.warn({ err, jobId: job.id, userId: user.id }, 'match-score failed (post-apply)');
      Sentry.captureException(err, { tags: { jobId: job.id, userId: user.id } });
    }
  });

  logger.info(
    { applicationId: application.id, userId: user.id, jobId: job.id },
    'application submitted',
  );
  return succeed('submitted');
}

class ApplicationMovedError extends Error {}

const WITHDRAWAL_MOVED =
  'This application changed before your withdrawal was saved, so nothing was changed. Refresh to see its current status.';

// `seenStatus` is the status on the candidate's screen. The list does not
// poll, so the database can hold an offer the candidate has not seen yet.
export async function withdrawApplication(
  applicationId: string,
  seenStatus: ApplicationStatus,
): Promise<ActionResult> {
  const user = await requireRole('JOB_SEEKER');

  const application = await db.jobApplication.findFirst({
    where: { id: applicationId, jobSeekerId: user.id },
    include: { jobPost: { select: { id: true, title: true, companyId: true } } },
  });
  if (!application) throw new AuthError('FORBIDDEN');
  if (application.status !== seenStatus) {
    updateTag(tags.userApplications(user.id));
    return fail(WITHDRAWAL_MOVED);
  }
  if (CLOSED_APPLICATION_STATUSES.includes(application.status)) {
    return fail('Cannot withdraw an already closed application.');
  }

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  try {
    await withAudit(
      { actorId: user.id, ip, ua },
      {
        action: 'APPLICATION_STATUS_CHANGED',
        entity: 'job_application',
        entityId: applicationId,
        before: { status: application.status },
        after: () => ({ status: 'WITHDRAWN' }),
      },
      async (tx) => {
        // A recruiter's decision that lands after the read above must not be
        // overwritten by the withdrawal either.
        const { count } = await tx.jobApplication.updateMany({
          where: { id: applicationId, status: seenStatus },
          data: { status: 'WITHDRAWN' },
        });
        if (count === 0) throw new ApplicationMovedError();
        await tx.chatParticipant.deleteMany({
          where: { userId: user.id, chatArea: { jobPostId: application.jobPost.id } },
        });
        await tx.notification.create({
          data: {
            userId: application.jobPost.companyId,
            kind: 'APPLICATION_STATUS_CHANGED',
            payload: {
              applicationId,
              jobTitle: application.jobPost.title,
              status: 'WITHDRAWN',
              message: `${user.firstName ?? 'An applicant'} withdrew their application for ${application.jobPost.title}.`,
            },
          },
        });
      },
    );
  } catch (err) {
    if (!(err instanceof ApplicationMovedError)) throw err;
    updateTag(tags.userApplications(user.id));
    return fail(WITHDRAWAL_MOVED);
  }

  updateTag(tags.userApplications(user.id));
  updateTag(tags.jobApplicants(application.jobPost.id));
  updateTag(tags.notifications(application.jobPost.companyId));

  logger.info({ applicationId, userId: user.id }, 'application withdrawn');
  return succeed();
}
