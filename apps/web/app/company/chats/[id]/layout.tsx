import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { CLOSED_LABEL, areaThreads, companyArea, startableCandidates } from '@/lib/chat/thread';
import { APPLICATION_STATUS_LABEL } from '@/lib/ui/status';
import { ConsoleWidth } from '@/app/components/console/shell';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { ChatRail } from './chat-rail';

// The per-job inbox. Next keeps a layout mounted while its child segment
// changes, so switching candidates swaps only the thread pane on the right.
export default async function CompanyChatAreaLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await requireRole('COMPANY');
  const area = await companyArea(id, user.id);
  if (!area) notFound();

  const breadcrumb = (
    <Breadcrumb items={[{ label: 'Chats', href: '/company/chats' }, { label: area.title }]} />
  );

  // Issue #138: after an upheld report the company keeps no view of these
  // conversations. The pages below refuse on their own as well.
  if (area.moderated) {
    return (
      <main>
        <ControlPanel breadcrumb={breadcrumb} />
        <ConsoleWidth className="max-w-3xl py-3">
          <p
            role="note"
            className="text-fg-muted bg-surface-sunken border-border rounded-card m-0 border px-4 py-3 text-sm"
          >
            This job was removed after a safety review, so its conversations are no longer available
            to you.
          </p>
        </ConsoleWidth>
      </main>
    );
  }

  const [threads, startable] = await Promise.all([areaThreads(area), startableCandidates(area)]);

  return (
    <main>
      <ControlPanel breadcrumb={breadcrumb} />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-4 px-3 py-3 sm:px-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <ChatRail
          areaId={area.id}
          threads={threads.map((t) => ({
            id: t.id,
            name: t.name,
            stage:
              area.kind === 'VIRTUAL_INTERN'
                ? 'Virtual intern'
                : t.stage
                  ? APPLICATION_STATUS_LABEL[t.stage]
                  : 'No application',
            closedLabel: t.closed ? CLOSED_LABEL[t.closed] : null,
            awaitingReply: t.lastFromCandidate && t.closed === null,
            lastMessageAt: t.lastMessageAt?.toISOString() ?? null,
          }))}
          startable={startable}
        />
        <section className="min-w-0">{children}</section>
      </div>
    </main>
  );
}
