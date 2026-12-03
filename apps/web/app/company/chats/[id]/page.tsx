import { notFound } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import { areaBroadcasts, areaThreads, companyArea } from '@/lib/chat/thread';
import { ChatThread } from '@/app/components/chat/chat-thread';
import { ChatComposer } from '@/app/components/chat/chat-composer';

export const metadata = { title: 'Chat area' };

type Params = Promise<{ id: string }>;

// The Everyone pane: what the company sent to all of an area's open
// conversations, and the composer that does it. Each send lands as a private
// copy in every thread open at that moment; nobody sees who else got it.
export default async function CompanyChatEveryonePage({ params }: { params: Params }) {
  const { id } = await params;
  const user = await requireRole('COMPANY');
  const area = await companyArea(id, user.id);
  if (!area) notFound();
  // The layout shows the notice; nothing of the conversations reaches the page.
  if (area.moderated) return null;

  const [threads, broadcasts] = await Promise.all([areaThreads(area), areaBroadcasts(area)]);
  const open = threads.filter((t) => t.closed === null).length;

  return (
    <>
      <p className="text-fg-muted mt-0 mb-3 text-[13px]">
        {area.kind === 'VIRTUAL_INTERN'
          ? 'Messages here go to each virtual intern you are chatting with, as a private copy.'
          : `Messages here go to each candidate in an open conversation about “${area.jobPost?.title ?? area.title}”, as a private copy.`}{' '}
        Someone you start a conversation with later does not see earlier ones.
      </p>
      {broadcasts.truncated && (
        <p className="text-fg-subtle mt-0 mb-3 text-xs">Showing the latest messages.</p>
      )}
      <ChatThread currentUserId={user.id} messages={broadcasts.messages} />
      {open > 0 ? (
        <ChatComposer
          to={{ everyoneIn: area.id }}
          asEmployer
          submitLabel={`Send to all ${open} open conversation${open === 1 ? '' : 's'}`}
        />
      ) : (
        <p role="note" className="text-fg-muted mt-6 text-sm">
          No conversation is open. Start one from the list.
        </p>
      )}
    </>
  );
}
