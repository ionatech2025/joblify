import { vi, describe, it, expect, beforeEach } from 'vitest';
import type * as AuthModule from '@/lib/auth';
import { fakeModel } from './helpers/fake-prisma';

// Money path (supply side): company posts/edits a job — auth → zod → audit'd
// write → best-effort AI skill extraction + Algolia index → cache invalidation.

const m = vi.hoisted(() => {
  class AuthError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.name = 'AuthError';
      this.code = code;
    }
  }
  const afterCallbacks: Array<() => unknown> = [];
  return {
    AuthError,
    requireRole: vi.fn(),
    postJobLimit: vi.fn(),
    skillRetryLimit: vi.fn(),
    jobCreate: vi.fn(),
    jobUpdate: vi.fn(),
    queryRaw: vi.fn(),
    appUpdateManyAndReturn: vi.fn(),
    txNotifCreateMany: vi.fn(),
    jobFindFirst: vi.fn(),
    skillFindMany: vi.fn(),
    jpsDeleteMany: vi.fn(),
    jpsCreateMany: vi.fn(),
    jpsCount: vi.fn(),
    companyProfileFindUnique: vi.fn(),
    seekersFindMany: vi.fn(),
    notifCreateMany: vi.fn(),
    generateObject: vi.fn(),
    reindexJob: vi.fn(),
    embedJobPost: vi.fn(),
    updateTag: vi.fn(),
    captureException: vi.fn(),
    // Fluid Compute drops floating promises at response-send: every background
    // side effect must be registered through next/server's after(). The mock
    // captures the callbacks so tests can assert registration and run them
    // deliberately (runAfterCallbacks below).
    afterCallbacks,
    after: vi.fn((fn: () => unknown) => {
      afterCallbacks.push(fn);
    }),
  };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthModule>();
  return { ...actual, requireRole: m.requireRole, AuthError: m.AuthError };
});
vi.mock('@/lib/ratelimit', () => ({
  postJobLimit: m.postJobLimit,
  skillRetryLimit: m.skillRetryLimit,
}));
vi.mock('@/lib/db', () => ({
  db: {
    jobPost: { findFirst: m.jobFindFirst },
    skill: { findMany: m.skillFindMany },
    jobPostSkill: { deleteMany: m.jpsDeleteMany, createMany: m.jpsCreateMany, count: m.jpsCount },
    companyProfile: { findUnique: m.companyProfileFindUnique },
    jobSeekerProfile: { findMany: m.seekersFindMany },
    notification: { createMany: m.notifCreateMany },
  },
}));
vi.mock('@/lib/audit', () => ({
  withAudit: (_ctx: unknown, _meta: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      jobPost: { create: m.jobCreate, update: m.jobUpdate },
      jobApplication: { updateManyAndReturn: m.appUpdateManyAndReturn },
      notification: { createMany: m.txNotifCreateMany },
      $queryRaw: m.queryRaw,
    }),
}));
vi.mock('ai', () => ({ generateObject: m.generateObject }));
vi.mock('@/lib/ai/gateway', () => ({
  gateway: () => ({}),
  MODELS: { haiku: 'h' },
  aiProviderOptions: () => ({}),
}));
vi.mock('@/lib/search/index-job', () => ({ reindexJob: m.reindexJob }));
vi.mock('@/workflows/match-score.workflow', () => ({ embedJobPost: m.embedJobPost }));
vi.mock('@sentry/nextjs', () => ({ captureException: m.captureException }));
vi.mock('@/lib/observability/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('next/cache', () => ({ updateTag: m.updateTag }));
vi.mock('next/headers', () => ({ headers: async () => new Map() }));
vi.mock('next/server', () => ({ after: m.after }));

import { postJob, updateJob, archiveJob } from '@/app/actions/post-job';

const JOB_ID = '11111111-1111-1111-1111-111111111111';

// Run the callbacks the action registered via after() — i.e. what Next would
// execute once the response has been sent.
async function runAfterCallbacks(): Promise<void> {
  for (const cb of m.afterCallbacks.splice(0)) await cb();
}

function input(over: Record<string, unknown> = {}) {
  return {
    title: 'Senior Rust Engineer',
    description: 'Build fast, reliable distributed systems in Rust. Own services end to end.',
    requirements: '',
    industry: 'TECHNOLOGY',
    jobType: 'FULL_TIME',
    experienceLevel: 'SENIOR',
    workMode: 'REMOTE',
    location: 'Remote (EU)',
    locationCountry: 'DE',
    salaryMin: 100000,
    salaryMax: 140000,
    salaryCurrency: 'EUR',
    salaryPeriod: 'YEAR',
    applicationDeadline: '',
    publish: true,
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- zod parses at runtime
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.afterCallbacks.length = 0;
  m.after.mockImplementation((fn: () => unknown) => {
    m.afterCallbacks.push(fn);
  });
  m.embedJobPost.mockResolvedValue([0.1, 0.2]);
  m.requireRole.mockResolvedValue({ id: 'company1', plan: 'PRO' });
  m.postJobLimit.mockResolvedValue({ success: true });
  m.skillRetryLimit.mockResolvedValue({ success: true });
  m.companyProfileFindUnique.mockResolvedValue({
    verificationStatus: 'VERIFIED',
    companyName: 'Acme',
  });
  m.queryRaw.mockResolvedValue([{ verificationStatus: 'VERIFIED' }]);
  m.appUpdateManyAndReturn.mockResolvedValue([]);
  m.txNotifCreateMany.mockResolvedValue({ count: 0 });
  m.seekersFindMany.mockResolvedValue([]);
  m.notifCreateMany.mockResolvedValue({ count: 0 });
  m.jobFindFirst.mockResolvedValue(null); // no duplicate title by default
  m.jobCreate.mockResolvedValue({ id: JOB_ID, status: 'PUBLISHED', title: 'Senior Rust Engineer' });
  m.jobUpdate.mockResolvedValue({ id: JOB_ID, status: 'PUBLISHED', title: 'Senior Rust Engineer' });
  m.generateObject.mockResolvedValue({
    object: { requiredSkills: ['Rust'], niceToHave: ['Docker'] },
  });
  m.skillFindMany.mockResolvedValue([
    { id: 's-rust', slug: 'rust' },
    { id: 's-docker', slug: 'docker' },
  ]);
  m.jpsDeleteMany.mockResolvedValue({ count: 0 });
  m.jpsCreateMany.mockResolvedValue({ count: 2 });
  m.jpsCount.mockResolvedValue(2);
  m.reindexJob.mockResolvedValue(undefined);
});

describe('postJob', () => {
  it('propagates the auth error for non-companies and writes nothing', async () => {
    m.requireRole.mockRejectedValue(new m.AuthError('FORBIDDEN'));
    await expect(postJob(input())).rejects.toThrow();
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it('rejects invalid input (short description) before writing', async () => {
    // Expected failures are RETURNED (a thrown message is redacted in prod).
    const res = await postJob(input({ description: 'too short' }));
    expect(res.ok).toBe(false);
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it('refuses a job with no country, which Google for Jobs requires', async () => {
    const res = await postJob(input({ locationCountry: '' }));
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/country/i) });
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it('enforces the daily posting rate limit', async () => {
    m.postJobLimit.mockResolvedValue({ success: false });
    expect(await postJob(input())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/limit/i),
    });
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it("rejects a duplicate title among the company's other live posts", async () => {
    m.jobFindFirst.mockResolvedValue({ id: 'other-job' });
    expect(await postJob(input())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/already have a job post/i),
    });
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it('publishes with ownership, slug, and publishedAt on the happy path', async () => {
    expect(await postJob(input())).toEqual({ ok: true, data: JOB_ID });
    const data = m.jobCreate.mock.calls[0]![0].data;
    expect(data.companyId).toBe('company1');
    expect(data.status).toBe('PUBLISHED');
    expect(data.publishedAt).toBeInstanceOf(Date);
    expect(data.slug).toMatch(/^senior-rust-engineer-[a-z0-9]{6}$/);
  });

  // An admin revokes the company between the verification check and the
  // write. The revocation archives what is published when it runs, so a job
  // inserted after it would stay live from a company that is no longer verified.
  it('publishes nothing when the company is revoked between the check and the write', async () => {
    m.queryRaw.mockResolvedValue([{ verificationStatus: 'REJECTED' }]);
    expect(await postJob(input())).toMatchObject({
      ok: false,
      error: 'Only verified companies can create job posts.',
    });
    expect(m.jobCreate).not.toHaveBeenCalled();
    expect(m.afterCallbacks).toHaveLength(0);
  });

  it("accepts today's date as the deadline, since applications stay open all that day", async () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(await postJob(input({ applicationDeadline: today }))).toEqual({
      ok: true,
      data: JOB_ID,
    });
  });

  it('saves a draft without publishedAt when publish=false', async () => {
    await postJob(input({ publish: false }));
    const data = m.jobCreate.mock.calls[0]![0].data;
    expect(data.status).toBe('DRAFT');
    expect(data.publishedAt).toBeNull();
  });

  it('links extracted skills with required=2 / nice-to-have=1 weights', async () => {
    await postJob(input());
    await runAfterCallbacks();
    expect(m.jpsCreateMany).toHaveBeenCalledTimes(1);
    // re-extraction is idempotent: old links cleared first
    expect(m.jpsDeleteMany).toHaveBeenCalledWith({ where: { jobPostId: JOB_ID } });
    const rows = m.jpsCreateMany.mock.calls[0]![0].data;
    expect(rows).toContainEqual({ jobPostId: JOB_ID, skillId: 's-rust', weight: 2 });
    expect(rows).toContainEqual({ jobPostId: JOB_ID, skillId: 's-docker', weight: 1 });
  });

  it('pushes the job to the search index and invalidates caches', async () => {
    await postJob(input());
    await runAfterCallbacks();
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID);
    expect(m.updateTag).toHaveBeenCalledWith('jobs');
    expect(m.updateTag).toHaveBeenCalledWith('company:company1');
  });

  it('schedules all background work via after() instead of floating promises (issue #43)', async () => {
    await postJob(input());
    // Registered but NOT yet executed at response time…
    expect(m.after).toHaveBeenCalledTimes(1);
    expect(m.generateObject).not.toHaveBeenCalled();
    expect(m.reindexJob).not.toHaveBeenCalled();
    expect(m.embedJobPost).not.toHaveBeenCalled();
    // …and running the registered callbacks performs the work.
    await runAfterCallbacks();
    expect(m.generateObject).toHaveBeenCalledTimes(1);
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID);
    expect(m.embedJobPost).toHaveBeenCalledWith(JOB_ID);
  });

  it('embeds the JD on publish so never-applied jobs surface in matches (issue #41)', async () => {
    await postJob(input({ publish: true }));
    await runAfterCallbacks();
    expect(m.embedJobPost).toHaveBeenCalledWith(JOB_ID);
  });

  it('does not embed drafts', async () => {
    m.jobCreate.mockResolvedValue({ id: JOB_ID, status: 'DRAFT', title: 'Senior Rust Engineer' });
    await postJob(input({ publish: false }));
    await runAfterCallbacks();
    expect(m.embedJobPost).not.toHaveBeenCalled();
  });

  it('still saves the job when AI skill extraction fails (best-effort), reporting to Sentry', async () => {
    m.generateObject.mockRejectedValue(new Error('gateway down'));
    expect(await postJob(input())).toEqual({ ok: true, data: JOB_ID });
    expect(m.jobCreate).toHaveBeenCalledTimes(1);
    await runAfterCallbacks(); // the failing extraction must not throw out of after()
    expect(m.captureException).toHaveBeenCalledWith(expect.any(Error), { tags: { jobId: JOB_ID } });
    // …and the later steps still ran.
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID);
  });

  it('still saves the job when the Algolia push fails (best-effort)', async () => {
    m.reindexJob.mockRejectedValue(new Error('algolia down'));
    expect(await postJob(input())).toEqual({ ok: true, data: JOB_ID });
    await runAfterCallbacks();
    expect(m.captureException).toHaveBeenCalledWith(expect.any(Error), { tags: { jobId: JOB_ID } });
  });

  it('attaches a chat area when createChatArea is set (JOB_UC_11)', async () => {
    await postJob(input({ createChatArea: true }));
    const area = m.jobCreate.mock.calls[0]![0].data.chatArea;
    expect(area.create.kind).toBe('JOB');
    expect(area.create.companyId).toBe('company1');
  });

  it('requires a Pro plan to create a job-specific chat area', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    await expect(postJob(input({ createChatArea: true }))).rejects.toThrow('UPGRADE_REQUIRED');
    expect(m.jobCreate).not.toHaveBeenCalled();
  });

  it('creates no chat area by default', async () => {
    await postJob(input());
    expect(m.jobCreate.mock.calls[0]![0].data.chatArea).toBeUndefined();
  });
});

describe('updateJob', () => {
  it("rejects editing another company's job (tenancy)", async () => {
    m.jobFindFirst.mockResolvedValue(null);
    await expect(updateJob(JOB_ID, input())).rejects.toThrow();
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('keeps the original publishedAt on re-saves of a published job', async () => {
    const first = new Date('2026-01-01T00:00:00Z');
    // Calls in order: tenancy check, then the title-uniqueness check (no dup).
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: first })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input({ publish: true }));
    expect(m.jobUpdate.mock.calls[0]![0].data.publishedAt).toBe(first);
  });

  it('stamps publishedAt on first publish of a draft', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: null })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input({ publish: true }));
    expect(m.jobUpdate.mock.calls[0]![0].data.publishedAt).toBeInstanceOf(Date);
  });

  it('republishes nothing when the company is revoked between the check and the write', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: null })
      .mockResolvedValueOnce(null);
    m.queryRaw.mockResolvedValue([{ verificationStatus: 'REJECTED' }]);
    expect(await updateJob(JOB_ID, input({ publish: true }))).toMatchObject({
      ok: false,
      error: 'Only verified companies can create job posts.',
    });
    expect(m.jobUpdate).not.toHaveBeenCalled();
    expect(m.afterCallbacks).toHaveLength(0);
  });

  it('reindexes and invalidates the JD, list, and company caches', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: new Date() })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input());
    await runAfterCallbacks();
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID);
    expect(m.updateTag).toHaveBeenCalledWith(`job:${JOB_ID}`);
    expect(m.updateTag).toHaveBeenCalledWith('jobs');
    expect(m.updateTag).toHaveBeenCalledWith('company:company1');
  });

  it('schedules background work via after() and force-refreshes the embedding when the JD text changed', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({
        id: JOB_ID,
        publishedAt: new Date(),
        title: 'Senior Rust Engineer',
        description: 'An older description that the edit replaces.',
        requirements: null,
      })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input({ publish: true }));
    expect(m.after).toHaveBeenCalledTimes(1);
    expect(m.embedJobPost).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(m.embedJobPost).toHaveBeenCalledWith(JOB_ID, { force: true });
  });

  it('keeps the existing embedding when the JD text is unchanged (idempotent re-save)', async () => {
    const unchanged = input();
    m.jobFindFirst
      .mockResolvedValueOnce({
        id: JOB_ID,
        publishedAt: new Date(),
        title: unchanged.title,
        description: unchanged.description,
        requirements: null, // form sends '' which normalizes to null
      })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, unchanged);
    await runAfterCallbacks();
    expect(m.embedJobPost).toHaveBeenCalledWith(JOB_ID, { force: false });
  });

  it('does not embed when the edit lands as a draft', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: null })
      .mockResolvedValueOnce(null);
    m.jobUpdate.mockResolvedValue({ id: JOB_ID, status: 'DRAFT', title: 'Senior Rust Engineer' });
    await updateJob(JOB_ID, input({ publish: false }));
    await runAfterCallbacks();
    expect(m.embedJobPost).not.toHaveBeenCalled();
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID); // deindexes the draft
  });

  it("rejects a duplicate title among the company's other live posts", async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: new Date() })
      .mockResolvedValueOnce({ id: 'other-job' });
    expect(await updateJob(JOB_ID, input())).toMatchObject({
      ok: false,
      error: expect.stringMatching('already have a job post'),
    });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('creates a chat area when the box is toggled on and none exists', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: new Date(), chatArea: null })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input({ createChatArea: true }));
    expect(m.jobUpdate.mock.calls[0]![0].data.chatArea.create.kind).toBe('JOB');
  });

  it('requires a Pro plan to create a chat area that does not yet exist', async () => {
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    m.jobFindFirst.mockResolvedValueOnce({ id: JOB_ID, publishedAt: new Date(), chatArea: null });
    await expect(updateJob(JOB_ID, input({ createChatArea: true }))).rejects.toThrow(
      'UPGRADE_REQUIRED',
    );
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('never recreates an existing chat area', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce({
        id: JOB_ID,
        publishedAt: new Date(),
        chatArea: { id: 'area1' },
      })
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input({ createChatArea: true }));
    expect(m.jobUpdate.mock.calls[0]![0].data.chatArea).toBeUndefined();
  });

  it('does not require Pro when the box is toggled on but an area already exists', async () => {
    // Not actually creating anything new — should succeed even on FREE.
    m.requireRole.mockResolvedValue({ id: 'company1', plan: 'FREE' });
    m.jobFindFirst
      .mockResolvedValueOnce({ id: JOB_ID, publishedAt: new Date(), chatArea: { id: 'area1' } })
      .mockResolvedValueOnce(null);
    await expect(updateJob(JOB_ID, input({ createChatArea: true }))).resolves.toEqual({
      ok: true,
      data: undefined,
    });
  });

  function savedRow(over: Record<string, unknown> = {}) {
    return {
      id: JOB_ID,
      publishedAt: new Date('2026-01-01T00:00:00Z'),
      chatArea: null,
      title: 'Senior Rust Engineer',
      description: 'Build fast, reliable distributed systems in Rust. Own services end to end.',
      requirements: null,
      industry: 'TECHNOLOGY',
      jobType: 'FULL_TIME',
      experienceLevel: 'SENIOR',
      workMode: 'REMOTE',
      location: 'Remote (EU)',
      salaryMin: 100000,
      salaryMax: 140000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'YEAR',
      locationCountry: 'DE',
      applicationDeadline: null,
      ...over,
    };
  }
  const PAST = '2020-01-01';
  const future = () => new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  it('closing a post spends no posting budget and does not re-extract skills', async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow()).mockResolvedValueOnce(null);
    m.postJobLimit.mockResolvedValue({ success: false });
    expect(await updateJob(JOB_ID, input({ closed: true }))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(m.jobUpdate.mock.calls[0]![0].data.status).toBe('CLOSED');
    await runAfterCallbacks();
    expect(m.postJobLimit).not.toHaveBeenCalled();
    expect(m.generateObject).not.toHaveBeenCalled();
  });

  it('rate-limits and re-extracts skills when the JD text changes', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce(savedRow({ description: 'An older description the edit replaces.' }))
      .mockResolvedValueOnce(null);
    await updateJob(JOB_ID, input());
    expect(m.postJobLimit).toHaveBeenCalledWith('company1');
    await runAfterCallbacks();
    expect(m.generateObject).toHaveBeenCalledTimes(1);
  });

  it('retries skill extraction on any save while the job has no linked skills', async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow()).mockResolvedValueOnce(null);
    m.jpsCount.mockResolvedValue(0);
    await updateJob(JOB_ID, input());
    await runAfterCallbacks();
    expect(m.postJobLimit).not.toHaveBeenCalled();
    expect(m.generateObject).toHaveBeenCalledTimes(1);
    expect(m.jpsCreateMany).toHaveBeenCalledTimes(1);
  });

  it('saves a job with no linked skills but skips the extraction retry once over its limit', async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow()).mockResolvedValueOnce(null);
    m.jpsCount.mockResolvedValue(0);
    m.skillRetryLimit.mockResolvedValue({ success: false });
    expect(await updateJob(JOB_ID, input({ closed: true }))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(m.jobUpdate.mock.calls[0]![0].data.status).toBe('CLOSED');
    await runAfterCallbacks();
    expect(m.skillRetryLimit).toHaveBeenCalledWith('company1');
    expect(m.generateObject).not.toHaveBeenCalled();
  });

  it('refuses a JD text edit once the daily posting budget is spent', async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow({ title: 'Junior Rust Engineer' }));
    m.postJobLimit.mockResolvedValue({ success: false });
    expect(await updateJob(JOB_ID, input())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/limit/i),
    });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('closes an expired post whose past deadline is unchanged', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce(savedRow({ applicationDeadline: new Date(PAST) }))
      .mockResolvedValueOnce(null);
    expect(await updateJob(JOB_ID, input({ applicationDeadline: PAST, closed: true }))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(m.jobUpdate.mock.calls[0]![0].data.status).toBe('CLOSED');
  });

  it("extends an expired post's deadline", async () => {
    const next = future();
    m.jobFindFirst
      .mockResolvedValueOnce(savedRow({ applicationDeadline: new Date(PAST) }))
      .mockResolvedValueOnce(null);
    expect(await updateJob(JOB_ID, input({ applicationDeadline: next }))).toEqual({
      ok: true,
      data: undefined,
    });
    expect(m.jobUpdate.mock.calls[0]![0].data.applicationDeadline).toEqual(new Date(next));
  });

  it('will not republish an expired post without a new deadline', async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow({ applicationDeadline: new Date(PAST) }));
    expect(await updateJob(JOB_ID, input({ applicationDeadline: PAST }))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/today or later/i),
    });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it("keeps an expired post's details frozen, even while closing it", async () => {
    m.jobFindFirst.mockResolvedValueOnce(savedRow({ applicationDeadline: new Date(PAST) }));
    const res = await updateJob(
      JOB_ID,
      input({ applicationDeadline: PAST, closed: true, location: 'Kampala' }),
    );
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/expired/i) });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('lets an expired post written without a country gain one while closing', async () => {
    m.jobFindFirst
      .mockResolvedValueOnce(
        savedRow({ applicationDeadline: new Date(PAST), locationCountry: null }),
      )
      .mockResolvedValueOnce(null);
    const res = await updateJob(JOB_ID, input({ applicationDeadline: PAST, closed: true }));
    expect(res).toEqual({ ok: true, data: undefined });
    expect(m.jobUpdate.mock.calls[0]![0].data).toMatchObject({
      status: 'CLOSED',
      locationCountry: 'DE',
    });
  });

  it("keeps an expired post's existing country frozen", async () => {
    m.jobFindFirst.mockResolvedValueOnce(
      savedRow({ applicationDeadline: new Date(PAST), locationCountry: 'UG' }),
    );
    const res = await updateJob(JOB_ID, input({ applicationDeadline: PAST, closed: true }));
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/expired/i) });
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });
});

describe('archiveJob', () => {
  it("rejects archiving another company's job (tenancy)", async () => {
    m.jobFindFirst.mockResolvedValue(null);
    await expect(archiveJob(JOB_ID)).rejects.toThrow();
    expect(m.jobUpdate).not.toHaveBeenCalled();
  });

  it('soft-deletes and marks the job ARCHIVED on the happy path', async () => {
    m.jobFindFirst.mockResolvedValue({ id: JOB_ID });
    await archiveJob(JOB_ID);
    const data = m.jobUpdate.mock.calls[0]![0].data;
    expect(data.status).toBe('ARCHIVED');
    expect(data.deletedAt).toBeInstanceOf(Date);
  });

  it("closes the deleted job's open applications and tells those candidates why", async () => {
    const live = { deletedAt: null };
    const applications = [
      {
        id: 'a1',
        jobPostId: JOB_ID,
        jobSeekerId: 'offer',
        status: 'OFFER_EXTENDED',
        jobSeeker: live,
      },
      { id: 'a2', jobPostId: JOB_ID, jobSeekerId: 'hired', status: 'HIRED', jobSeeker: live },
      { id: 'a3', jobPostId: JOB_ID, jobSeekerId: 'new', status: 'SUBMITTED', jobSeeker: live },
      { id: 'a4', jobPostId: JOB_ID, jobSeekerId: 'left', status: 'WITHDRAWN', jobSeeker: live },
      // A deleted account's row is left to retention, which deletes it.
      {
        id: 'a5',
        jobPostId: JOB_ID,
        jobSeekerId: 'gone',
        status: 'SUBMITTED',
        jobSeeker: { deletedAt: new Date('2026-11-01') },
      },
    ];
    m.appUpdateManyAndReturn.mockImplementation(fakeModel(applications).updateManyAndReturn);
    m.jobFindFirst.mockResolvedValue({ id: JOB_ID, title: 'Rust Engineer', applications });

    expect(await archiveJob(JOB_ID, { force: true })).toEqual({ ok: true, data: undefined });

    expect(applications.map((a) => a.status)).toEqual([
      'REJECTED',
      'HIRED',
      'REJECTED',
      'WITHDRAWN',
      'SUBMITTED',
    ]);
    const notices = m.txNotifCreateMany.mock.calls.flatMap((c) => c[0].data);
    expect(notices.map((n: { userId: string }) => n.userId)).toEqual(['offer', 'new']);
    expect(notices[0]).toMatchObject({
      kind: 'APPLICATION_STATUS_CHANGED',
      payload: { status: 'REJECTED', jobTitle: 'Rust Engineer' },
    });
    expect(notices[0].payload.message).toMatch(/deleted.*Rust Engineer.*application was closed/);
    expect(m.updateTag).toHaveBeenCalledWith('user:offer:applications');
  });

  it('de-indexes from Algolia via after(), never a floating promise', async () => {
    m.jobFindFirst.mockResolvedValue({ id: JOB_ID });
    await archiveJob(JOB_ID);
    expect(m.after).toHaveBeenCalledTimes(1);
    expect(m.reindexJob).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(m.reindexJob).toHaveBeenCalledWith(JOB_ID);
    expect(m.embedJobPost).not.toHaveBeenCalled();
  });
});
