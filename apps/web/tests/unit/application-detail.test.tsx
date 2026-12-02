// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as Navigation from 'next/navigation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/app/components/ui/toaster';
import { useUiStore } from '@/lib/stores/ui';
import { matches } from './helpers/fake-prisma';

// A candidate rereads what they applied for and where it stands, even after
// the job closed or was deleted. Nobody else can open it.

const APP_ID = '3f0c2b8e-1d4a-4c55-9b6e-2a7d9e1f0a11';
const RESUME_ID = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

const m = vi.hoisted(() => ({
  user: { id: 'sam' },
  rows: [] as Record<string, unknown>[],
  refresh: vi.fn(),
  withdrawApplication: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireRole: vi.fn(async () => m.user) }));
vi.mock('@/lib/db', () => ({
  db: {
    jobApplication: {
      findFirst: vi.fn(async ({ where }) => m.rows.find((r) => matches(r, where)) ?? null),
    },
  },
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ push: vi.fn(), refresh: m.refresh }),
  usePathname: () => `/jobseeker/applications/${APP_ID}`,
}));
vi.mock('@/app/actions/apply', () => ({ withdrawApplication: m.withdrawApplication }));

import ApplicationPage from '@/app/(authenticated)/jobseeker/applications/[id]/page';

type Job = {
  slug: string;
  title: string;
  description: string;
  location: string | null;
  status: string;
  deletedAt: Date | null;
  company: { deletedAt: Date | null; companyProfile: { companyName: string } | null };
};

function application(over: Record<string, unknown> = {}, job: Partial<Job> = {}) {
  return {
    id: APP_ID,
    jobSeekerId: 'sam',
    status: 'INTERVIEW_SCHEDULED',
    appliedAt: new Date('2026-01-10T09:00:00Z'),
    coverLetter: 'I have run payments systems for six years.\nHappy to talk.',
    resume: { id: RESUME_ID, title: 'Sam CV 2026.pdf', deletedAt: null },
    jobPost: {
      slug: 'platform-engineer',
      title: 'Platform Engineer',
      description: 'Run the platform that pays 2 million farmers.',
      location: 'Kampala',
      status: 'ARCHIVED',
      deletedAt: new Date('2026-02-01T00:00:00Z'),
      company: { deletedAt: null, companyProfile: { companyName: 'Globex' } },
      ...job,
    },
    ...over,
  };
}

async function open(id = APP_ID) {
  const page = await ApplicationPage({ params: Promise.resolve({ id }) });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Toaster />
      {page}
    </QueryClientProvider>,
  );
}

const text = () => document.body.textContent ?? '';

beforeEach(() => {
  m.user = { id: 'sam' };
  m.rows = [application()];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  m.refresh.mockReset();
  m.withdrawApplication.mockReset();
  useUiStore.setState({ toasts: [] });
});

describe('/jobseeker/applications/[id]', () => {
  it('shows a deleted job as the candidate applied to it, with the status the list uses', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Platform Engineer' })).toBeDefined();
    expect(text()).toContain('Globex');
    expect(text()).toContain('Kampala');
    expect(text()).toContain('Run the platform that pays 2 million farmers.');
    expect(text()).toContain('Interview scheduled');
    expect(document.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-01-10T09:00:00.000Z',
    );
    expect(text()).toContain('I have run payments systems for six years.');
    expect(text()).toMatch(/no longer listed/i);
    expect(document.querySelector('a[href="/jobs/platform-engineer"]')).toBeNull();
  });

  it('links the résumé that was sent to its download', async () => {
    await open();
    const link = screen.getByRole('link', { name: /Sam CV 2026\.pdf/ });
    expect(link.getAttribute('href')).toBe(`/api/v1/resumes/${RESUME_ID}/file`);
  });

  it('is not found for another candidate', async () => {
    m.user = { id: 'ada' };
    await expect(open()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('is not found for an id that is not an application id', async () => {
    await expect(open('not-a-uuid')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('links a job that is still listed to its public page', async () => {
    m.rows = [application({}, { status: 'PUBLISHED', deletedAt: null })];
    await open();
    expect(screen.getByRole('link', { name: /view the job posting/i }).getAttribute('href')).toBe(
      '/jobs/platform-engineer',
    );
    expect(text()).not.toMatch(/no longer listed/i);
  });

  it('offers no withdrawal once the application is closed', async () => {
    m.rows = [application({ status: 'REJECTED' })];
    await open();
    expect(text()).toContain('Not selected');
    expect(screen.queryByRole('button', { name: /withdraw/i })).toBeNull();
  });

  it('says a deleted résumé can no longer be downloaded', async () => {
    m.rows = [
      application({ resume: { id: RESUME_ID, title: 'Old CV.pdf', deletedAt: new Date() } }),
    ];
    await open();
    expect(text()).toContain('Old CV.pdf');
    expect(text()).toMatch(/deleted this résumé/i);
    expect(document.querySelector(`a[href="/api/v1/resumes/${RESUME_ID}/file"]`)).toBeNull();
  });

  it('says when no cover letter was sent', async () => {
    m.rows = [application({ coverLetter: null })];
    await open();
    expect(text()).toMatch(/did not include a cover letter/i);
  });

  it('withdraws from the status on screen, then shows the page again', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    m.withdrawApplication.mockResolvedValue({ ok: true, data: undefined });
    await open();
    await userEvent.click(screen.getByRole('button', { name: /withdraw/i }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Interview scheduled'));
    expect(m.withdrawApplication).toHaveBeenCalledWith(APP_ID, 'INTERVIEW_SCHEDULED');
    await waitFor(() => expect(text()).toContain('Application withdrawn'));
    expect(m.refresh).toHaveBeenCalled();
  });

  it('shows the reason a withdrawal was refused, and reloads the current status', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    m.withdrawApplication.mockResolvedValue({
      ok: false,
      error: 'This application changed before your withdrawal was saved.',
    });
    await open();
    await userEvent.click(screen.getByRole('button', { name: /withdraw/i }));
    await waitFor(() =>
      expect(text()).toContain('This application changed before your withdrawal was saved.'),
    );
    expect(m.refresh).toHaveBeenCalled();
  });
});
