'use client';

import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { JobPostStatus } from '@prisma/client';
import { Trash2 } from 'lucide-react';
import { updateJob, archiveJob } from '@/app/actions/post-job';
import { JobFormFields } from '@/app/company/jobs/job-form-fields';
import { PostJobFormSchema, type PostJobFormValues } from '@/app/company/jobs/job-form-schema';
import { FormSheet } from '@/app/components/console/sheet';
import { DirtyBar } from '@/app/components/console/dirty-bar';
import { useHydrated } from '@/lib/use-hydrated';
import { savedValuesVersion, useFormDraft } from '@/lib/use-form-draft';
import { editJobDraftStore } from '@/lib/stores/edit-job-draft';
import { toast } from '@/lib/stores/ui';
import { unwrap } from '@/lib/action-result';

export function EditJobForm({
  jobId,
  initial,
  status,
}: {
  jobId: string;
  initial: PostJobFormValues;
  status: JobPostStatus;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [isPending, startTransition] = useTransition();
  const [isDeleting, startDelete] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // A restored draft is unsaved work, but reset() rebases RHF's dirty baseline
  // and would report the form as clean.
  const [restoredDraft, setRestoredDraft] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    watch,
    reset,
    setValue,
    formState: { errors, isDirty },
  } = useForm<PostJobFormValues>({
    resolver: zodResolver(PostJobFormSchema),
    defaultValues: initial,
  });

  // Restore on mount, then persist on a debounce. See lib/use-form-draft.ts.
  // Versioned by the saved values, not updatedAt, which every page view moves.
  const draftStore = useMemo(() => editJobDraftStore(jobId), [jobId]);
  const discardDraft = useFormDraft({
    store: draftStore,
    watch,
    reset,
    initial,
    version: savedValuesVersion(initial),
    onRestore: () => setRestoredDraft(true),
  });

  // useWatch, not watch(): watch() returns a fresh function on every render
  // that React Compiler cannot memoize, which bailed this component out of
  // compilation entirely.
  const publish = useWatch({ control, name: 'publish' }) ?? false;
  const closed = useWatch({ control, name: 'closed' }) ?? false;

  function onDelete() {
    if (isDeleting) return;
    if (
      !window.confirm(
        'Delete this job post? It comes out of search and stops taking applications. Its open applications are closed and those candidates are told. The post moves to Archived, where you can still read its applicants.',
      )
    ) {
      return;
    }
    setError(null);
    startDelete(async () => {
      try {
        unwrap(await archiveJob(jobId, { force: true }));
        toast.success('Job post deleted');
        router.push('/company/jobs');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to delete job post.';
        setError(message);
        toast.error("Couldn't delete job post", message);
      }
    });
  }

  function onSubmit(values: PostJobFormValues) {
    setError(null);
    startTransition(async () => {
      try {
        unwrap(await updateJob(jobId, values));
        // Rebase the dirty baseline onto what was just saved, so the bar flips
        // back to "All changes saved" instead of staying dirty forever.
        reset(values);
        discardDraft();
        setRestoredDraft(false);
        router.refresh();
        toast.success('Job post updated');
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to save changes.';
        setError(message);
        toast.error("Couldn't save changes", message);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      <fieldset disabled={!hydrated} className="m-0 contents border-0 p-0">
        <FormSheet>
          <JobFormFields
            register={register}
            errors={errors}
            publish={publish}
            onPublishChange={(next) => setValue('publish', next, { shouldDirty: true })}
            closed={closed}
            onClosedChange={(next) => setValue('closed', next, { shouldDirty: true })}
            status={status}
            defaults={initial}
          />

          {error && (
            <p role="alert" className="text-danger mt-4 text-[13px]">
              {error}
            </p>
          )}

          <DirtyBar
            dirty={isDirty || restoredDraft}
            saving={isPending}
            onDiscard={() => {
              reset(initial);
              discardDraft();
              setRestoredDraft(false);
            }}
            saveLabel="Save changes"
          >
            <button
              type="button"
              aria-disabled={isDeleting || undefined}
              aria-busy={isDeleting || undefined}
              onClick={onDelete}
              className="border-danger/30 text-danger hover:bg-danger-subtle focus-visible:ring-danger rounded-control inline-flex items-center gap-1.5 border px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none aria-disabled:cursor-wait aria-disabled:opacity-70"
            >
              <Trash2 aria-hidden className="size-3.5" />
              {isDeleting ? 'Deleting…' : 'Delete'}
            </button>
          </DirtyBar>
        </FormSheet>
      </fieldset>
    </form>
  );
}
