'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { BadgeCheck } from 'lucide-react';
import { revokeCompanyVerification } from '@/app/actions/admin';
import { Button } from '@/app/components/ui/button';
import { EmptyState } from '@/app/components/ui/empty-state';
import { ListView, type ListColumn } from '@/app/components/console/list-view';
import { TimeStamp } from '@/app/components/ui/timestamp';
import { errorMessage, unwrap } from '@/lib/action-result';
import { toast } from '@/lib/stores/ui';
import { focusAfterRemoving, ReasonForm, useFocusAfterRender } from './decision';

export type VerifiedCompany = {
  id: string;
  companyName: string;
  slug: string;
  updatedAt: string;
  reviewedAt: string | null;
  liveJobs: number;
};

const revokeId = (c: VerifiedCompany) => `revoke-${c.id}`;

export function VerifiedCompanies({
  initial,
  headingId,
}: {
  initial: VerifiedCompany[];
  headingId: string;
}) {
  const [rows, setRows] = useState(initial);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [keptReasons, setKeptReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const focus = useFocusAfterRender();

  function revoke(company: VerifiedCompany, reason: string) {
    setError(null);
    setRevoking(null);
    const prev = rows;
    focus(focusAfterRemoving(prev, company.id, revokeId, headingId));
    setRows((r) => r.filter((x) => x.id !== company.id)); // optimistic
    startTransition(async () => {
      try {
        unwrap(await revokeCompanyVerification(company.id, reason, company.updatedAt));
        toast.success(
          `${company.companyName} revoked`,
          'Its jobs were taken down and their applicants warned.',
        );
      } catch (err) {
        const message = errorMessage(err);
        setRows(prev);
        setKeptReasons((k) => ({ ...k, [company.id]: reason }));
        // Not over a reason form the admin has opened on another row since.
        setRevoking((open) => open ?? company.id);
        setError(message);
        toast.error(`Couldn't revoke ${company.companyName}`, message);
      }
    });
  }

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<BadgeCheck />}
        title="No verified companies"
        description="Companies you verify appear here, where you can revoke them."
      />
    );
  }

  const columns: ListColumn<VerifiedCompany>[] = [
    {
      key: 'company',
      header: 'Company',
      cell: (c) => (
        <Link
          href={`/companies/${c.slug}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-fg font-medium no-underline hover:underline"
        >
          {c.companyName}
        </Link>
      ),
    },
    {
      key: 'jobs',
      header: 'Live jobs',
      align: 'end',
      cell: (c) => <span className="tabular-nums">{c.liveJobs}</span>,
    },
    {
      key: 'verified',
      header: 'Verified',
      align: 'end',
      hideBelow: 'sm',
      cell: (c) =>
        c.reviewedAt ? (
          <TimeStamp value={c.reviewedAt} className="text-fg-muted" />
        ) : (
          <span className="text-fg-muted">Before reviews were dated</span>
        ),
    },
    {
      key: 'actions',
      header: 'Decision',
      align: 'end',
      cell: (c) =>
        revoking === c.id ? (
          <ReasonForm
            label={`Reason for revoking ${c.companyName}`}
            initial={keptReasons[c.id]}
            hint="The company reads this. Its published jobs come down and their applicants are warned."
            submitLabel="Revoke"
            onSubmit={(reason) => revoke(c, reason)}
            onCancel={() => {
              focus(revokeId(c));
              setRevoking(null);
            }}
          />
        ) : (
          <Button
            id={revokeId(c)}
            type="button"
            size="sm"
            variant="danger"
            onClick={() => setRevoking(c.id)}
          >
            Revoke
          </Button>
        ),
    },
  ];

  return (
    <>
      {error && (
        <p role="alert" className="text-danger mb-2 text-[13px]">
          {error}
        </p>
      )}
      <ListView caption="Verified companies" rows={rows} rowKey={(c) => c.id} columns={columns} />
    </>
  );
}
