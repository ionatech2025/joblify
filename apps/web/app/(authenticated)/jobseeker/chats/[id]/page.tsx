import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { requireRole } from '@/lib/auth';
import { ownThreadIn, viewThread } from '@/lib/chat/thread';
import { ChatThreadLive } from '@/app/components/chat/chat-thread-live';
import { ChatComposer } from '@/app/components/chat/chat-composer';
import { ClosedNotice } from '@/app/components/chat/closed-notice';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { Badge } from '@/app/components/ui/badge';
import { LeaveChatButton, ReopenChatButton } from './leave-chat-button';

export const metadata = { title: 'Chat' };

type Params = Promise<{ id: string }>;

// The candidate's private thread with one company. viewThread is the gate;
// sendChatMessage re-checks on every post.
export default async function JobseekerChatPage({ params }: { params: Params }) {
  const { id } = await params;
  const user = await requireRole('JOB_SEEKER');

  const view = await viewThread(id, user.id);
  if (!view || view.party !== 'CANDIDATE') {
    // A link from before threads names the job's chat area: open the reader's
    // own thread in it, and nothing else.
    const own = await ownThreadIn(id, user.id);
    if (own) redirect(`/jobseeker/chats/${own}`);
    notFound();
  }

  const h = view.header;
  return (
    <main>
      <ControlPanel
        breadcrumb={
          <Breadcrumb
            items={[{ label: 'Chats', href: '/jobseeker/chats' }, { label: h.areaTitle }]}
          />
        }
      />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-4 px-3 py-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <section className="lg:col-span-2">
          <p className="text-fg-muted text-[13px]">
            A private chat with {h.companyName}
            {h.job ? (
              <>
                {' about the '}
                <Link href={`/jobs/${h.job.slug}`} className="text-brand underline">
                  {h.job.title}
                </Link>
                {' role. Other candidates cannot see it.'}
              </>
            ) : (
              ' for its virtual interns. Other interns cannot see it.'
            )}
          </p>
        </section>

        <section>
          {view.closed && <ClosedNotice reason={view.closed} party="CANDIDATE" />}
          <ChatThreadLive
            threadId={h.threadId}
            currentUserId={user.id}
            initial={{ messages: view.messages, truncated: view.truncated }}
          />
          {!view.closed && <ChatComposer to={{ threadId: h.threadId }} />}
        </section>

        <aside className="o-sheet flex flex-col gap-4 p-3.5">
          <div>
            <h2 className="border-border text-fg-muted mb-2 border-b pb-1.5 text-[12px] font-semibold tracking-wider uppercase">
              Chat details
            </h2>
            <dl className="m-0 flex flex-col gap-2 text-[13px]">
              <div>
                <dt className="text-fg-subtle text-[12px]">Company</dt>
                <dd className="text-fg m-0 font-medium">
                  {h.companySlug ? (
                    <Link
                      href={`/companies/${h.companySlug}`}
                      className="text-brand no-underline hover:underline"
                    >
                      {h.companyName}
                    </Link>
                  ) : (
                    h.companyName
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-fg-subtle text-[12px]">Context</dt>
                <dd className="m-0 mt-0.5">
                  {h.job ? (
                    <Link
                      href={`/jobs/${h.job.slug}`}
                      className="text-brand text-[13px] no-underline hover:underline"
                    >
                      {h.job.title}
                    </Link>
                  ) : (
                    <Badge tone="neutral">Virtual interns</Badge>
                  )}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-control border-border bg-surface-sunken/70 border p-2.5">
            <p className="text-fg flex items-center gap-1.5 text-[12px] font-semibold">
              <ShieldCheck aria-hidden className="text-brand size-3.5 shrink-0" />
              Trust &amp; safety
            </p>
            <p className="text-fg-muted mt-1 text-[12px] leading-snug">
              Verified employers never ask for payment, banking credentials, or off-platform fees
              during hiring.
            </p>
          </div>

          <div>
            {h.left ? (
              <ReopenChatButton threadId={h.threadId} />
            ) : (
              <LeaveChatButton threadId={h.threadId} />
            )}
          </div>
        </aside>
      </div>
    </main>
  );
}
