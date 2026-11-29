import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { prerender } from 'react-dom/static';

const m = vi.hoisted(() => ({
  requireUser: vi.fn(),
  companyFindUnique: vi.fn(),
  seekerProfileFindUnique: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireUser: m.requireUser }));
vi.mock('@/lib/db', () => ({
  db: {
    companyProfile: { findUnique: m.companyFindUnique },
    jobSeekerProfile: { findUnique: m.seekerProfileFindUnique },
  },
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/employer-setup',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/(authenticated)/employer-setup/employer-setup-form', () => ({
  EmployerSetupForm: () => <form aria-label="Company profile" />,
}));
vi.mock('@/app/company/settings/company-settings-form', () => ({
  CompanySettingsForm: () => null,
}));

import EmployerSetupPage from '@/app/(authenticated)/employer-setup/page';

async function html(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

beforeEach(() => {
  vi.clearAllMocks();
  m.companyFindUnique.mockResolvedValue(null);
  m.seekerProfileFindUnique.mockResolvedValue(null);
});

describe('/employer-setup', () => {
  it('shows the company form to a new account with no jobseeker profile', async () => {
    m.requireUser.mockResolvedValue({ id: 'u1', userType: 'JOB_SEEKER', phone: null });
    const out = await html(await EmployerSetupPage());
    expect(out).toContain('aria-label="Company profile"');
  });

  it('tells a jobseeker with a profile to hire from a separate account, with no form', async () => {
    m.requireUser.mockResolvedValue({ id: 'u1', userType: 'JOB_SEEKER', phone: null });
    m.seekerProfileFindUnique.mockResolvedValue({ id: 'p1' });
    const out = await html(await EmployerSetupPage());
    expect(out).toMatch(/separate account/);
    expect(out).not.toContain('aria-label="Company profile"');
  });

  it('tells an admin to hire from a separate account, with no form', async () => {
    m.requireUser.mockResolvedValue({ id: 'a1', userType: 'ADMIN', phone: null });
    const out = await html(await EmployerSetupPage());
    expect(out).toMatch(/separate account/);
    expect(out).not.toContain('aria-label="Company profile"');
  });
});
