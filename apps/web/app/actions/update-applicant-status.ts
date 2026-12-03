'use server';

import { headers } from 'next/headers';
import { updateTag } from 'next/cache';
import { after } from 'next/server';
import type { ApplicationStatus } from '@prisma/client';
import { requireRole, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import * as Sentry from '@sentry/nextjs';
import { sendEmail, EMAIL_FROM, isEmailSuppressed } from '@/lib/email/resend';
import { notSelected, statusChange } from '@/lib/email/templates';
import { logger } from '@/lib/observability/logger';
import { clientIp } from '@/lib/security/client-ip';
import {
  CHAT_JOIN_STATUSES,
  checkRecruiterTransition,
  emailsCandidate,
} from '@/lib/applications/transitions';
import { APPLICATION_STATUS_LABEL } from '@/lib/ui/status';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import { lockVerified, NotVerified } from '@/lib/companies/verified';
import { chatOpenedNotice, ensureThread } from '@/lib/chat/thread';

class StatusMovedError extends Error {}
class JobDeletedError extends Error {}

const JOB_DELETED = 'This job was deleted, so its applications can no longer change.';
const STATUS_MOVED =
  'This application changed before your update was saved, so nothing was changed. The board now shows its current status.';

// `seenStatus` is the stage on the recruiter's board, which can be stale: a
// colleague may have rejected the candidate since it loaded.
export async function updateApplicantStatus(
  applicationId: string,
  status: ApplicationStatus,
  seenStatus: ApplicationStatus,
): Promise<ActionResult> {
  const user = await requireRole('COMPANY');

  // Tenancy: applicant must belong to one of this company's jobs.
  const application = await db.jobApplication.findFirst({
    where: { id: applicationId, jobPost: { companyId: user.id } },
    include: {
      jobPost: { include: { company: { include: { companyProfile: true } } } },
      jobSeeker: true,
    },
  });
  if (!application) throw new AuthError('FORBIDDEN');
  if (application.jobSeeker.deletedAt) {
    return fail('This candidate deleted their account, so their application can no longer change.');
  }
  if (application.jobPost.deletedAt) {
    return fail(JOB_DELETED);
  }

  const previousStatus = application.status;
  if (previousStatus !== seenStatus) {
    updateTag(tags.jobApplicants(application.jobPostId));
    return fail(STATUS_MOVED);
  }
  if (previousStatus === status) return succeed();

  // Expected failure → RETURNED (a thrown message is redacted in production).
  const transition = checkRecruiterTransition(previousStatus, status);
  if (!transition.ok) return fail(transition.reason);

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
        before: { status: previousStatus },
        after: () => ({ status }),
      },
      async (tx) => {
        // A revoked company keeps its archived pipelines for an appeal, but
        // must not reach the candidates in them.
        await lockVerified(tx, user.id);
        const { count } = await tx.jobApplication.updateMany({
          where: {
            id: applicationId,
            status: previousStatus,
            jobSeeker: { deletedAt: null },
            jobPost: { deletedAt: null },
          },
          data: { status },
        });
        if (count === 0) throw new StatusMovedError();
        // The update may have waited on a job removal that locked this row, and
        // its filter read the job before that removal committed. Read it again.
        const job = await tx.jobPost.findUniqueOrThrow({
          where: { id: application.jobPostId },
          select: { deletedAt: true },
        });
        if (job.deletedAt) throw new JobDeletedError();
        await tx.notification.create({
          data: {
            userId: application.jobSeekerId,
            kind: 'APPLICATION_STATUS_CHANGED',
            payload: {
              applicationId,
              jobTitle: application.jobPost.title,
              companyName: application.jobPost.company.companyProfile?.companyName ?? 'Company',
              status,
              message: `Your application status changed to ${APPLICATION_STATUS_LABEL[status]}.`,
            },
          },
        });

        // A shortlisted-or-beyond applicant gets a private thread in the job's
        // chat area (if the company opened one) so the team can orient them and
        // share interview details there. Leaving those stages needs no write:
        // closedReason() closes the thread from the status. JOB_UC_12.0: the
        // thread is premium, the status change is not, so a non-PRO company
        // skips it rather than failing the update.
        if (CHAT_JOIN_STATUSES.includes(status) && user.plan === 'PRO') {
          const area = await tx.chatArea.findUnique({
            where: { jobPostId: application.jobPostId },
            select: { id: true, title: true },
          });
          if (area) {
            const t = await ensureThread(tx, area.id, application.jobSeekerId);
            if (t.ok && t.created) {
              await tx.notification.create({
                data: chatOpenedNotice(
                  application.jobSeekerId,
                  t.thread,
                  application.jobPost.company.companyProfile?.companyName ?? 'The employer',
                  area.title,
                ),
              });
            }
          }
        }
      },
    );
  } catch (err) {
    if (err instanceof NotVerified) {
      return fail('Your company is no longer verified, so you cannot move applicants.');
    }
    if (!(err instanceof StatusMovedError || err instanceof JobDeletedError)) throw err;
    updateTag(tags.jobApplicants(application.jobPostId));
    return fail(err instanceof JobDeletedError ? JOB_DELETED : STATUS_MOVED);
  }

  updateTag(tags.userApplications(application.jobSeekerId));
  updateTag(tags.notifications(application.jobSeekerId));
  updateTag(tags.jobApplicants(application.jobPostId));

  // Email notification (best-effort), run inside after(): a floating promise
  // can be dropped the moment the response is sent on Fluid Compute.
  if (emailsCandidate(previousStatus, status)) {
    const changedAt = Date.now();
    after(async () => {
      try {
        await sendStatusEmail(application, status, changedAt);
      } catch (err) {
        logger.warn({ err, applicationId }, 'status email send failed (non-blocking)');
        Sentry.captureException(err, { tags: { applicationId } });
      }
    });
  }

  return succeed();
}

async function sendStatusEmail(
  application: {
    id: string;
    jobSeeker: { email: string; firstName: string | null };
    jobPost: { title: string; company: { companyProfile: { companyName: string } | null } };
  },
  status: ApplicationStatus,
  changedAt: number,
): Promise<void> {
  // Bounced addresses are suppressed everywhere else; this path
  // used to skip the check and keep mailing them, which is what damages a
  // sending domain's reputation.
  if (await isEmailSuppressed(application.jobSeeker.email)) return;

  const site = process.env.NEXT_PUBLIC_SITE_URL ?? '';
  const who = {
    jobseekerName: application.jobSeeker.firstName ?? application.jobSeeker.email,
    jobTitle: application.jobPost.title,
    companyName: application.jobPost.company.companyProfile?.companyName ?? 'the team',
  };
  const { subject, text, html } =
    status === 'REJECTED'
      ? notSelected({ ...who, jobsUrl: `${site}/jobs` })
      : statusChange({
          ...who,
          status: APPLICATION_STATUS_LABEL[status],
          applicationUrl: `${site}/jobseeker/applications/${application.id}`,
        });
  await sendEmail(
    { from: EMAIL_FROM, to: application.jobSeeker.email, subject, text, html },
    // Keyed to this change, not just the status: Resend drops a reused key for
    // 24 hours, which would swallow a second rejection after a restore.
    { idempotencyKey: `status/${application.id}/${status}/${changedAt}` },
  );
}

export async function saveApplicantNote(applicationId: string, notes: string): Promise<void> {
  const user = await requireRole('COMPANY');

  // Tenancy: the application must belong to one of this company's jobs.
  const application = await db.jobApplication.findFirst({
    where: { id: applicationId, jobPost: { companyId: user.id } },
    select: { id: true, jobPostId: true },
  });
  if (!application) throw new AuthError('FORBIDDEN');

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  const text = notes.slice(0, 5000);

  await withAudit(
    { actorId: user.id, ip, ua },
    // Audit the event but not the (sensitive) note text — store only its length.
    {
      action: 'APPLICATION_NOTE_SAVED',
      entity: 'job_application',
      entityId: applicationId,
      after: () => ({ length: text.length }),
    },
    (tx) =>
      tx.jobApplication.update({
        where: { id: application.id },
        data: { recruiterNotes: text || null },
      }),
  );

  updateTag(tags.jobApplicants(application.jobPostId));
}
