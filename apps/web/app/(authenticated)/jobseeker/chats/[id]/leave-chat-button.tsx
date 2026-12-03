'use client';

import { useTransition } from 'react';
import { leaveChat, reopenChat } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';
import { toast } from '@/lib/stores/ui';

// One button for both states: it stays mounted when the page comes back with
// the other one, so keyboard focus stays on it.
export function LeaveChatButton({ threadId, left }: { threadId: string; left: boolean }) {
  const [isPending, startTransition] = useTransition();

  function onClick() {
    if (
      !left &&
      !window.confirm(
        'Leave this chat? Neither you nor the employer can send messages until you reopen it.',
      )
    ) {
      return;
    }
    startTransition(async () => {
      try {
        await (left ? reopenChat : leaveChat)(threadId);
      } catch (err) {
        // The action ends by redirecting back to the thread, which errorMessage() rethrows.
        toast.error(
          left ? "Couldn't reopen the chat" : "Couldn't leave the chat",
          errorMessage(err, SERVER_FAULT_SHORT),
        );
      }
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" loading={isPending} onClick={onClick}>
      {left ? 'Reopen chat' : 'Leave chat'}
    </Button>
  );
}
