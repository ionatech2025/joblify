import { vi, describe, it, expect, beforeEach } from 'vitest';
import { matches } from './helpers/fake-prisma';

// Who may read a résumé. A storage URL opens nothing (private store); this
// route is where the decision is made, so every denial path is tested.

const m = vi.hoisted(() => ({
  currentUser: vi.fn(),
  limit: vi.fn(),
  resumeFindUnique: vi.fn(),
  appFindFirst: vi.fn(),
  openBlobStream: vi.fn(),
  readBlobBytes: vi.fn(),
  applications: [] as unknown[],
}));

vi.mock('@/lib/auth', () => ({ currentUser: m.currentUser }));
vi.mock('@/lib/ratelimit', () => ({ resumeDownloadLimit: m.limit }));
vi.mock('@/lib/db', () => ({
  db: {
    resume: { findUnique: m.resumeFindUnique },
    jobApplication: { findFirst: m.appFindFirst },
  },
}));
vi.mock('@/lib/storage/blob', () => ({
  RESUME_MIME: [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  openBlobStream: m.openBlobStream,
  readBlobBytes: m.readBlobBytes,
}));
vi.mock('@/lib/observability/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

import { GET } from '@/app/api/v1/resumes/[id]/file/route';

const RID = '11111111-1111-4111-8111-111111111111';
const params = { params: Promise.resolve({ id: RID }) };
const req = () => new Request(`http://t/api/v1/resumes/${RID}/file`);

const RESUME = {
  id: RID,
  userId: 'owner',
  title: 'Jane “CV”.pdf',
  fileBlobUrl: 'https://s.private.blob.vercel-storage.com/resumes/owner/cv-ab.pdf',
  fileMime: 'application/pdf',
  deletedAt: null as Date | null,
  user: { deletedAt: null as Date | null },
};

const COMPANY = { id: 'company-1', userType: 'COMPANY' };
const DELETED_AT = new Date('2026-11-28T00:00:00Z');

function application(
  jobPost: { id?: string; deletedAt?: Date | null; reports?: Array<{ status: string }> } = {},
) {
  return {
    id: `app-${jobPost.id ?? 'job-1'}`,
    resumeId: RID,
    status: 'SUBMITTED',
    jobPost: { companyId: COMPANY.id, deletedAt: null, reports: [], ...jobPost },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.limit.mockResolvedValue({ success: true });
  m.resumeFindUnique.mockResolvedValue({ ...RESUME });
  m.applications = [];
  m.appFindFirst.mockImplementation(
    async ({ where }) => m.applications.find((a) => matches(a, where)) ?? null,
  );
  m.openBlobStream.mockResolvedValue({
    stream: new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('%PDF-1.4'));
        c.close();
      },
    }),
    contentType: 'application/pdf',
  });
});

describe('GET /api/v1/resumes/[id]/file', () => {
  it('401s an anonymous caller', async () => {
    m.currentUser.mockResolvedValue(null);
    expect((await GET(req(), params)).status).toBe(401);
    expect(m.resumeFindUnique).not.toHaveBeenCalled();
  });

  it('serves the owner — as a download, never inline', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('%PDF-1.4');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="/);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('hides a résumé from its owner once they deleted it', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    m.resumeFindUnique.mockResolvedValue({ ...RESUME, deletedAt: new Date() });
    expect((await GET(req(), params)).status).toBe(404);
  });

  it('serves a company that received it with a live application', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.applications = [application()];
    expect((await GET(req(), params)).status).toBe(200);
  });

  it('404s the company once the candidate withdrew that application', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.applications = [{ ...application(), status: 'WITHDRAWN' }];
    expect((await GET(req(), params)).status).toBe(404);
  });

  it.each([
    ['a job the company deleted itself', application({ deletedAt: DELETED_AT })],
    ['a job whose report was dismissed', application({ reports: [{ status: 'DISMISSED' }] })],
  ])('still serves the company a résumé sent to %s', async (_label, sent) => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.applications = [sent];
    expect((await GET(req(), params)).status).toBe(200);
  });

  it('404s the company once an admin removed the job after a report', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.applications = [application({ deletedAt: DELETED_AT, reports: [{ status: 'ACTIONED' }] })];
    expect((await GET(req(), params)).status).toBe(404);
    expect(m.openBlobStream).not.toHaveBeenCalled();
  });

  it('still serves it through the same candidate applying to another of its jobs', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.applications = [
      application({ deletedAt: DELETED_AT, reports: [{ status: 'ACTIONED' }] }),
      application({ id: 'job-2' }),
    ];
    expect((await GET(req(), params)).status).toBe(200);
  });

  it('still serves the company a résumé the owner has since deleted (they received that copy)', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.resumeFindUnique.mockResolvedValue({ ...RESUME, deletedAt: new Date() });
    m.applications = [application()];
    expect((await GET(req(), params)).status).toBe(200);
  });

  it('404s the company once the candidate has deleted their account', async () => {
    m.currentUser.mockResolvedValue(COMPANY);
    m.resumeFindUnique.mockResolvedValue({ ...RESUME, user: { deletedAt: DELETED_AT } });
    m.applications = [application()];
    expect((await GET(req(), params)).status).toBe(404);
    expect(m.openBlobStream).not.toHaveBeenCalled();
  });

  it.each([
    ['another company with no application', { id: 'company-2', userType: 'COMPANY' }],
    ['another job seeker', { id: 'seeker-2', userType: 'JOB_SEEKER' }],
    [
      'an admin (the verification queue never needs a candidate’s document)',
      { id: 'a1', userType: 'ADMIN' },
    ],
  ])('404s %s — and does not reveal that the id exists', async (_label, user) => {
    m.currentUser.mockResolvedValue(user);
    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    expect(m.openBlobStream).not.toHaveBeenCalled();
  });

  it('404s a malformed id without touching the database', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    const res = await GET(req(), { params: Promise.resolve({ id: '../../etc/passwd' }) });
    expect(res.status).toBe(404);
    expect(m.resumeFindUnique).not.toHaveBeenCalled();
  });

  it('is rate limited', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    m.limit.mockResolvedValue({ success: false });
    expect((await GET(req(), params)).status).toBe(429);
  });

  it('never reflects a stored content type outside the allow-list', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    m.resumeFindUnique.mockResolvedValue({ ...RESUME, fileMime: 'text/html' });
    const res = await GET(req(), params);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });

  it('cannot be header-injected through the title', async () => {
    m.currentUser.mockResolvedValue({ id: 'owner', userType: 'JOB_SEEKER' });
    m.resumeFindUnique.mockResolvedValue({ ...RESUME, title: 'x"\r\nSet-Cookie: pwn=1' });
    const res = await GET(req(), params);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-disposition')).not.toMatch(/[\r\n]/);
  });

  // The links to this route are plain navigations, so a failure replaced the
  // page (or opened a tab) showing {"error":"not found"}.
  describe('a failure opened as a page', () => {
    const navigation = () =>
      new Request(`http://t/api/v1/resumes/${RID}/file`, {
        headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      });
    const seeker = { id: 'owner', userType: 'JOB_SEEKER' };

    it.each([
      ['a lapsed session', 401, () => m.currentUser.mockResolvedValue(null), /session has ended/i],
      [
        'a résumé it may not read',
        404,
        () => m.currentUser.mockResolvedValue({ id: 'seeker-2', userType: 'JOB_SEEKER' }),
        /no longer available/i,
      ],
      [
        'the rate limit',
        429,
        () => {
          m.currentUser.mockResolvedValue(seeker);
          m.limit.mockResolvedValue({ success: false });
        },
        /wait a few minutes/i,
      ],
      [
        'a store that cannot be read',
        502,
        () => {
          m.currentUser.mockResolvedValue(seeker);
          m.openBlobStream.mockRejectedValue(new Error('blob down'));
        },
        /try again/i,
      ],
    ])('explains %s in a page, not JSON', async (_label, status, arrange, says) => {
      arrange();
      const res = await GET(navigation(), params);
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toMatch(/^text\/html/);
      const html = await res.text();
      expect(html).toMatch(says);
      expect(html).not.toContain('{"error"');
    });

    it('links a lapsed session to sign-in and back to the file', async () => {
      m.currentUser.mockResolvedValue(null);
      const html = await (await GET(navigation(), params)).text();
      expect(html).toContain(
        `href="/sign-in?redirect_url=${encodeURIComponent(`/api/v1/resumes/${RID}/file`)}"`,
      );
    });

    it('cannot be made to write markup through the path it links back to', async () => {
      m.currentUser.mockResolvedValue(seeker);
      m.limit.mockResolvedValue({ success: false });
      const res = await GET(
        new Request('http://t/api/v1/resumes/"><script>alert(1)</script>/file', {
          headers: { accept: 'text/html' },
        }),
        params,
      );
      expect(await res.text()).not.toContain('<script');
    });

    it('still answers a fetch caller with JSON', async () => {
      m.currentUser.mockResolvedValue(null);
      const res = await GET(req(), params);
      expect(await res.json()).toEqual({ error: 'unauthenticated' });
    });
  });
});
