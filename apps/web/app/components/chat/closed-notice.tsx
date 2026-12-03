import {
  CLOSED_AS_WARNING,
  CLOSED_COPY,
  type ChatParty,
  type ClosedReason,
} from '@/lib/chat/thread';
import { cn } from '@/lib/cn';

// Why nobody can send in this thread. Above the messages, because a safety
// warning below a long thread goes unread.
export function ClosedNotice({ reason, party }: { reason: ClosedReason; party: ChatParty }) {
  const warn = party === 'CANDIDATE' && CLOSED_AS_WARNING.includes(reason);
  return (
    <div
      role="note"
      className={cn(
        'rounded-card mb-3 border px-4 py-3 text-sm',
        warn
          ? 'text-warn bg-warn-subtle border-warn/25'
          : 'text-fg-muted bg-surface-sunken border-border',
      )}
    >
      <p className="m-0">{CLOSED_COPY[reason][party]}</p>
    </div>
  );
}
