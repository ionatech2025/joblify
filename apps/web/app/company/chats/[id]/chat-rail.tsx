'use client';

import Link from 'next/link';
import { useSelectedLayoutSegment } from 'next/navigation';
import { Megaphone } from 'lucide-react';
import { Badge } from '@/app/components/ui/badge';
import { TimeStamp } from '@/app/components/ui/timestamp';
import { cn } from '@/lib/cn';
import { StartChatButton } from './start-chat-button';

export type RailThread = {
  id: string;
  name: string;
  stage: string;
  closedLabel: string | null;
  awaitingReply: boolean;
  lastMessageAt: string | null;
};

// Everyone first, then one row per candidate's thread, then the candidates who
// could be messaged but are not yet. Below lg the rail is the index page: it
// hides while a thread is open, and the thread links back.
export function ChatRail({
  areaId,
  threads,
  startable,
}: {
  areaId: string;
  threads: RailThread[];
  startable: Array<{ userId: string; name: string }>;
}) {
  const selected = useSelectedLayoutSegment();
  const row = 'rounded-control flex items-start gap-2 px-2.5 py-2 text-[13px] no-underline';
  const active = 'bg-surface-sunken text-fg';
  const idle = 'text-fg hover:bg-surface-sunken/60';

  return (
    <aside
      aria-label="Conversations"
      className={cn('o-sheet flex flex-col gap-4 p-3', selected ? 'hidden lg:flex' : 'flex')}
    >
      <nav>
        <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0">
          <li>
            <Link
              href={`/company/chats/${areaId}`}
              aria-current={selected === null ? 'page' : undefined}
              className={cn(row, selected === null ? active : idle)}
            >
              <Megaphone aria-hidden className="text-fg-subtle mt-0.5 size-3.5 shrink-0" />
              <span className="font-medium">Everyone</span>
            </Link>
          </li>
          {threads.map((t) => (
            <li key={t.id}>
              <Link
                href={`/company/chats/${areaId}/${t.id}`}
                aria-current={selected === t.id ? 'page' : undefined}
                className={cn(row, selected === t.id ? active : idle)}
              >
                <span
                  aria-hidden
                  className={cn(
                    'mt-1.5 size-2 shrink-0 rounded-full',
                    t.awaitingReply ? 'bg-brand' : 'bg-transparent',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{t.name}</span>
                    {t.lastMessageAt && (
                      <TimeStamp value={t.lastMessageAt} className="text-fg-subtle text-[11px]" />
                    )}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral">{t.stage}</Badge>
                    {t.closedLabel && (
                      <span className="text-fg-subtle text-[12px]">{t.closedLabel}</span>
                    )}
                    {t.awaitingReply && <span className="sr-only">Awaiting your reply</span>}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {threads.length === 0 && (
          <p className="text-fg-muted m-0 mt-2 px-2.5 text-[13px]">No conversations yet.</p>
        )}
      </nav>

      {startable.length > 0 && (
        <div>
          <h2 className="border-border text-fg-muted mb-2 border-b pb-1.5 text-[12px] font-semibold tracking-wider uppercase">
            Not in chat yet
          </h2>
          <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0">
            {startable.map((c) => (
              <li
                key={c.userId}
                className="rounded-control border-border bg-surface flex items-center justify-between gap-2 border px-2.5 py-1.5 text-[13px]"
              >
                <span className="text-fg truncate">{c.name}</span>
                <StartChatButton chatAreaId={areaId} candidateId={c.userId} name={c.name} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
