import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { requireRole } from '@/lib/auth';
import { viewThread } from '@/lib/chat/thread';
import { APPLICATION_STATUS_LABEL } from '@/lib/ui/status';
import { ChatThreadLive } from '@/app/components/chat/chat-thread-live';
import { ChatComposer } from '@/app/components/chat/chat-composer';
import { ClosedNotice } from '@/app/components/chat/closed-notice';
import { Badge } from '@/app/components/ui/badge';

export const metadata = { title: 'Chat' };

type Params = Promise<{ id: string; threadId: string }>;

// One candidate's private thread, in the pane beside the inbox rail.
export default async function CompanyChatThreadPage({ params }: { params: Params }) {
  const { id, threadId } = await params;
  const user = await requireRole('COMPANY');

  const view = await viewThread(threadId, user.id);
  if (!view || view.party !== 'COMPANY') notFound();
  // The layout shows the notice; nothing of the thread reaches the page.
  if (view.moderated) return null;
  const h = view.header;
  if (h.areaId !== id) notFound();

  return (
    <>
      <Link
        href={`/company/chats/${id}`}
        className="text-brand mb-2 inline-flex min-h-6 items-center gap-1 text-[13px] no-underline hover:underline lg:hidden"
      >
        <ChevronLeft aria-hidden className="size-3.5" />
        All conversations
      </Link>
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-fg m-0 text-[15px] font-semibold">{h.candidate.name}</h2>
        <Badge tone="neutral">
          {h.areaKind === 'VIRTUAL_INTERN'
            ? 'Virtual intern'
            : h.stage
              ? APPLICATION_STATUS_LABEL[h.stage]
              : 'No application'}
        </Badge>
        {h.job && (
          <Link
            href={`/company/applicants/${h.job.id}`}
            className="text-brand ml-auto text-[13px] no-underline hover:underline"
          >
            Applicants board
          </Link>
        )}
      </header>
      {view.closed && <ClosedNotice reason={view.closed} party="COMPANY" />}
      <ChatThreadLive
        threadId={h.threadId}
        currentUserId={user.id}
        initial={{ messages: view.messages, truncated: view.truncated }}
      />
      {!view.closed && <ChatComposer to={{ threadId: h.threadId }} asEmployer />}
    </>
  );
}
