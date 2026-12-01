// @vitest-environment jsdom
//
// What a person reads when a form's Server Action fails, delivered the way Next
// delivers it in production: a fault as the redacted paragraph with a digest, a
// dropped connection as a TypeError, an expired session or a success that
// navigates as a rejected NEXT_REDIRECT.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as Navigation from 'next/navigation';
import {
  ProfileForm,
  type ProfileFormValues,
} from '@/app/(authenticated)/jobseeker/profile/profile-form';
import { ResumeBuilderForm } from '@/app/(authenticated)/jobseeker/resumes/builder/builder-form';
import { useProfileDraftStore } from '@/lib/stores/profile-draft';
import { useWorkHistoryDraftStore } from '@/lib/stores/work-history-draft';
import { useUiStore } from '@/lib/stores/ui';

const m = vi.hoisted(() => ({
  saveProfile: vi.fn(),
  saveWorkExperiences: vi.fn(),
  generateResume: vi.fn(),
}));
vi.mock('@/app/actions/profile', () => ({ saveProfile: m.saveProfile }));
vi.mock('@/app/actions/work-experience', () => ({ saveWorkExperiences: m.saveWorkExperiences }));
vi.mock('@/app/actions/generate-resume', () => ({ generateResume: m.generateResume }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof Navigation>()),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const REDACTED = Object.assign(
  new Error(
    'An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.',
  ),
  { digest: '2817380120' },
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useProfileDraftStore.getState().clear();
  useWorkHistoryDraftStore.getState().clear();
  useUiStore.setState({ toasts: [] });
});

describe('ProfileForm', () => {
  const initial: ProfileFormValues = {
    profileType: 'EMPLOYABLE',
    headline: 'Backend engineer',
    bio: 'Builds payment systems.',
    yearsExperience: null,
    location: '',
    phone: '',
    desiredSalaryMin: null,
    desiredSalaryMax: null,
    desiredWorkMode: null,
    visibility: 'PRIVATE',
    careerInterest: '',
    availabilityHoursPerWeek: null,
    learningGoal: '',
    education: 'BSc',
    certifications: '',
    portfolioUrl: '',
    skillSlugs: ['go'],
  };

  it('does not blame Bio, Education or Skills for a server fault, and keeps the typing', async () => {
    m.saveProfile.mockRejectedValue(REDACTED);
    const user = userEvent.setup();
    render(
      <ProfileForm initial={initial} version="v1" allSkills={[{ slug: 'go', label: 'Go' }]} />,
    );
    const headline = screen.getByRole('textbox', { name: 'Headline' }) as HTMLInputElement;
    await user.type(headline, ' at Acme');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(/bio|education|skills/i);
    expect(alert.textContent).toMatch(/still here/i);
    expect(alert.textContent).toMatch(/try again/i);
    expect(headline.value).toBe('Backend engineer at Acme');
  });
});

describe('ResumeBuilderForm', () => {
  const entry = {
    company: 'Acme',
    title: 'Engineer',
    startDate: '2021',
    endDate: 'Present',
    description: '',
  };

  it('says why a résumé cannot be generated at the limit', async () => {
    m.generateResume.mockResolvedValue({
      ok: false,
      error: 'You can keep up to 10 résumés. Delete one to generate another.',
    });
    const user = userEvent.setup();
    render(<ResumeBuilderForm initialEntries={[entry]} />);
    await user.click(screen.getByRole('button', { name: 'Generate resume PDF' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'You can keep up to 10 résumés. Delete one to generate another.',
    );
  });

  it('keeps the work history and says to try again when saving fails', async () => {
    m.saveWorkExperiences.mockRejectedValue(REDACTED);
    const user = userEvent.setup();
    render(<ResumeBuilderForm initialEntries={[entry]} />);
    const title = screen.getByRole('textbox', { name: /title/i }) as HTMLInputElement;
    await user.type(title, ' II');
    await user.click(screen.getByRole('button', { name: 'Save work experience' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('Server Components');
    expect(alert.textContent).toMatch(/still here/i);
    expect(title.value).toBe('Engineer II');
  });
});
