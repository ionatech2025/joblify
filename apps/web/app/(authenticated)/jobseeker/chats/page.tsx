import Link from 'next/link';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { ArrowRight, MessagesSquare } from 'lucide-react';
import { ConsoleWidth } from '@/app/components/console/shell';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { ListView, type ListColumn } from '@/app/components/console/list-view';
import { Badge } from '@/app/components/ui/badge';
import { EmptyState } from '@/app/components/ui/empty-state';
import { buttonClasses } from '@/app/components/ui/button';

export const metadata = { title: 'My chats' };

type ChatRow = {
  id: string;
  title: string;
  companyName: string;
  roleTitle: string | null;
  messages: number;
  left: boolean;
};

// The seeker's private threads, one per company chat they are in: a company
// opens one when it shortlists you for a job or messages you as a virtual intern.
export default async function JobseekerChatsPage() {
  const user = await requireRole('JOB_SEEKER');

  const threads = await db.chatThread.findMany({
    where: { candidateId: user.id },
    take: 100,
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    select: {
      id: true,
      candidateLeftAt: true,
      _count: { select: { messages: true } },
      chatArea: {
        select: {
          title: true,
          company: { select: { companyProfile: { select: { companyName: true } } } },
          jobPost: { select: { title: true } },
        },
      },
    },
  });

  const rows: ChatRow[] = threads.map((t) => ({
    id: t.id,
    title: t.chatArea.title,
    companyName: t.chatArea.company.companyProfile?.companyName ?? 'Company',
    roleTitle: t.chatArea.jobPost?.title ?? null,
    messages: t._count.messages,
    left: t.candidateLeftAt !== null,
  }));

  const columns: ListColumn<ChatRow>[] = [
    {
      key: 'title',
      header: 'Conversation',
      cell: (a) => (
        <div className="min-w-0">
          <Link
            href={`/jobseeker/chats/${a.id}`}
            className="text-fg font-semibold no-underline hover:underline"
          >
            {a.title}
          </Link>
          {a.left && (
            <Badge tone="neutral" className="ml-2">
              Left
            </Badge>
          )}
          <span className="text-fg-muted block text-[12px] sm:hidden">
            {a.companyName} · {a.roleTitle ?? 'Virtual interns'}
          </span>
        </div>
      ),
      aggregate: () => `${rows.length} conversation${rows.length === 1 ? '' : 's'}`,
    },
    {
      key: 'company',
      header: 'Company',
      hideBelow: 'sm',
      cell: (a) => <span className="text-fg-muted">{a.companyName}</span>,
    },
    {
      key: 'context',
      header: 'Context',
      hideBelow: 'md',
      cell: (a) =>
        a.roleTitle ? (
          <span className="text-fg-muted">{a.roleTitle}</span>
        ) : (
          <Badge tone="neutral">Virtual interns</Badge>
        ),
    },
    {
      key: 'messages',
      header: 'Messages',
      align: 'end',
      cell: (a) => <span className="text-fg-muted tabular-nums">{a.messages}</span>,
      aggregate: (r) => r.reduce((n, x) => n + x.messages, 0),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      cell: (a) => (
        <Link
          href={`/jobseeker/chats/${a.id}`}
          className="text-brand inline-flex min-h-6 items-center gap-1 no-underline hover:underline"
        >
          Open
          <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      ),
    },
  ];

  return (
    <main>
      <ControlPanel breadcrumb={<Breadcrumb items={[{ label: 'Chats' }]} />} />
      <ConsoleWidth className="max-w-5xl py-3">
        <p className="text-fg-muted mb-2 text-[13px]">
          Each company you talk to gets one private chat here, opened when they shortlist you for a
          job or message you as a virtual intern. Other candidates never see it.
        </p>
        {rows.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare />}
            title="No conversations yet"
            description="Apply to jobs or subscribe to companies. Once a company shortlists or invites you, the conversation opens here."
            action={
              <Link href="/jobs" className={`${buttonClasses()} no-underline`}>
                Find a role
              </Link>
            }
          />
        ) : (
          <ListView caption="My conversations" rows={rows} rowKey={(a) => a.id} columns={columns} />
        )}
      </ConsoleWidth>
    </main>
  );
}
