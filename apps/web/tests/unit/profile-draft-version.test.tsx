// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthHint } from '@/app/components/auth-hint';
import {
  ProfileForm,
  type ProfileFormValues,
} from '@/app/(authenticated)/jobseeker/profile/profile-form';
import { useProfileDraftStore } from '@/lib/stores/profile-draft';
import { useAuthHint } from '@/lib/stores/auth-hint';
import { DRAFT_OWNER_KEY } from '@/lib/stores/clear-drafts';
import { saveProfile } from '@/app/actions/profile';

vi.mock('@/app/actions/profile', () => ({ saveProfile: vi.fn() }));

// A draft records the server save it was typed against. One typed on a phone,
// then overtaken by a save from a laptop, must not be put back over the newer
// profile (and then saved over it).

const saved: ProfileFormValues = {
  profileType: 'EMPLOYABLE',
  headline: 'Saved on the laptop',
  bio: 'Bio',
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
  skillSlugs: [],
};

const headline = () => screen.getByRole('textbox', { name: 'Headline' }) as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(DRAFT_OWNER_KEY, 'alice');
  useProfileDraftStore.getState().clear();
  useAuthHint.setState({ userId: undefined });
  render(<AuthHint userId="alice" />);
});

afterEach(cleanup);

describe('ProfileForm draft', () => {
  it('discards a draft typed against an older save', () => {
    useProfileDraftStore.getState().update({ headline: 'Typed on the phone' }, 'save-1');
    render(<ProfileForm initial={saved} version="save-2" allSkills={[]} />);
    expect(headline().value).toBe('Saved on the laptop');
    expect(useProfileDraftStore.getState().draft).toEqual({});
  });

  it('restores a draft typed against the current save', () => {
    useProfileDraftStore.getState().update({ headline: 'Typed on the phone' }, 'save-2');
    render(<ProfileForm initial={saved} version="save-2" allSkills={[]} />);
    expect(headline().value).toBe('Typed on the phone');
  });

  it('stamps new typing with the save it started from', async () => {
    render(<ProfileForm initial={saved} version="save-2" allSkills={[]} />);
    await userEvent.type(headline(), '!');
    await waitFor(() =>
      expect(useProfileDraftStore.getState().draft.headline).toBe('Saved on the laptop!'),
    );
    expect(useProfileDraftStore.getState().baseVersion).toBe('save-2');
  });

  // reset() to the saved values notifies watch(), and the debounced write it
  // queues put the just-saved values straight back as a "restored draft".
  it.each([
    ['saving', 'Save profile'],
    ['discarding', 'Discard'],
  ])('leaves no draft behind after %s', async (_, button) => {
    vi.mocked(saveProfile).mockResolvedValue(undefined);
    render(
      <ProfileForm
        initial={{ ...saved, skillSlugs: ['go'] }}
        version="save-2"
        allSkills={[{ slug: 'go', label: 'Go' }]}
      />,
    );
    await userEvent.type(headline(), '!');
    await waitFor(() => expect(useProfileDraftStore.getState().draft.headline).toBeDefined());

    await userEvent.click(screen.getByRole('button', { name: button }));
    if (button === 'Save profile') expect(saveProfile).toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 600));
    expect(useProfileDraftStore.getState().draft).toEqual({});
  });
});
