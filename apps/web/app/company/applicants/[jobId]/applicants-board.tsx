'use client';

import { useEffect, useId, useOptimistic, useRef, useState, useTransition } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Users } from 'lucide-react';
import type { ApplicationStatus } from '@prisma/client';
import { updateApplicantStatus, saveApplicantNote } from '@/app/actions/update-applicant-status';
import { Badge } from '@/app/components/ui/badge';
import { EmptyState } from '@/app/components/ui/empty-state';
import { Textarea } from '@/app/components/ui/form';
import { KanbanBoard, KanbanCard, KanbanColumn } from '@/app/components/console/kanban';
import {
  APPLICATION_STAGES as STAGES,
  CLOSED_APPLICATION_STATUSES as CLOSED,
  applicationStatusLabel,
  matchTone,
} from '@/lib/ui/status';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT, unwrap } from '@/lib/action-result';
import { cn } from '@/lib/cn';
import { TimeStamp } from '@/app/components/ui/timestamp';
import { StartChatButton } from '@/app/company/chats/[id]/start-chat-button';
import { CHAT_JOIN_STATUSES } from '@/lib/applications/transitions';

type Row = {
  id: string;
  status: ApplicationStatus;
  appliedAt: string;
  matchScore: number | null;
  coverLetter: string | null;
  recruiterNotes: string | null;
  resumeUrl: string;
  seeker: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    email: string;
    headline: string | null;
  };
};

type RowPatch = Pick<Row, 'id'> & Partial<Row>;

/**
 * Applicant pipeline.
 *
 * Two changes from the previous board, both about where control lives:
 *
 *  - Sort and the closed-stage toggle moved to the control panel. They were
 *    URL state rendered as form controls *inside* the board, which is why this
 *    component used to need `useSearchParams()` at all; the page now reads them
 *    and hands them down, and the rows arrive already ordered by the database.
 *  - Advancing a candidate is one click. It was a `<select>` of all eight
 *    statuses in every card — open, scan, pick the adjacent one — to express
 *    "move forward by one".
 */
export function ApplicantsBoard({
  applications,
  showClosed,
  chatAreaId = null,
  readOnly = false,
  hiddenClosed = 0,
}: {
  applications: Row[];
  showClosed: boolean;
  /** The job's chat area, when the company turned chat on. */
  chatAreaId?: string | null;
  /** A deleted or archived job: its applicants can be read, not moved or annotated. */
  readOnly?: boolean;
  /** Closed applications left off the board while closed stages are hidden. */
  hiddenClosed?: number;
}) {
  const [rows, patchRow] = useOptimistic(applications, (current, patch: RowPatch) =>
    current.map((r) => (r.id === patch.id ? { ...r, ...patch } : r)),
  );
  const [, startTransition] = useTransition();
  const notesHintId = useId();
  const stages = showClosed ? STAGES : STAGES.filter((s) => !CLOSED.includes(s.status));

  const focusAfterMove = useRef<string | null>(null);
  useEffect(() => {
    const id = focusAfterMove.current;
    if (!id) return;
    focusAfterMove.current = null;
    document.querySelector<HTMLElement>(`[data-stage-control="${id}"]`)?.focus();
  });

  function changeStatus(id: string, status: ApplicationStatus, seen: ApplicationStatus) {
    const order = stages.flatMap((s) =>
      s.status === 'WITHDRAWN' ? [] : rows.filter((r) => r.status === s.status),
    );
    const at = order.findIndex((r) => r.id === id);
    focusAfterMove.current = stages.some((s) => s.status === status)
      ? id
      : ((order[at + 1] ?? order[at - 1])?.id ?? null);

    startTransition(async () => {
      patchRow({ id, status });
      try {
        // Returns { ok:false } for an expected refusal (e.g. the candidate
        // withdrew); unwrap() routes it to the same handler as a thrown fault.
        unwrap(await updateApplicantStatus(id, status, seen));
        toast.success(
          `Moved to ${applicationStatusLabel(status)}`,
          'The applicant has been notified.',
        );
      } catch (err) {
        const message = errorMessage(err, SERVER_FAULT_SHORT);
        focusAfterMove.current = id;
        toast.error("Couldn't change the status", message);
      }
    });
  }

  if (rows.length === 0)
    return hiddenClosed > 0 ? (
      <EmptyState
        icon={<Users />}
        title="No open applicants"
        description={`${hiddenClosed} closed applicant${hiddenClosed === 1 ? ' is' : 's are'} hidden. Choose Show closed stages under Stages to see them.`}
      />
    ) : (
      <EmptyState
        icon={<Users />}
        title="No applicants yet"
        description="Applicants show up here the moment they apply, ranked by how well their resume matches this role."
      />
    );

  return (
    <>
      {/* GDPR Art. 15: notes about a candidate are their personal data, and
          the data export (workflows/gdpr-export.workflow.ts) includes them. */}
      <p id={notesHintId} className="text-fg-muted m-0 mb-2 text-[12px]">
        Notes are for your team, but the candidate can get a copy of these notes if they request
        their data.
      </p>
      <KanbanBoard>
        {stages.map((stage) => {
          const items = rows.filter((r) => r.status === stage.status);
          const scored = items.filter((r) => r.matchScore !== null);
          const avg =
            scored.length > 0
              ? Math.round(
                  (scored.reduce((n, r) => n + (r.matchScore ?? 0), 0) / scored.length) * 100,
                )
              : null;

          return (
            <KanbanColumn
              key={stage.status}
              title={stage.label}
              count={items.length}
              aggregate={avg === null ? undefined : `Avg match ${avg}%`}
              // Splitting the column by match strength turns "9 shortlisted" into
              // "9 shortlisted, and here's whether they're any good".
              segments={[
                {
                  tone: 'success',
                  label: 'strong match',
                  count: scored.filter((r) => matchTone(r.matchScore ?? 0) === 'success').length,
                },
                {
                  tone: 'warn',
                  label: 'partial match',
                  count: scored.filter((r) => matchTone(r.matchScore ?? 0) === 'warn').length,
                },
                {
                  tone: 'neutral',
                  label: 'low match',
                  count: scored.filter((r) => matchTone(r.matchScore ?? 0) === 'neutral').length,
                },
              ]}
            >
              {items.map((r) => (
                <ApplicantCard
                  key={r.id}
                  row={r}
                  notesHintId={notesHintId}
                  onStatus={changeStatus}
                  onPatch={patchRow}
                  readOnly={readOnly}
                  chatAreaId={chatAreaId}
                />
              ))}
            </KanbanColumn>
          );
        })}
      </KanbanBoard>
    </>
  );
}

function ApplicantCard({
  row,
  notesHintId,
  onStatus,
  onPatch,
  readOnly,
  chatAreaId,
}: {
  row: Row;
  notesHintId: string;
  onStatus: (id: string, s: ApplicationStatus, seen: ApplicationStatus) => void;
  onPatch: (patch: RowPatch) => void;
  readOnly: boolean;
  chatAreaId: string | null;
}) {
  const [openCover, setOpenCover] = useState(false);
  const serverNotes = row.recruiterNotes ?? '';
  const [notes, setNotes] = useState(serverNotes);
  const [savedNotes, setSavedNotes] = useState(serverNotes);
  if (serverNotes !== savedNotes && notes === savedNotes) {
    setSavedNotes(serverNotes);
    setNotes(serverNotes);
  }
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [, startTransition] = useTransition();

  function saveNote() {
    if (notes === savedNotes) return;
    const previous = savedNotes;
    setSavedNotes(notes);
    setNoteState('saving');
    startTransition(async () => {
      onPatch({ id: row.id, recruiterNotes: notes || null });
      try {
        await saveApplicantNote(row.id, notes);
        setNoteState('saved');
      } catch (err) {
        const message = errorMessage(err);
        setSavedNotes(previous);
        setNoteState('idle');
        toast.error("Couldn't save note", message);
      }
    });
  }

  const name =
    `${row.seeker.firstName ?? ''} ${row.seeker.lastName ?? ''}`.trim() || row.seeker.email;

  return (
    <KanbanCard>
      <div className="flex items-baseline justify-between gap-2">
        <strong className="text-fg min-w-0 truncate text-[13px]" title={name}>
          {name}
        </strong>
        {row.matchScore !== null && (
          <Badge tone={matchTone(row.matchScore)} className="shrink-0">
            {Math.round(row.matchScore * 100)}%
          </Badge>
        )}
      </div>
      {row.seeker.headline && (
        <p className="text-fg-subtle mt-0.5 truncate text-[11px]" title={row.seeker.headline}>
          {row.seeker.headline}
        </p>
      )}
      <p className="text-fg-subtle mt-0.5 text-[11px]">
        Applied <TimeStamp value={row.appliedAt} />
      </p>

      <div className="mt-1 flex gap-3 text-[11px]">
        <a
          href={row.resumeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-brand inline-flex items-center gap-1 underline"
        >
          Résumé
          <ExternalLink aria-hidden className="size-3" />
        </a>
        {row.coverLetter && (
          <button onClick={() => setOpenCover((o) => !o)} className="text-brand underline">
            {openCover ? 'Hide cover letter' : 'Cover letter'}
          </button>
        )}
      </div>

      {openCover && row.coverLetter && (
        <p className="rounded-control border-border bg-surface-sunken text-fg-muted mt-1 border p-1.5 text-[11px] whitespace-pre-wrap">
          {row.coverLetter}
        </p>
      )}

      {readOnly ? null : (
        <StageStepper
          id={row.id}
          current={row.status}
          name={name}
          onSelect={(status) => onStatus(row.id, status, row.status)}
        />
      )}

      {chatAreaId && !readOnly && CHAT_JOIN_STATUSES.includes(row.status) && (
        <div className="mt-1.5">
          <StartChatButton
            chatAreaId={chatAreaId}
            candidateId={row.seeker.id}
            name={name}
            label="Message"
          />
        </div>
      )}

      <Textarea
        readOnly={readOnly}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          setNoteState('idle');
        }}
        onBlur={saveNote}
        placeholder="Notes for your team…"
        rows={2}
        maxLength={5000}
        aria-label={`Notes for ${name}`}
        aria-describedby={notesHintId}
        className="mt-1.5 resize-y px-2 py-1 text-[12px]"
      />
      <span aria-live="polite" className="text-[11px]">
        {noteState === 'saving' && <span className="text-fg-subtle">Saving…</span>}
        {noteState === 'saved' && <span className="text-success">Saved</span>}
      </span>
    </KanbanCard>
  );
}

/**
 * Stage control for one card: back / forward by one, plus a dropdown to jump
 * anywhere in the pipeline. The arrows cover the overwhelmingly common action
 * in a single click; the dropdown covers rejecting, or skipping a stage.
 */
function StageStepper({
  id,
  current,
  name,
  onSelect,
}: {
  id: string;
  current: ApplicationStatus;
  name: string;
  onSelect: (status: ApplicationStatus) => void;
}) {
  const index = STAGES.findIndex((s) => s.status === current);
  const label = applicationStatusLabel(current);

  // WITHDRAWN belongs to the candidate: nobody else can enter or leave it
  // (lib/applications/transitions.ts), so there is nothing to step through.
  if (current === 'WITHDRAWN') {
    return <p className="mt-2 mb-0 text-[12px] text-fg-muted">Withdrawn by the candidate</p>;
  }

  function pick(status: ApplicationStatus) {
    if (status === current) return;
    const question =
      status === 'REJECTED'
        ? `Reject ${name}? They'll be emailed that they weren't selected.`
        : status === 'OFFER_EXTENDED' || status === 'HIRED'
          ? `Move ${name} to ${applicationStatusLabel(status)}? They'll be emailed that their application is now ${applicationStatusLabel(status)}.`
          : null;
    if (
      question &&
      !window.confirm(`${question} You can move them back later, but the email can't be unsent.`)
    ) {
      return;
    }
    onSelect(status);
  }

  const step = (delta: number) => {
    const next = STAGES[index + delta];
    return next && !CLOSED.includes(next.status) ? next.status : undefined;
  };
  const back = step(-1);
  const forward = step(1);

  const arrow =
    'grid size-6 shrink-0 place-items-center border border-border text-fg-muted transition-colors enabled:hover:bg-surface-sunken enabled:hover:text-fg disabled:opacity-35';

  return (
    <div className="mt-2 flex items-stretch gap-1">
      <button
        type="button"
        disabled={!back}
        onClick={() => back && pick(back)}
        aria-label={
          back ? `Move ${name} back to ${applicationStatusLabel(back)}` : 'No earlier stage'
        }
        className={cn(arrow, 'rounded-control')}
      >
        <ChevronLeft aria-hidden className="size-3.5" />
      </button>

      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          data-stage-control={id}
          className="border-border text-fg hover:bg-surface-sunken focus-visible:ring-brand rounded-control inline-flex min-w-0 flex-1 items-center justify-between gap-1 border px-2 py-0.5 text-[12px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none"
        >
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
          <span className="sr-only">Change stage for {name}</span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            sideOffset={4}
            align="start"
            className="o-console border-border bg-surface shadow-o-overlay rounded-card z-50 min-w-[11rem] border p-1"
          >
            {STAGES.filter((s) => s.status !== 'WITHDRAWN').map((s) => (
              <DropdownMenu.Item
                key={s.status}
                onSelect={() => pick(s.status)}
                className={cn(
                  'rounded-control data-highlighted:bg-surface-sunken cursor-pointer px-2 py-1 text-[12px] outline-none',
                  s.status === current ? 'text-fg font-semibold' : 'text-fg-muted',
                  s.status === 'REJECTED' && 'text-danger',
                )}
              >
                {s.label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <button
        type="button"
        disabled={!forward}
        onClick={() => forward && pick(forward)}
        aria-label={
          forward ? `Advance ${name} to ${applicationStatusLabel(forward)}` : 'No later stage'
        }
        className={cn(arrow, 'rounded-control')}
      >
        <ChevronRight aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
