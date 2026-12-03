'use client';

import { useTransition } from 'react';
import { openChatThread } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT, unwrap } from '@/lib/action-result';

// Opens a private thread with one candidate. On success the action redirects
// into it, which errorMessage() rethrows; a refusal comes back as a result.
export function StartChatButton({
  chatAreaId,
  candidateId,
  name,
  label = 'Start',
}: {
  chatAreaId: string;
  candidateId: string;
  name: string;
  label?: 'Start' | 'Message';
}) {
  const [isPending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      try {
        unwrap(await openChatThread(chatAreaId, candidateId));
      } catch (err) {
        toast.error("Couldn't start the chat", errorMessage(err, SERVER_FAULT_SHORT));
      }
    });
  }

  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={onClick}
      loading={isPending}
      // One of these per candidate: a name of its own tells them apart.
      aria-label={label === 'Start' ? `Start a chat with ${name}` : `Message ${name}`}
    >
      {label}
    </Button>
  );
}
