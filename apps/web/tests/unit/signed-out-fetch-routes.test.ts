import { vi, describe, it, expect, beforeEach } from 'vitest';

// Routes that the browser calls with fetch(). A redirect to /sign-in is right for
// a page and wrong here: fetch follows it and hands the caller the sign-in page
// with a 200, which the export button saved as the person's data export. These
// run the real lib/auth over a mocked Clerk, so a signed-out request takes the
// same path it takes in production.

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  exportLimit: vi.fn(),
  bioLimit: vi.fn(),
  buildGdprExport: vi.fn(),
  streamText: vi.fn(),
}));

vi.mock('@clerk/nextjs/server', () => ({ auth: m.auth, currentUser: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: m.findUnique } } }));
vi.mock('@/lib/ratelimit', () => ({
  accountExportLimit: m.exportLimit,
  bioCoachLimit: m.bioLimit,
}));
vi.mock('@/workflows/gdpr-export.workflow', () => ({ buildGdprExport: m.buildGdprExport }));
vi.mock('@/lib/observability/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/ai/groq', () => ({
  aiModelFor: () => ({ model: {}, providerOptions: {} }),
  logAiCall: vi.fn(),
}));
vi.mock('ai', () => ({
  streamText: m.streamText,
  convertToModelMessages: async (x: unknown) => x,
}));

import { POST as exportData } from '@/app/api/v1/account/export/route';
import { POST as bioCoach } from '@/app/api/v1/ai/bio-coach/route';

// Clerk's redirectToSignIn() throws Next's redirect, which a route handler
// turns into a 307 to /sign-in.
const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
  digest: 'NEXT_REDIRECT;replace;/sign-in;307;',
});
const signedOut = () =>
  m.auth.mockResolvedValue({
    userId: null,
    redirectToSignIn: () => {
      throw redirect;
    },
  });
const signedInAs = (user: { id: string; userType: string }) => {
  m.auth.mockResolvedValue({ userId: 'clerk_1' });
  m.findUnique.mockResolvedValue({ ...user, deletedAt: null });
};

const askCoach = () =>
  bioCoach(
    new Request('http://t/api/v1/ai/bio-coach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }] }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.exportLimit.mockResolvedValue({ success: true });
  m.bioLimit.mockResolvedValue({ success: true });
  m.buildGdprExport.mockResolvedValue({
    filename: 'joblify-export.json',
    json: '{"user":{}}',
    counts: {},
  });
  m.streamText.mockReturnValue({ toUIMessageStreamResponse: () => new Response('stream') });
});

describe('POST /api/v1/account/export', () => {
  it('answers a lapsed session with 401 JSON, not a redirect to the sign-in page', async () => {
    signedOut();
    const res = await exportData();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
    expect(m.buildGdprExport).not.toHaveBeenCalled();
  });

  it('still sends a signed-in person their file', async () => {
    signedInAs({ id: 'u1', userType: 'JOB_SEEKER' });
    const res = await exportData();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('joblify-export.json');
  });
});

describe('POST /api/v1/ai/bio-coach', () => {
  it('answers a lapsed session with 401 JSON, not a redirect to the sign-in page', async () => {
    signedOut();
    const res = await askCoach();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
    expect(m.streamText).not.toHaveBeenCalled();
  });

  it('refuses a company account with 403 and serves a jobseeker', async () => {
    signedInAs({ id: 'c1', userType: 'COMPANY' });
    expect((await askCoach()).status).toBe(403);
    signedInAs({ id: 's1', userType: 'JOB_SEEKER' });
    expect(await (await askCoach()).text()).toBe('stream');
  });
});
