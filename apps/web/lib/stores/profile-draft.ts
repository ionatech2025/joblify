import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { ProfileFormValues } from '@/app/(authenticated)/jobseeker/profile/profile-form';

// Jobseeker profile form draft. Survives accidental navigation (back button,
// closed tab); cleared on successful save. Flat shape — a user has exactly one
// profile, so no keying is needed. `baseVersion` is the profile save the draft
// was typed against; useFormDraft discards the draft once the profile has
// been saved again since (from another device or tab).

export type ProfileDraft = Partial<ProfileFormValues>;

type ProfileDraftState = {
  draft: ProfileDraft;
  baseVersion?: string | null;
  update: (patch: ProfileDraft, baseVersion?: string | null) => void;
  clear: () => void;
};

export const useProfileDraftStore = create<ProfileDraftState>()(
  persist(
    (set) => ({
      draft: {},
      update: (patch, baseVersion) =>
        set((state) => ({ draft: { ...state.draft, ...patch }, baseVersion })),
      clear: () => set({ draft: {}, baseVersion: undefined }),
    }),
    {
      name: 'joblify.profile-draft',
      storage: createJSONStorage(() => localStorage),
      version: 1,
    },
  ),
);
