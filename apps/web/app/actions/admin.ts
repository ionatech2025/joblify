'use server';

import { headers } from 'next/headers';
import { updateTag } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { type AuditContext, recordAudit, withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import { logger } from '@/lib/observability/logger';
import { clientIp } from '@/lib/security/client-ip';
import { reindexJob } from '@/lib/search/index-job';
import { after } from 'next/server';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import * as Sentry from '@sentry/nextjs';
import { sendEmail, EMAIL_FROM, isEmailSuppressed } from '@/lib/email/resend';
import { companyVerificationEmail, type CompanyDecision } from '@/lib/email/company-emails';
import { closeOpenApplications } from '@/lib/applications/close-open';

const REASON_MAX = 1000;

function requiredReason(reason: string | undefined, missing: string): ActionResult<string> {
  const text = reason?.trim() ?? '';
  if (!text) return fail(missing);
  if (text.length > REASON_MAX) return fail(`Keep the reason under ${REASON_MAX} characters.`);
  return succeed(text);
}

// Prisma drops an undefined filter, which would silently unbind the decision.
function parseVersion(version: string): Date | null {
  const date = new Date(version);
  return typeof version === 'string' && !Number.isNaN(date.getTime()) ? date : null;
}

class StaleDecision extends Error {}

const REPORT_RESOLVED =
  'This report was resolved since you loaded the queue. Reload to see the latest.';
const COMPANY_CHANGED =
  'This company changed or was reviewed since you loaded the page. Reload to see the latest.';

async function auditCtx(actorId: string): Promise<AuditContext> {
  const h = await headers();
  return { actorId, ip: clientIp(h), ua: h.get('user-agent') ?? null };
}

function safetyWarning(userId: string, job: { id: string; title: string }) {
  return {
    userId,
    kind: 'SYSTEM' as const,
    payload: {
      jobId: job.id,
      message: `A job you applied to, "${job.title}", was removed after a safety review. Do not send money or personal documents to anyone who contacts you about it.`,
    },
  };
}

type Revocation = { jobIds: string[]; seekerIds: string[] };

// Rejects a verified company with the admin's reason, archives its published
// jobs and warns their applicants, inside the caller's transaction. It writes
// its own audit row so a revocation is found the same way from either action.
async function revokeInTx(
  tx: Prisma.TransactionClient,
  ctx: AuditContext,
  company: { id: string; userId: string; companyName: string },
  reason: string,
  where: Prisma.CompanyProfileWhereInput,
): Promise<Revocation> {
  const { count } = await tx.companyProfile.updateMany({
    where: { ...where, id: company.id, verificationStatus: 'VERIFIED' },
    data: { verificationStatus: 'REJECTED', rejectionReason: reason, reviewedAt: new Date() },
  });
  if (count === 0) throw new StaleDecision(COMPANY_CHANGED);

  // Archived, not deleted: a company cleared on appeal keeps its posts and
  // pipelines, and the publish gate keeps them down until it is verified again.
  const jobs = await tx.jobPost.findMany({
    where: { companyId: company.userId, status: 'PUBLISHED', deletedAt: null },
    select: {
      id: true,
      title: true,
      // Not deleted accounts: nobody reads their notifications, and the nightly
      // purge may delete one as this transaction warns it.
      applications: { where: { jobSeeker: { deletedAt: null } }, select: { jobSeekerId: true } },
    },
  });
  const jobIds = jobs.map((j) => j.id);
  // By company, not by the ids above: the update above holds the profile row,
  // so a publish that raced it has committed (publish paths take a share lock
  // on it) and this statement sees that job too.
  await tx.jobPost.updateMany({
    where: { companyId: company.userId, status: 'PUBLISHED', deletedAt: null },
    data: { status: 'ARCHIVED' },
  });

  const warnings = jobs.flatMap((job) =>
    job.applications.map((a) => safetyWarning(a.jobSeekerId, job)),
  );
  await tx.notification.createMany({ data: warnings });
  await tx.notification.create({
    data: {
      userId: company.userId,
      kind: 'ACCOUNT_UPDATE',
      payload: {
        message: `${company.companyName} is no longer verified, and its published jobs were taken down. Reason: ${reason}`,
        verificationStatus: 'REJECTED',
      },
    },
  });

  await recordAudit(tx, ctx, {
    action: 'COMPANY_VERIFICATION_REVOKED',
    entity: 'company_profile',
    entityId: company.id,
    before: { verificationStatus: 'VERIFIED' },
    after: () => ({ verificationStatus: 'REJECTED', reason, archivedJobIds: jobIds }),
  });
  return { jobIds, seekerIds: warnings.map((w) => w.userId) };
}

function afterRevocation(companyUserId: string, { jobIds, seekerIds }: Revocation): void {
  updateTag(tags.company(companyUserId));
  updateTag(tags.companies());
  updateTag(tags.jobs());
  updateTag(tags.notifications(companyUserId));
  for (const id of jobIds) updateTag(tags.job(id));
  for (const id of new Set(seekerIds)) updateTag(tags.notifications(id));
  after(async () => {
    for (const jobId of jobIds) {
      try {
        await reindexJob(jobId); // de-indexes: no longer PUBLISHED
      } catch (err) {
        logger.warn({ err, jobId }, 'deindex after revocation failed');
      }
    }
  });
}

// `reviewedUpdatedAt` is the profile version the admin's queue showed: every
// write (an edit, a resubmission, another admin's decision) bumps @updatedAt,
// so the decision applies only to exactly what the admin reviewed.
export async function verifyCompany(
  companyProfileId: string,
  input: CompanyDecision,
  reviewedUpdatedAt: string,
): Promise<ActionResult> {
  const admin = await requireRole('ADMIN');
  const reviewedVersion = parseVersion(reviewedUpdatedAt);
  if (!reviewedVersion) return fail('Reload the page and review this company again.');

  let decision: CompanyDecision;
  if (input?.status === 'VERIFIED') {
    decision = { status: 'VERIFIED' };
  } else if (input?.status === 'REJECTED') {
    const parsed = requiredReason(
      input.reason,
      'Give a reason. The company reads it to fix their details.',
    );
    if (!parsed.ok) return parsed;
    decision = { status: 'REJECTED', reason: parsed.data };
  } else {
    return fail('Invalid decision.');
  }
  const { status } = decision;
  const rejectionReason = decision.status === 'REJECTED' ? decision.reason : null;

  const profile = await db.companyProfile.findUnique({
    where: { id: companyProfileId },
    select: {
      id: true,
      userId: true,
      companyName: true,
      verificationStatus: true,
      user: { select: { email: true, firstName: true } },
    },
  });
  if (!profile) return fail('Company not found.');

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  try {
    await withAudit(
      { actorId: admin.id, ip, ua },
      {
        action: 'COMPANY_PROFILE_UPDATED',
        entity: 'company_profile',
        entityId: profile.id,
        before: { verificationStatus: profile.verificationStatus },
        after: () => ({ verificationStatus: status, reason: rejectionReason }),
      },
      async (tx) => {
        const { count } = await tx.companyProfile.updateMany({
          where: { id: profile.id, verificationStatus: 'PENDING', updatedAt: reviewedVersion },
          data: { verificationStatus: status, rejectionReason, reviewedAt: new Date() },
        });
        if (count === 0) throw new StaleDecision();
        await tx.notification.create({
          data: {
            userId: profile.userId,
            kind: 'ACCOUNT_UPDATE',
            payload: {
              message:
                decision.status === 'VERIFIED'
                  ? `${profile.companyName} is now verified and visible to jobseekers.`
                  : `${profile.companyName} was not verified. Reason: ${decision.reason}`,
              verificationStatus: status,
            },
          },
        });
      },
    );
  } catch (err) {
    if (err instanceof StaleDecision) {
      return fail(
        'This company changed or was reviewed since you loaded the queue. Reload to see the latest.',
      );
    }
    throw err;
  }

  updateTag(tags.company(profile.userId));
  updateTag(tags.companies());
  updateTag(tags.notifications(profile.userId));

  after(async () => {
    try {
      if (await isEmailSuppressed(profile.user.email)) return;
      const site = process.env.NEXT_PUBLIC_SITE_URL ?? '';
      const { subject, text, html } = companyVerificationEmail({
        ...decision,
        recipientName: profile.user.firstName ?? profile.companyName,
        companyName: profile.companyName,
        url: `${site}${decision.status === 'VERIFIED' ? '/company/jobs/new' : '/employer-setup'}`,
      });
      await sendEmail({ from: EMAIL_FROM, to: profile.user.email, subject, text, html });
    } catch (err) {
      logger.warn(
        { err, companyProfileId: profile.id },
        'verification email failed (non-blocking)',
      );
      Sentry.captureException(err, { tags: { companyProfileId: profile.id } });
    }
  });

  logger.info(
    { companyProfileId: profile.id, adminId: admin.id, status },
    'company verification status changed',
  );
  return succeed();
}

// From the admin page's list of verified companies. `reviewedUpdatedAt` binds
// the revocation to the profile version the admin saw, as in verifyCompany.
export async function revokeCompanyVerification(
  companyProfileId: string,
  reason: string,
  reviewedUpdatedAt: string,
): Promise<ActionResult> {
  const admin = await requireRole('ADMIN');
  const reviewedVersion = parseVersion(reviewedUpdatedAt);
  if (!reviewedVersion) return fail('Reload the page and review this company again.');
  const parsed = requiredReason(reason, 'Give a reason. The company reads it to see what to fix.');
  if (!parsed.ok) return parsed;

  const profile = await db.companyProfile.findUnique({
    where: { id: companyProfileId },
    select: { id: true, userId: true, companyName: true },
  });
  if (!profile) return fail('Company not found.');

  const ctx = await auditCtx(admin.id);
  let revocation: Revocation;
  try {
    revocation = await db.$transaction((tx) =>
      revokeInTx(tx, ctx, profile, parsed.data, { updatedAt: reviewedVersion }),
    );
  } catch (err) {
    if (err instanceof StaleDecision) return fail(COMPANY_CHANGED);
    throw err;
  }

  afterRevocation(profile.userId, revocation);
  logger.info(
    { companyProfileId: profile.id, adminId: admin.id, archivedJobs: revocation.jobIds.length },
    'company verification revoked',
  );
  return succeed();
}

export async function resolveJobReport(
  reportId: string,
  resolution:
    { outcome: 'ACTIONED'; reason: string; revokeCompany?: boolean } | { outcome: 'DISMISSED' },
): Promise<ActionResult> {
  const admin = await requireRole('ADMIN');
  const outcome = resolution?.outcome;
  if (outcome !== 'ACTIONED' && outcome !== 'DISMISSED') return fail('Invalid decision.');

  let removalReason: string | null = null;
  if (resolution.outcome === 'ACTIONED') {
    const parsed = requiredReason(resolution.reason, 'Give a reason for removing this job.');
    if (!parsed.ok) return parsed;
    removalReason = parsed.data;
  }
  const revokeCompany = resolution.outcome === 'ACTIONED' && resolution.revokeCompany === true;

  const report = await db.jobReport.findUnique({
    where: { id: reportId },
    select: {
      id: true,
      status: true,
      jobPostId: true,
      jobPost: {
        select: {
          id: true,
          title: true,
          companyId: true,
          deletedAt: true,
          // Not deleted accounts: nobody reads their notifications, and the nightly
          // purge may delete one as this transaction warns it.
          applications: {
            where: { jobSeeker: { deletedAt: null } },
            select: { jobSeekerId: true },
          },
          company: { select: { companyProfile: { select: { id: true, companyName: true } } } },
        },
      },
    },
  });
  if (!report) return fail('Report not found.');
  if (report.status !== 'OPEN') return fail(REPORT_RESOLVED);
  const companyProfile = report.jobPost.company.companyProfile;
  if (revokeCompany && !companyProfile) return fail('Company not found.');

  const applicantIds = report.jobPost.applications.map((a) => a.jobSeekerId);
  const ctx = await auditCtx(admin.id);
  const now = new Date();
  let revocation: Revocation | null = null;
  let closedSeekerIds: string[] = [];
  try {
    await withAudit(
      ctx,
      {
        action: 'JOB_REPORT_RESOLVED',
        entity: 'job_post',
        entityId: report.jobPostId,
        after: () => ({ reportId, outcome, reason: removalReason }),
      },
      async (tx) => {
        if (outcome === 'ACTIONED') {
          const { count } = await tx.jobReport.updateMany({
            where: { jobPostId: report.jobPostId, status: 'OPEN' },
            data: { status: 'ACTIONED', resolvedAt: now, resolvedBy: admin.id },
          });
          if (count === 0) throw new StaleDecision();
          if (!report.jobPost.deletedAt) {
            await tx.jobPost.update({
              where: { id: report.jobPostId },
              data: { status: 'ARCHIVED', deletedAt: now },
            });
            await tx.notification.create({
              data: {
                userId: report.jobPost.companyId,
                kind: 'ACCOUNT_UPDATE',
                payload: {
                  message: `Your job post "${report.jobPost.title}" was removed after a report was reviewed. Reason: ${removalReason}`,
                },
              },
            });
          }
          await tx.notification.createMany({
            data: applicantIds.map((userId) => safetyWarning(userId, report.jobPost)),
          });
          // After the removal, so the reported job is not archived and warned
          // about twice. Not bound to a profile version: the admin judged the
          // job, not the company's details; the VERIFIED guard refuses a
          // company another admin already revoked.
          if (revokeCompany && companyProfile) {
            revocation = await revokeInTx(
              tx,
              ctx,
              { ...companyProfile, userId: report.jobPost.companyId },
              removalReason!,
              {},
            );
          }
          // After the revocation: an applicant move locks the company profile
          // before the application row, so taking the rows first could deadlock.
          const closed = await closeOpenApplications(tx, report.jobPostId);
          closedSeekerIds = closed.map((a) => a.jobSeekerId);
        } else {
          const { count } = await tx.jobReport.updateMany({
            where: { id: reportId, status: 'OPEN' },
            data: { status: 'DISMISSED', resolvedAt: now, resolvedBy: admin.id },
          });
          if (count === 0) throw new StaleDecision();
        }
      },
    );
  } catch (err) {
    if (err instanceof StaleDecision) return fail(err.message || REPORT_RESOLVED);
    throw err;
  }

  if (revocation) afterRevocation(report.jobPost.companyId, revocation);
  if (outcome === 'ACTIONED') {
    updateTag(tags.job(report.jobPostId));
    updateTag(tags.jobs());
    updateTag(tags.notifications(report.jobPost.companyId));
    for (const id of applicantIds) updateTag(tags.notifications(id));
    for (const id of closedSeekerIds) updateTag(tags.userApplications(id));
    updateTag(tags.jobApplicants(report.jobPostId));
    after(async () => {
      try {
        await reindexJob(report.jobPostId); // de-indexes: deletedAt is set
      } catch (err) {
        logger.warn({ err, jobId: report.jobPostId }, 'deindex after moderation failed');
      }
    });
  }

  logger.info({ reportId, adminId: admin.id, outcome, revokeCompany }, 'job report resolved');
  return succeed();
}
