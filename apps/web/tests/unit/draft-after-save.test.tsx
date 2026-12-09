// @vitest-environment jsdom
//
// A long form's draft exists until the work is saved. Clearing the store and
// then calling reset() (or leaving a debounced write pending) put the saved
// values straight back, so the next visit "restored" work that was already
// saved, over whatever the server holds by then.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { ReactElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type * as Navigation from 'next/navigation';
import { PostJobForm } from '@/app/company/jobs/new/post-job-form';
import { CompanySettingsForm } from '@/app/company/settings/company-settings-form';
import { EmployerSetupForm } from '@/app/(authenticated)/employer-setup/employer-setup-form';
import { usePostJobDraftStore } from '@/lib/stores/post-job-draft';
import { useCompanySettingsDraftStore } from '@/lib/stores/company-settings-draft';
import { useEmployerSetupDraftStore } from '@/lib/stores/employer-setup-draft';

const m = vi.hoisted(() => ({
  postJob: vi.fn(),
  updateCompanyProfile: vi.fn(),
  createCompanyProfile: vi.fn(),
}));
vi.mock('@/app/actions/post-job', () => ({
  postJob: m.postJob,
  updateJob: vi.fn(),
  archiveJob: vi.fn(),
}));
vi.mock('@/app/actions/company', () => ({
  updateCompanyProfile: m.updateCompanyProfile,
  createCompanyProfile: m.createCompanyProfile,
}));
vi.mock('@/app/actions/uploads', () => ({ uploadLogoDirect: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const stores = [usePostJobDraftStore, useCompanySettingsDraftStore, useEmployerSetupDraftStore];

const forms: Array<{
  name: string;
  store: (typeof stores)[number];
  action: (typeof m)[keyof typeof m];
  ui: () => ReactElement;
  type: (user: UserEvent) => Promise<void>;
  save: string;
}> = [
  {
    name: 'post a job',
    store: usePostJobDraftStore,
    action: m.postJob,
    ui: () => <PostJobForm />,
    type: async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Backend Engineer');
      await user.type(screen.getByRole('textbox', { name: 'Description' }), 'x'.repeat(60));
      await user.type(screen.getByRole('textbox', { name: 'Country' }), 'UG');
    },
    save: 'Post job',
  },
  {
    name: 'company settings',
    store: useCompanySettingsDraftStore,
    action: m.updateCompanyProfile,
    ui: () => (
      <CompanySettingsForm
        logoUrl={null}
        verificationStatus="PENDING"
        initial={{
          companyName: 'Acme Robotics',
          industry: 'TECHNOLOGY',
          companySize: 'SIZE_11_50',
          description: 'Building autonomous warehouse systems since 2021.',
          website: 'https://acme-robotics.example',
        }}
      />
    ),
    type: (user) => user.type(screen.getByRole('textbox', { name: 'Contact person' }), 'Grace'),
    save: 'Save changes',
  },
  {
    name: 'employer setup',
    store: useEmployerSetupDraftStore,
    action: m.createCompanyProfile,
    ui: () => <EmployerSetupForm />,
    type: async (user) => {
      await user.type(screen.getByRole('textbox', { name: 'Company name' }), 'Acme');
      await user.type(
        screen.getByRole('textbox', { name: 'About the company' }),
        'We build warehouse robots for East Africa.',
      );
    },
    save: 'Create company & continue',
  },
];

beforeEach(() => {
  m.postJob.mockResolvedValue({ ok: true, data: 'job_1' });
  m.updateCompanyProfile.mockResolvedValue({ ok: true, data: undefined });
  m.createCompanyProfile.mockResolvedValue({ ok: true, data: undefined });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const store of stores) store.getState().clear();
  localStorage.clear();
});

const debounceWindow = () => new Promise((r) => setTimeout(r, 600));

describe.each(forms)('$name', (f) => {
  it.each([['saving'], ['discarding']])(
    'leaves no draft behind after %s',
    async (how) => {
      const user = userEvent.setup();
      render(f.ui());
      await f.type(user);
      await user.click(screen.getByRole('button', { name: how === 'saving' ? f.save : 'Discard' }));
      if (how === 'saving') expect(f.action).toHaveBeenCalled();
      await debounceWindow();
      expect(f.store.getState().draft).toEqual({});
    },
    20_000,
  );
});
