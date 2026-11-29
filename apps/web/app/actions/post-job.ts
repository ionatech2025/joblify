'use server';

import { headers } from 'next/headers';
import { updateTag } from 'next/cache';
import { after } from 'next/server';
import type { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { generateObject } from 'ai';
import * as Sentry from '@sentry/nextjs';
import { requireRole, assertPlan, AuthError } from '@/lib/auth';
import { db } from '@/lib/db';
import { withAudit } from '@/lib/audit';
import { tags } from '@/lib/cache';
import { aiModelFor, logAiCall } from '@/lib/ai/groq';
import { JdSkillsSchema, JD_SKILLS_SYSTEM } from '@/lib/ai/prompts/jd-skills';
import { fenceUntrusted, sanitizeUntrustedText, untrustedInputNotice } from '@/lib/ai/untrusted';
import { clientIp } from '@/lib/security/client-ip';
import { reindexJob } from '@/lib/search/index-job';
import { logger } from '@/lib/observability/logger';
import { postJobLimit, skillRetryLimit } from '@/lib/ratelimit';
import { embedJobPost } from '@/workflows/match-score.workflow';
import { PostJobFormSchema } from '../company/jobs/job-form-schema';
import { type ActionResult, fail, succeed } from '@/lib/action-result';
import { applicationsClosed } from '@/lib/jobs/deadline';

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);
}

function uniqueSlug(base: string): string {
  return `${base}-${Math.random().toString(36).slice(2, 8)}`;
}

const Input = PostJobFormSchema;

const NOT_VERIFIED = 'Only verified companies can create job posts.';

// The verification gate. It FAILS CLOSED: a company with no profile row is not
// verified. (It used to read `if (profile && status !== 'VERIFIED')`, so a
// COMPANY account that had never created a profile — reachable via the Clerk
// organization webhook, since removed — passed straight through.)
async function verificationBlock(userId: string): Promise<string | null> {
  const profile = await db.companyProfile.findUnique({
    where: { userId },
    select: { verificationStatus: true },
  });
  if (!profile) return 'Finish setting up your company profile before posting jobs.';
  if (profile.verificationStatus !== 'VERIFIED') return NOT_VERIFIED;
  return null;
}

class NotVerified extends Error {}

// verificationBlock reads before the write, so a revocation can commit in
// between. The share lock makes this transaction wait for a revocation that
// already holds the row (and then read REJECTED), or makes the revocation
// wait for this write, after which it archives the job with the rest.
async function lockVerified(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ verificationStatus: string }[]>`
    SELECT "verificationStatus"::text AS "verificationStatus"
      FROM company_profiles
     WHERE "userId" = ${userId}::uuid
       FOR SHARE`;
  if (rows[0]?.verificationStatus !== 'VERIFIED') throw new NotVerified();
}

const unlessRevoked = (err: unknown) => {
  if (err instanceof NotVerified) return null;
  throw err;
};

export async function postJob(input: z.infer<typeof Input>): Promise<ActionResult<string>> {
  const user = await requireRole('COMPANY');

  // Each post triggers a paid AI skill-extraction call + an Algolia reindex —
  // throttle before doing any other work.
  const rl = await postJobLimit(user.id);
  if (!rl.success) return fail('Daily job-posting limit reached. Try again tomorrow.');

  const result = Input.safeParse(input);
  if (!result.success) return fail(result.error.issues[0]?.message ?? 'Check the job details.');
  const parsed = result.data;

  // JOB_UC_11.0: Only verified companies can create job posts
  const blocked = await verificationBlock(user.id);
  if (blocked) return fail(blocked);

  // JOB_UC_11.0: the deadline may be today or later (open through that whole day)
  if (parsed.applicationDeadline) {
    const deadlineDate = new Date(parsed.applicationDeadline);
    if (isNaN(deadlineDate.getTime()) || applicationsClosed(deadlineDate)) {
      return fail('Application deadline must be today or later.');
    }
  }

  // JOB_UC_11.0: creating a job-specific chat area is a premium feature.
  if (parsed.createChatArea) assertPlan(user, 'PRO');

  // No duplicate titles for the same company among its live postings.
  const duplicate = await db.jobPost.findFirst({
    where: {
      companyId: user.id,
      deletedAt: null,
      title: { equals: parsed.title, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (duplicate) return fail('You already have a job post with this title.');

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  const baseSlug = slugify(parsed.title) || 'job';
  const slug = uniqueSlug(baseSlug);

  // Persist the job first; AI skill extraction is best-effort after the fact.
  const job = await withAudit(
    { actorId: user.id, ip, ua },
    {
      action: 'JOB_POSTED',
      entity: 'job_post',
      after: (j) => ({ id: j.id, status: j.status, title: j.title }),
    },
    async (tx) => {
      if (parsed.publish) await lockVerified(tx, user.id);
      return tx.jobPost.create({
        data: {
          slug,
          companyId: user.id,
          title: parsed.title,
          description: parsed.description,
          requirements: parsed.requirements || null,
          industry: parsed.industry,
          jobType: parsed.jobType,
          experienceLevel: parsed.experienceLevel,
          workMode: parsed.workMode,
          location: parsed.location || null,
          salaryMin: parsed.salaryMin,
          salaryMax: parsed.salaryMax,
          salaryCurrency: parsed.salaryCurrency,
          salaryPeriod: parsed.salaryPeriod,
          locationCountry: parsed.locationCountry || null,
          applicationDeadline: parsed.applicationDeadline
            ? new Date(parsed.applicationDeadline)
            : null,
          status: parsed.publish ? 'PUBLISHED' : 'DRAFT',
          publishedAt: parsed.publish ? new Date() : null,
          // JOB_UC_11.0: optional job-specific chat area at creation; the
          // company joins immediately, applicants on shortlist.
          ...(parsed.createChatArea
            ? {
                chatArea: {
                  create: {
                    kind: 'JOB' as const,
                    companyId: user.id,
                    title: parsed.title,
                    participants: { create: { userId: user.id } },
                  },
                },
              }
            : {}),
        },
      });
    },
  ).catch(unlessRevoked);
  if (!job) return fail(NOT_VERIFIED);

  // Off the response path: on Fluid Compute a floating promise can be dropped
  // the moment the response is sent, so every post-save side effect runs
  // inside after() (same pattern as actions/apply.ts). Skills first — the
  // Algolia record includes them — then the index push, then the JD embedding
  // for published jobs (powers /jobseeker/matches + the match badge).
  // Best-effort: failures are logged + sent to Sentry, never surfaced.
  after(async () => {
    try {
      await extractAndLinkSkills(
        job.id,
        parsed.title,
        parsed.description,
        parsed.requirements ?? '',
      );
    } catch (err) {
      logger.warn({ err, jobId: job.id }, 'JD skill extraction failed (non-blocking)');
      Sentry.captureException(err, { tags: { jobId: job.id } });
    }
    try {
      await reindexJob(job.id);
    } catch (err) {
      logger.warn({ err, jobId: job.id }, 'Algolia index push failed (non-blocking)');
      Sentry.captureException(err, { tags: { jobId: job.id } });
    }
    if (parsed.publish) {
      try {
        await embedJobPost(job.id);
      } catch (err) {
        logger.warn({ err, jobId: job.id }, 'JD embedding failed (non-blocking)');
        Sentry.captureException(err, { tags: { jobId: job.id } });
      }

      // JOB_UC_11.0: Notify jobseekers matching the criteria (Test 80)
      try {
        // A location criterion only counts when the job actually has one:
        // `contains: ''` matches every row, which used to make a remote post
        // "match" an arbitrary twenty people regardless of fit.
        const location = parsed.location?.trim();
        const [seekers, company] = await Promise.all([
          db.jobSeekerProfile.findMany({
            where: {
              visibility: 'PUBLIC',
              user: { deletedAt: null },
              OR: [
                { desiredWorkMode: parsed.workMode },
                ...(location
                  ? [{ location: { contains: location, mode: 'insensitive' as const } }]
                  : []),
              ],
            },
            orderBy: { updatedAt: 'desc' },
            take: 20,
            select: { userId: true },
          }),
          db.companyProfile.findUnique({
            where: { userId: user.id },
            select: { companyName: true },
          }),
        ]);
        if (seekers.length > 0) {
          await db.notification.createMany({
            data: seekers.map((seeker) => ({
              userId: seeker.userId,
              kind: 'SYSTEM' as const,
              payload: {
                jobId: job.id,
                jobSlug: job.slug,
                message: `New job matching your criteria: ${job.title} at ${company?.companyName ?? 'a verified company'}.`,
              },
            })),
          });
          for (const seeker of seekers) updateTag(tags.notifications(seeker.userId));
        }
      } catch (err) {
        logger.warn(
          { err, jobId: job.id },
          'matching jobseeker notification failed (non-blocking)',
        );
      }
    }
  });

  updateTag(tags.jobs());
  updateTag(tags.company(user.id));

  logger.info({ jobId: job.id, companyId: user.id, status: job.status }, 'job posted');

  return succeed(job.id);
}

export async function updateJob(
  jobId: string,
  input: z.infer<typeof Input>,
): Promise<ActionResult> {
  const user = await requireRole('COMPANY');

  const result = Input.safeParse(input);
  if (!result.success) return fail(result.error.issues[0]?.message ?? 'Check the job details.');
  const parsed = result.data;

  // Publishing (or re-publishing) is gated on verification exactly like
  // creation; saving as a draft / closing / unpublishing is always allowed. Without this a
  // company that lost its verification could keep editing live postings.
  const isPublishing = parsed.publish && !parsed.closed;
  if (isPublishing) {
    const blocked = await verificationBlock(user.id);
    if (blocked) return fail(blocked);
  }

  // Tenancy: the job must belong to this company.
  const existing = await db.jobPost.findFirst({
    where: { id: jobId, companyId: user.id, deletedAt: null },
    include: { chatArea: { select: { id: true } } },
  });
  if (!existing) throw new AuthError('FORBIDDEN');

  const details = {
    title: parsed.title,
    description: parsed.description,
    requirements: parsed.requirements || null,
    industry: parsed.industry,
    jobType: parsed.jobType,
    experienceLevel: parsed.experienceLevel,
    workMode: parsed.workMode,
    location: parsed.location || null,
    salaryMin: parsed.salaryMin,
    salaryMax: parsed.salaryMax,
    salaryCurrency: parsed.salaryCurrency,
    salaryPeriod: parsed.salaryPeriod,
    locationCountry: parsed.locationCountry || null,
  };
  const changed = (keys: (keyof typeof details)[]) =>
    keys.some((key) => details[key] !== existing[key]);
  const detailsChanged = changed(Object.keys(details) as (keyof typeof details)[]);
  const jdTextChanged = changed(['title', 'description', 'requirements']);

  if (jdTextChanged) {
    const rl = await postJobLimit(user.id);
    if (!rl.success) return fail('Daily job-posting limit reached. Try again tomorrow.');
  }

  const now = new Date();
  const deadlineChanged =
    (parsed.applicationDeadline || '') !==
    (existing.applicationDeadline?.toISOString().slice(0, 10) ?? '');

  if (parsed.applicationDeadline && (deadlineChanged || isPublishing)) {
    const deadlineDate = new Date(parsed.applicationDeadline);
    if (isNaN(deadlineDate.getTime()) || applicationsClosed(deadlineDate, now)) {
      return fail('Application deadline must be today or later.');
    }
  }

  if (applicationsClosed(existing.applicationDeadline, now) && detailsChanged) {
    return fail(
      "This job post has expired, so its details can't be edited. Set a new deadline and save, then edit the details.",
    );
  }

  // JOB_UC_11.0: only gate when this update would actually create the area.
  if (parsed.createChatArea && !existing.chatArea) assertPlan(user, 'PRO');

  const duplicate = await db.jobPost.findFirst({
    where: {
      companyId: user.id,
      deletedAt: null,
      title: { equals: parsed.title, mode: 'insensitive' },
      id: { not: jobId },
    },
    select: { id: true },
  });
  if (duplicate) return fail('You already have a job post with this title.');

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  const updated = await withAudit(
    { actorId: user.id, ip, ua },
    {
      action: 'JOB_UPDATED',
      entity: 'job_post',
      entityId: jobId,
      after: (j) => ({ id: j.id, status: j.status, title: j.title }),
    },
    async (tx) => {
      if (isPublishing) await lockVerified(tx, user.id);
      return tx.jobPost.update({
        where: { id: existing.id },
        data: {
          ...details,
          applicationDeadline: parsed.applicationDeadline
            ? new Date(parsed.applicationDeadline)
            : null,
          status: parsed.closed ? 'CLOSED' : parsed.publish ? 'PUBLISHED' : 'DRAFT',
          publishedAt: isPublishing ? (existing.publishedAt ?? new Date()) : existing.publishedAt,
          ...(parsed.createChatArea && !existing.chatArea
            ? {
                chatArea: {
                  create: {
                    kind: 'JOB' as const,
                    companyId: user.id,
                    title: parsed.title,
                    participants: { create: { userId: user.id } },
                  },
                },
              }
            : {}),
        },
      });
    },
  ).catch(unlessRevoked);
  if (!updated) return fail(NOT_VERIFIED);

  after(async () => {
    try {
      const retry =
        !jdTextChanged &&
        (await db.jobPostSkill.count({ where: { jobPostId: jobId } })) === 0 &&
        (await skillRetryLimit(user.id)).success;
      if (jdTextChanged || retry) {
        await extractAndLinkSkills(
          jobId,
          parsed.title,
          parsed.description,
          parsed.requirements ?? '',
        );
      }
    } catch (err) {
      logger.warn({ err, jobId }, 'JD skill re-extraction failed (non-blocking)');
      Sentry.captureException(err, { tags: { jobId } });
    }
    try {
      await reindexJob(jobId);
    } catch (err) {
      logger.warn({ err, jobId }, 'Algolia reindex failed (non-blocking)');
      Sentry.captureException(err, { tags: { jobId } });
    }
    if (isPublishing) {
      try {
        await embedJobPost(jobId, { force: jdTextChanged });
      } catch (err) {
        logger.warn({ err, jobId }, 'JD embedding refresh failed (non-blocking)');
        Sentry.captureException(err, { tags: { jobId } });
      }
    }
  });

  updateTag(tags.job(jobId));
  updateTag(tags.jobs());
  updateTag(tags.company(user.id));

  logger.info({ jobId, companyId: user.id }, 'job updated');
  return succeed();
}

// JOB_UC_11.1: remove a job post the company no longer needs. Soft-delete
// (deletedAt + ARCHIVED), checking for active applications and unlinking/notifying.
export async function archiveJob(
  jobId: string,
  options?: { force?: boolean },
): Promise<ActionResult> {
  const user = await requireRole('COMPANY');

  const existing = await db.jobPost.findFirst({
    where: { id: jobId, companyId: user.id, deletedAt: null },
    include: {
      applications: { select: { id: true, jobSeekerId: true } },
      chatArea: { select: { id: true } },
    },
  });
  if (!existing) throw new AuthError('FORBIDDEN');

  const apps = existing.applications ?? [];
  if (apps.length > 0 && !options?.force) {
    return fail(
      'This job has active applications. Explicit confirmation is required to delete it.',
    );
  }

  const h = await headers();
  const ip = clientIp(h);
  const ua = h.get('user-agent') ?? null;

  await withAudit(
    { actorId: user.id, ip, ua },
    {
      action: 'JOB_DELETED',
      entity: 'job_post',
      entityId: jobId,
      after: () => ({ status: 'ARCHIVED' }),
    },
    async (tx) => {
      await tx.jobPost.update({
        where: { id: jobId },
        data: { status: 'ARCHIVED', deletedAt: new Date() },
      });

      // JOB_UC_11.1: Deleting a job post notifies applicants of the closure (Test 87)
      for (const app of apps) {
        await tx.notification.create({
          data: {
            userId: app.jobSeekerId,
            kind: 'SYSTEM',
            payload: {
              jobId: existing.id,
              message: `The job post "${existing.title}" has been closed and archived.`,
            },
          },
        });
      }
    },
  );

  after(async () => {
    try {
      await reindexJob(jobId);
    } catch (err) {
      logger.warn({ err, jobId }, 'Algolia deindex failed (non-blocking)');
      Sentry.captureException(err, { tags: { jobId } });
    }
  });

  updateTag(tags.job(jobId));
  updateTag(tags.jobs());
  updateTag(tags.company(user.id));
  for (const app of apps) {
    updateTag(tags.notifications(app.jobSeekerId));
  }

  logger.info({ jobId, companyId: user.id }, 'job archived');
  return succeed();
}

async function extractAndLinkSkills(
  jobId: string,
  title: string,
  description: string,
  requirements: string,
): Promise<void> {
  const text = sanitizeUntrustedText(`${title}\n\n${description}\n\n${requirements}`, 30_000);

  const { model, providerOptions } = aiModelFor('skill-extraction');
  const startedAt = Date.now();
  const { object, response, usage, finishReason } = await generateObject({
    model,
    schema: JdSkillsSchema,
    system: `${JD_SKILLS_SYSTEM}\n\n${untrustedInputNotice('job-description')}`,
    prompt: fenceUntrusted('job-description', text),
    temperature: 0,
    providerOptions,
  });
  logAiCall('skill-extraction', { response, usage, finishReason, startedAt });

  const allSlugs = [...object.requiredSkills, ...object.niceToHave].map((s) =>
    s
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, ''),
  );

  const skills = await db.skill.findMany({ where: { slug: { in: allSlugs } } });
  const requiredSlugs = new Set(
    object.requiredSkills.map((s) =>
      s
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, ''),
    ),
  );

  await db.jobPostSkill.deleteMany({ where: { jobPostId: jobId } });
  if (skills.length > 0) {
    await db.jobPostSkill.createMany({
      data: skills.map((skill) => ({
        jobPostId: jobId,
        skillId: skill.id,
        weight: requiredSlugs.has(skill.slug) ? 2 : 1,
      })),
      skipDuplicates: true,
    });
  }
}
