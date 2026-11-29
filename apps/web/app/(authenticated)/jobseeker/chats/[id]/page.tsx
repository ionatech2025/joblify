import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { ChatThreadLive } from '@/app/components/chat/chat-thread-live';
import { ChatComposer } from '@/app/components/chat/chat-composer';
import { LATEST_MESSAGES_TAKE, toChatMessages } from '@/app/components/chat/latest-messages';
import { Breadcrumb, ControlPanel } from '@/app/components/console/control-panel';
import { Badge } from '@/app/components/ui/badge';
import { LeaveChatButton } from './leave-chat-button';

export const metadata = { title: 'Chat' };

type Params = Promise<{ id: string }>;

// Seeker view of a chat area. Access = membership; sendChatMessage re-checks
// on every post.
export default async function JobseekerChatAreaPage({ params }: { params: Params }) {
  const { id } = await params;
  const user = await requireRole('JOB_SEEKER');

  const membership = await db.chatParticipant.findUnique({
    where: { chatAreaId_userId: { chatAreaId: id, userId: user.id } },
    include: {
      chatArea: {
        include: {
          company: {
            select: {
              companyProfile: { select: { companyName: true, slug: true, verificationStatus: true } },
            },
          },
          jobPost: {
            select: {
              title: true,
              slug: true,
              deletedAt: true,
              // Only an upheld report may be called a safety review: a company
              // can also delete its own job.
              reports: { where: { status: 'ACTIONED' }, select: { id: true }, take: 1 },
            },
          },
          // Newest window of the thread; toThreadDisplay flips it back to
          // chronological order below.
          messages: {
            orderBy: { createdAt: 'desc' },
            take: LATEST_MESSAGES_TAKE,
            include: { sender: { select: { firstName: true, lastName: true, email: true } } },
          },
        },
      },
    },
  });
  if (!membership) notFound();

  const area = membership.chatArea;
  const companyName = area.company.companyProfile?.companyName ?? 'Company';
  const companySlug = area.company.companyProfile?.slug ?? null;
  const jobRemoved = Boolean(area.jobPost?.deletedAt);
  const employerRevoked = area.company.companyProfile?.verificationStatus !== 'VERIFIED';
  const initial = toChatMessages(area.messages, {
    userId: user.id,
    companyId: area.companyId,
    companyName,
  });

  return (
    <main>
      {/* The "All chats" back-link is gone — the breadcrumb's first crumb is
          that link. */}
      <ControlPanel
        breadcrumb={
          <Breadcrumb
            items={[{ label: 'Chats', href: '/jobseeker/chats' }, { label: area.title }]}
          />
        }
      />
      <div className="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-4 px-3 py-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <section className="lg:col-span-2">
          <p className="text-fg-muted text-[13px]">
            {companyName}
            {area.jobPost ? (
              <>
                {' · about the '}
                <Link href={`/jobs/${area.jobPost.slug}`} className="text-brand underline">
                  {area.jobPost.title}
                </Link>
                {' role.'}
              </>
            ) : (
              ' · virtual-intern chat area.'
            )}
          </p>
        </section>

        <section>
          {employerRevoked ? (
            <div
              role="note"
              className="text-warn bg-warn-subtle rounded-card border-warn/25 mb-3 border px-4 py-3 text-sm"
            >
              <p className="m-0 font-semibold">This employer is no longer verified on Joblify.</p>
              <p className="m-0 mt-1">
                They can no longer message you here. Do not send money or personal documents to
                anyone who contacts you about them.
              </p>
            </div>
          ) : jobRemoved ? (
            <div
              role="note"
              className="text-warn bg-warn-subtle rounded-card border-warn/25 mb-3 border px-4 py-3 text-sm"
            >
              {area.jobPost?.reports.length ? (
                <>
                  <p className="m-0 font-semibold">This job was removed after a safety review.</p>
                  <p className="m-0 mt-1">
                    The employer can no longer message you here. Do not send money or personal
                    documents to anyone who contacts you about it.
                  </p>
                </>
              ) : (
                <p className="m-0">This job was removed, so this chat is closed to new messages.</p>
              )}
            </div>
          ) : null}
          <ChatThreadLive chatAreaId={area.id} currentUserId={user.id} initial={initial} />
          {!jobRemoved && !employerRevoked && <ChatComposer chatAreaId={area.id} />}
        </section>

        <aside className="o-sheet flex flex-col gap-4 p-3.5">
          <div>
            <h2 className="border-border text-fg-muted mb-2 border-b pb-1.5 text-[12px] font-semibold tracking-wider uppercase">
              Room details
            </h2>
            <dl className="m-0 flex flex-col gap-2 text-[13px]">
              <div>
                <dt className="text-fg-subtle text-[12px]">Company</dt>
                <dd className="text-fg m-0 font-medium">
                  {companySlug ? (
                    <Link
                      href={`/companies/${companySlug}`}
                      className="text-brand no-underline hover:underline"
                    >
                      {companyName}
                    </Link>
                  ) : (
                    companyName
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-fg-subtle text-[12px]">Context</dt>
                <dd className="m-0 mt-0.5">
                  {area.jobPost ? (
                    <Link
                      href={`/jobs/${area.jobPost.slug}`}
                      className="text-brand text-[13px] no-underline hover:underline"
                    >
                      {area.jobPost.title}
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
            <LeaveChatButton chatAreaId={area.id} title={area.title} />
          </div>
        </aside>
      </div>
    </main>
  );
}
