'use client';

import { useId, useState, useTransition } from 'react';
import Link from 'next/link';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { saveWorkExperiences } from '@/app/actions/work-experience';
import { generateResume } from '@/app/actions/generate-resume';
import { Field, Input, Textarea } from '@/app/components/ui/form';
import { Button } from '@/app/components/ui/button';
import { FormSheet, SheetTitle } from '@/app/components/console/sheet';
import { DirtyBar } from '@/app/components/console/dirty-bar';
import { useHydrated } from '@/lib/use-hydrated';
import { savedValuesVersion, useFormDraft } from '@/lib/use-form-draft';
import { useWorkHistoryDraftStore } from '@/lib/stores/work-history-draft';
import { toast } from '@/lib/stores/ui';
import { errorMessage, unwrap } from '@/lib/action-result';
import { endsBeforeStart } from '@/lib/resume/date-order';
import { moveFocusFromRowAction } from '../../move-focus';

const EntrySchema = z
  .object({
    company: z.string().trim().min(1, 'Company is required').max(200),
    title: z.string().trim().min(1, 'Title is required').max(200),
    startDate: z.string().max(40).optional().or(z.literal('')),
    endDate: z.string().max(40).optional().or(z.literal('')),
    description: z.string().max(1000).optional().or(z.literal('')),
  })
  // Dates are free text on purpose (parsed résumés give "2021", "Jan 2022",
  // "Summer 2019", "Present"), so they are not rejected for their shape. The one
  // thing that is checkable whatever the spelling is the order of the years.
  .refine((e) => !endsBeforeStart(e.startDate, e.endDate), {
    path: ['endDate'],
    message: 'The end date is before the start date.',
  });
const FormSchema = z.object({ entries: z.array(EntrySchema).max(20) });
export type WorkHistoryFormValues = z.infer<typeof FormSchema>;
type FormValues = WorkHistoryFormValues;

const EMPTY_ENTRY = { company: '', title: '', startDate: '', endDate: '', description: '' };

export function ResumeBuilderForm({ initialEntries }: { initialEntries: FormValues['entries'] }) {
  const hydrated = useHydrated();
  const addId = useId();
  const [isSaving, startSaving] = useTransition();
  const [isGenerating, startGenerating] = useTransition();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resumeUrl, setResumeUrl] = useState<string | null>(null);
  // A restored draft is unsaved work, but reset() rebases RHF's dirty baseline
  // and would report the form as clean.
  const [restoredDraft, setRestoredDraft] = useState(false);
  const initial = { entries: initialEntries.length > 0 ? initialEntries : [EMPTY_ENTRY] };

  const {
    register,
    control,
    handleSubmit,
    watch,
    reset,
    formState: { errors, isDirty },
  } = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: initial,
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'entries' });

  // Restore on mount, then persist on a debounce. See lib/use-form-draft.ts.
  const discardDraft = useFormDraft({
    store: useWorkHistoryDraftStore,
    watch,
    reset,
    initial,
    version: savedValuesVersion(initialEntries),
    onRestore: () => setRestoredDraft(true),
  });
  const unsaved = isDirty || restoredDraft;

  function onSave(values: FormValues) {
    setError(null);
    setSaved(false);
    startSaving(async () => {
      try {
        await saveWorkExperiences(values.entries.filter((e) => e.company.trim() || e.title.trim()));
        // Re-baseline dirty-tracking against what was just saved — otherwise
        // isDirty stays permanently true for the rest of the session and
        // "Generate resume PDF" never re-enables.
        reset(values, { keepValues: true });
        discardDraft();
        setRestoredDraft(false);
        setSaved(true);
        toast.success('Work experience saved');
      } catch (err) {
        const message = errorMessage(err);
        setError(message);
        toast.error("Couldn't save", message);
      }
    });
  }

  function onGenerate() {
    setError(null);
    setResumeUrl(null);
    startGenerating(async () => {
      try {
        const resume = unwrap(await generateResume());
        // The authenticated download route — generated PDFs are private too.
        setResumeUrl(`/api/v1/resumes/${resume.id}/file`);
        toast.success('Resume generated', 'Your PDF is ready.');
      } catch (err) {
        const message = errorMessage(
          err,
          'Something went wrong on our side. Try again in a moment.',
        );
        setError(message);
        toast.error("Couldn't generate resume", message);
      }
    });
  }

  return (
    <FormSheet>
      <SheetTitle
        title="Resume builder"
        subtitle={
          <>
            Your headline, bio, skills, education, and certifications come from{' '}
            <Link href="/jobseeker/profile" className="text-brand underline">
              your profile
            </Link>
            . Add work history below, then generate a PDF.
          </>
        }
      />

      <form onSubmit={handleSubmit(onSave)} noValidate className="flex flex-col gap-4">
        <fieldset disabled={!hydrated} className="m-0 contents border-0 p-0">
          {fields.map((field, index) => (
            <div
              key={field.id}
              className="rounded-card border-border bg-surface-sunken/50 flex flex-col gap-3 border p-4"
            >
              <div className="border-border flex items-center justify-between gap-2 border-b pb-2">
                <span className="text-fg-muted text-[12px] font-semibold tracking-wider uppercase">
                  Experience #{index + 1}
                </span>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  data-row-action="remove-experience"
                  onClick={(e) => {
                    moveFocusFromRowAction(e.currentTarget, document.getElementById(addId));
                    remove(index);
                  }}
                >
                  Remove
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Company" required error={errors.entries?.[index]?.company?.message}>
                  <Input
                    defaultValue={field.company}
                    {...register(`entries.${index}.company`)}
                    autoComplete="organization"
                    placeholder="Acme Inc."
                  />
                </Field>
                <Field label="Title" required error={errors.entries?.[index]?.title?.message}>
                  <Input
                    defaultValue={field.title}
                    {...register(`entries.${index}.title`)}
                    autoComplete="organization-title"
                    placeholder="Software Engineer"
                  />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label="Start date"
                  hint="A month and year, or just a year — e.g. Jan 2022"
                  error={errors.entries?.[index]?.startDate?.message}
                >
                  <Input
                    defaultValue={field.startDate}
                    {...register(`entries.${index}.startDate`)}
                    autoComplete="off"
                    placeholder="Jan 2022"
                  />
                </Field>
                <Field
                  label="End date"
                  hint="Write Present if you still work here"
                  error={errors.entries?.[index]?.endDate?.message}
                >
                  <Input
                    defaultValue={field.endDate}
                    {...register(`entries.${index}.endDate`)}
                    autoComplete="off"
                    placeholder="Present"
                  />
                </Field>
              </div>
              <Field label="Description" error={errors.entries?.[index]?.description?.message}>
                <Textarea
                  defaultValue={field.description}
                  {...register(`entries.${index}.description`)}
                  rows={3}
                  placeholder="What did you do?"
                />
              </Field>
            </div>
          ))}

          <Button
            id={addId}
            type="button"
            variant="secondary"
            size="sm"
            className="self-start"
            onClick={() => append(EMPTY_ENTRY)}
          >
            + Add work experience
          </Button>

          {error && (
            <p role="alert" className="text-danger m-0">
              {error}
            </p>
          )}
          {saved && <p className="text-success m-0">Saved.</p>}

          {resumeUrl && (
            <p className="text-success m-0">
              Resume ready —{' '}
              <a href={resumeUrl} target="_blank" rel="noopener noreferrer" className="underline">
                open it
              </a>
              , or find it anytime in{' '}
              <Link href="/jobseeker/resumes" className="underline">
                My resumes
              </Link>
              .
            </p>
          )}

          <DirtyBar
            dirty={unsaved}
            saving={isSaving}
            onDiscard={() => {
              reset(initial);
              discardDraft();
              setRestoredDraft(false);
            }}
            saveLabel="Save work experience"
            savingLabel="Saving…"
          >
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={isGenerating}
              disabled={unsaved}
              title={unsaved ? 'Save your changes first' : undefined}
              onClick={onGenerate}
            >
              {isGenerating ? 'Generating…' : 'Generate resume PDF'}
            </Button>
          </DirtyBar>
        </fieldset>
      </form>
    </FormSheet>
  );
}
