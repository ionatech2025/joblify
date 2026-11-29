import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { WorkHistoryFormValues } from '@/app/(authenticated)/jobseeker/resumes/builder/builder-form';

// Résumé builder work-history draft. Survives accidental navigation and a save
// that a lapsed session sent to /sign-in; cleared on a successful save. Flat
// shape — a jobseeker has one work history. `baseVersion` is the saved history
// the draft was typed against (see useFormDraft).

export type WorkHistoryDraft = Partial<WorkHistoryFormValues>;

type WorkHistoryDraftState = {
  draft: WorkHistoryDraft;
  baseVersion?: string | null;
  update: (patch: WorkHistoryDraft, baseVersion?: string | null) => void;
  clear: () => void;
};

export const useWorkHistoryDraftStore = create<WorkHistoryDraftState>()(
  persist(
    (set) => ({
      draft: {},
      update: (patch, baseVersion) =>
        set((state) => ({ draft: { ...state.draft, ...patch }, baseVersion })),
      clear: () => set({ draft: {}, baseVersion: undefined }),
    }),
    {
      name: 'joblify.work-history-draft',
      storage: createJSONStorage(() => localStorage),
      version: 1,
    },
  ),
);
