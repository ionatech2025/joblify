import { randomUUID } from 'node:crypto';
import type { ApplicationStatus } from '@prisma/client';
import { db } from '@/lib/db';

// Real rows for the chat *.db.test.ts suites, under random ids so suites can
// share a database. cleanup() removes everything the world made.
export function chatWorld() {
  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];

  async function user(name: string, userType: 'COMPANY' | 'JOB_SEEKER' | 'ADMIN', named: boolean) {
    const id = randomUUID();
    userIds.push(id);
    await db.user.create({
      data: {
        id,
        clerkUserId: `c_${run}_${name}`,
        email: `${name}-${run}@x.test`,
        userType,
        // Carries the run, so the name on a page can only be this person's.
        firstName: named ? `${name}-${run}` : null,
      },
    });
    return { id, userType, plan: 'PRO' as const, name: `${name}-${run}` };
  }

  return {
    run,
    userIds,
    async company(name: string) {
      const u = await user(name, 'COMPANY', false);
      await db.companyProfile.create({
        data: {
          userId: u.id,
          slug: `${name}-${run}`.toLowerCase(),
          companyName: name,
          industry: 'TECHNOLOGY',
          companySize: 'SIZE_1_10',
          description: 'x',
          verificationStatus: 'VERIFIED',
        },
      });
      return u;
    },
    async seeker(
      name: string,
      profileType: 'EMPLOYABLE' | 'VIRTUAL_INTERN' = 'EMPLOYABLE',
      named = true,
    ) {
      const u = await user(name, 'JOB_SEEKER', named);
      await db.jobSeekerProfile.create({ data: { userId: u.id, profileType } });
      await db.resume.create({
        data: {
          userId: u.id,
          title: 'cv',
          fileBlobUrl: 'blob',
          fileMime: 'application/pdf',
          fileSizeBytes: 1,
        },
      });
      return u;
    },
    admin: (name: string) => user(name, 'ADMIN', true),
    async job(companyId: string, title: string) {
      const job = await db.jobPost.create({
        data: {
          slug: `${title}-${run}`.toLowerCase().replaceAll(' ', '-'),
          companyId,
          title,
          description: 'x',
          industry: 'TECHNOLOGY',
          jobType: 'FULL_TIME',
          status: 'PUBLISHED',
          chatArea: { create: { kind: 'JOB', companyId, title } },
        },
        select: { id: true, chatArea: { select: { id: true } } },
      });
      return { jobId: job.id, areaId: job.chatArea!.id, title };
    },
    async internArea(companyId: string, title: string) {
      const area = await db.chatArea.create({ data: { kind: 'VIRTUAL_INTERN', companyId, title } });
      return { areaId: area.id, title };
    },
    async apply(jobId: string, seekerId: string, status: ApplicationStatus) {
      const resume = await db.resume.findFirstOrThrow({ where: { userId: seekerId } });
      const a = await db.jobApplication.create({
        data: { jobPostId: jobId, jobSeekerId: seekerId, resumeId: resume.id, status },
      });
      return a.id;
    },
    subscribe: (companyId: string, jobSeekerId: string) =>
      db.companySubscription.create({
        data: { companyId, jobSeekerId, profileType: 'VIRTUAL_INTERN' },
      }),
    async cleanup() {
      await db.jobApplication.deleteMany({ where: { jobSeekerId: { in: userIds } } });
      await db.auditEvent.deleteMany({ where: { actorId: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
      await db.$disconnect();
    },
  };
}
