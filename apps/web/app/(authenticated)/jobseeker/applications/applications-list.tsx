'use client';

import Link from 'next/link';
import { Briefcase } from 'lucide-react';
import type { ApplicationStatus } from '@prisma/client';
import {
  useApplications,
  useWithdrawApplication,
  withdrawConfirmation,
  type ApplicationListItem,
} from '@/lib/query/applications';
import { Badge } from '@/app/components/ui/badge';
import { EmptyState } from '@/app/components/ui/empty-state';
import { buttonClasses } from '@/app/components/ui/button';
import { ListView, type ListColumn } from '@/app/components/console/list-view';
import {
  applicationStatusLabel,
  applicationStatusTone,
  matchTone,
  CLOSED_APPLICATION_STATUSES,
} from '@/lib/ui/status';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';
import { TimeStamp } from '@/app/components/ui/timestamp';
import { moveFocusFromRowAction } from '../move-focus';

/**
 * The jobseeker's application pipeline, as a dense list rather than a stack of
 * cards — one row per application instead of one 100px card, so a real history
 * fits on a screen.
 *
 * The status filter is written by the control-panel filter menu the page
 * renders server-side, and runs in the query on the server: the list loads only
 * the newest applications, so filtering in memory would hide an older interview.
 * The rows stay in the react-query cache because this list refetches in the
 * background and withdraws optimistically.
 */
export function ApplicationsList({
  userId,
  status = null,
  initialData,
  total,
}: {
  userId: string;
  status?: ApplicationStatus | null;
  initialData: ApplicationListItem[];
  /** How many match the filter, so a truncated load can say so. */
  total: number;
}) {
  const { data, isFetching } = useApplications(userId, status, initialData);
  const withdraw = useWithdrawApplication(userId);
  const items = data ?? initialData;

  function onWithdraw(a: ApplicationListItem, button: HTMLButtonElement) {
    if (withdraw.isPending) return;
    if (!window.confirm(withdrawConfirmation(a))) return;
    moveFocusFromRowAction(button, button.closest('tr')?.querySelector('a'));
    withdraw.mutate(a, {
      onSuccess: () => toast.success('Application withdrawn'),
      onError: (err) => toast.error("Couldn't withdraw", errorMessage(err, SERVER_FAULT_SHORT)),
    });
  }

  if (items.length === 0 && !status) {
    return (
      <EmptyState
        icon={<Briefcase />}
        title="No applications yet"
        description="Every role you apply to shows up here, with its status as the company moves it through their pipeline."
        action={
          <Link href="/jobs" className={`${buttonClasses()} no-underline`}>
            Find a role
          </Link>
        }
      />
    );
  }

  const columns: ListColumn<ApplicationListItem>[] = [
    {
      key: 'role',
      header: 'Role',
      cell: (a) => (
        <Link
          href={`/jobseeker/applications/${a.id}`}
          className="text-fg font-medium no-underline hover:underline"
        >
          {a.jobTitle}
        </Link>
      ),
      aggregate: () => `${items.length} shown`,
    },
    {
      key: 'company',
      header: 'Company',
      hideBelow: 'sm',
      cell: (a) => <span className="text-fg-muted">{a.companyName}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (a) => (
        <Badge tone={applicationStatusTone(a.status)}>{applicationStatusLabel(a.status)}</Badge>
      ),
    },
    {
      key: 'match',
      header: 'Match',
      align: 'end',
      hideBelow: 'md',
      cell: (a) =>
        a.matchScore === null ? (
          <span className="text-fg-subtle">—</span>
        ) : (
          <Badge tone={matchTone(a.matchScore)}>{Math.round(a.matchScore * 100)}%</Badge>
        ),
    },
    {
      key: 'applied',
      header: 'Applied',
      align: 'end',
      hideBelow: 'sm',
      cell: (a) => <TimeStamp value={a.appliedAt} className="text-fg-muted" />,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      cell: (a) =>
        CLOSED_APPLICATION_STATUSES.includes(a.status) ? null : (
          <button
            type="button"
            data-row-action="withdraw"
            onClick={(e) => onWithdraw(a, e.currentTarget)}
            aria-disabled={withdraw.isPending || undefined}
            // min-h-8 inline-flex: the text link was 59x20 px, under the 24 px floor
            // of WCAG 2.5.8 (target size) on desktop and phones alike.
            className="text-danger -mx-1 inline-flex min-h-8 items-center px-1 hover:underline aria-disabled:opacity-50"
          >
            Withdraw
          </button>
        ),
    },
  ];

  return (
    <>
      {total > items.length && (
        <p className="text-warn bg-warn-subtle rounded-card border-warn/25 mb-2 border px-2.5 py-1.5 text-[12px]">
          Showing your {items.length} most recent applications of {total}.
          {status ? null : ' Filter by status to narrow the list.'}
        </p>
      )}
      {items.length === 0 ? (
        <EmptyState
          icon={<Briefcase />}
          title="No applications at this status"
          description="Nothing in your history matches that filter yet."
          action={
            <Link href="/jobseeker/applications" className={`${buttonClasses()} no-underline`}>
              Clear filter
            </Link>
          }
        />
      ) : (
        <ListView caption="My applications" rows={items} rowKey={(a) => a.id} columns={columns} />
      )}
      <p className="text-fg-subtle mt-1 h-4 text-[12px]">{isFetching ? 'Refreshing…' : ''}</p>
    </>
  );
}
