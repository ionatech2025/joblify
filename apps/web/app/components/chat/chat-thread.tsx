import type { ChatMessageKind } from '@prisma/client';
import { ExternalLink, MessageSquare } from 'lucide-react';
import { Badge } from '@/app/components/ui/badge';
import { EmptyState } from '@/app/components/ui/empty-state';
import { Card } from '@/app/components/ui/card';
import { CHAT_KIND_BADGE } from '@/lib/ui/status';
import { TimeStamp } from '@/app/components/ui/timestamp';

export type ChatThreadMessage = {
  id: string;
  senderId: string;
  senderName: string;
  employerName: string | null;
  broadcast: boolean;
  kind: ChatMessageKind;
  body: string;
  attachmentUrl: string | null;
  /** ISO string from the DTO, or a Date from a direct server render. */
  createdAt: string | Date;
};

// Presentational thread. The page decides access and supplies the messages
// (oldest first); own messages align right as ink bubbles, everyone else's
// sit left on neutral. The whole conversation floats on a Card surface.
export function ChatThread({
  messages,
  currentUserId,
}: {
  messages: ChatThreadMessage[];
  currentUserId: string;
}) {
  return (
    <Card>
      {/* Mounted even when empty, so the first message is announced too. */}
      <div role="log" aria-label="Messages" aria-relevant="additions">
        {messages.length === 0 ? (
          <EmptyState
            size="sm"
            icon={<MessageSquare />}
            title="No messages yet"
            description="Start the conversation using the composer below."
            className="border-0 bg-transparent"
          />
        ) : (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
            {messages.map((m) => {
              const own = m.senderId === currentUserId;
              const badge = CHAT_KIND_BADGE[m.kind];
              return (
                <li key={m.id} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[85%] rounded-card px-4 py-2.5 sm:max-w-[70%] ${
                      own ? 'bg-ink text-ink-fg' : 'bg-surface-sunken text-fg'
                    }`}
                  >
                    <p
                      className={`m-0 text-xs font-medium ${own ? 'text-ink-fg/90' : 'text-fg-subtle'}`}
                    >
                      {own ? 'You' : m.senderName}
                      {m.employerName && (
                        <Badge tone="info" className="ml-2">
                          Employer · {m.employerName}
                        </Badge>
                      )}
                      {badge && (
                        <Badge tone={badge.tone} className="ml-2">
                          {badge.label}
                        </Badge>
                      )}
                      {m.broadcast && (
                        <Badge tone="neutral" className="ml-2">
                          Sent to everyone
                        </Badge>
                      )}
                    </p>
                    <p
                      className={`mt-1 mb-0 text-sm whitespace-pre-wrap ${own ? 'text-ink-fg' : 'text-fg'}`}
                    >
                      {m.body}
                    </p>
                    {m.attachmentUrl && (
                      <a
                        href={m.attachmentUrl}
                        target="_blank"
                        // nofollow/ugc: the link was typed by a participant, and the
                        // platform does not vouch for where it goes.
                        rel="noopener noreferrer nofollow ugc"
                        className={`mt-1 inline-flex items-center gap-1 text-sm hover:underline ${
                          own ? 'text-ink-fg underline' : 'text-brand'
                        }`}
                      >
                        View attachment
                        <span className={own ? 'text-ink-fg/90' : 'text-fg-subtle'}>
                          ({hostOf(m.attachmentUrl)})
                        </span>
                        <ExternalLink aria-hidden className="size-3.5" />
                      </a>
                    )}
                    <p className={`mt-1 mb-0 text-xs ${own ? 'text-ink-fg/90' : 'text-fg-subtle'}`}>
                      <TimeStamp value={m.createdAt} mode="datetime" />
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}

// Show where an attachment link actually goes, so "Interview schedule" cannot
// quietly be a lookalike domain.
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown site';
  }
}
