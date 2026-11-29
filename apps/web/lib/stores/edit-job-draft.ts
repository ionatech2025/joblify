import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { PostJobFormValues } from '@/app/company/jobs/job-form-schema';

// Job edit form drafts, keyed by job: a recruiter who pages to the next job
// mid-edit gets the first job's unsaved changes back on returning to it.
// Cleared per job on a successful save. `baseVersion` is the saved job the
// draft was typed against (see useFormDraft).

export type EditJobDraft = Partial<PostJobFormValues>;

type EditJobDraftState = {
  byJob: Record<string, { draft: EditJobDraft; baseVersion?: string | null }>;
  update: (jobId: string, patch: EditJobDraft, baseVersion?: string | null) => void;
  clear: (jobId: string) => void;
};

export const useEditJobDraftStore = create<EditJobDraftState>()(
  persist(
    (set) => ({
      byJob: {},
      update: (jobId, patch, baseVersion) =>
        set((state) => ({
          byJob: {
            ...state.byJob,
            [jobId]: { draft: { ...state.byJob[jobId]?.draft, ...patch }, baseVersion },
          },
        })),
      clear: (jobId) =>
        set((state) => {
          const { [jobId]: _drop, ...rest } = state.byJob;
          return { byJob: rest };
        }),
    }),
    {
      name: 'joblify.edit-job-draft',
      storage: createJSONStorage(() => localStorage),
      version: 1,
    },
  ),
);

/** One job's draft, in the flat shape useFormDraft takes. */
export function editJobDraftStore(jobId: string) {
  return {
    getState: () => {
      const { byJob, update, clear } = useEditJobDraftStore.getState();
      return {
        draft: byJob[jobId]?.draft ?? {},
        baseVersion: byJob[jobId]?.baseVersion,
        update: (patch: EditJobDraft, baseVersion?: string | null) =>
          update(jobId, patch, baseVersion),
        clear: () => clear(jobId),
      };
    },
  };
}
