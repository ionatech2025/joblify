'use client';

import { useTransition } from 'react';
import { leaveChat, reopenChat } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';
import { toast } from '@/lib/stores/ui';

export function LeaveChatButton({ threadId }: { threadId: string }) {
  const [isPending, startTransition] = useTransition();

  function onClick() {
    if (
      !window.confirm(
        'Leave this chat? Neither you nor the employer can send messages until you reopen it.',
      )
    ) {
      return;
    }
    startTransition(async () => {
      try {
        await leaveChat(threadId);
      } catch (err) {
        // The action ends by redirecting back to the thread, which errorMessage() rethrows.
        toast.error("Couldn't leave the chat", errorMessage(err, SERVER_FAULT_SHORT));
      }
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" loading={isPending} onClick={onClick}>
      Leave chat
    </Button>
  );
}

export function ReopenChatButton({ threadId }: { threadId: string }) {
  const [isPending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      try {
        await reopenChat(threadId);
      } catch (err) {
        toast.error("Couldn't reopen the chat", errorMessage(err, SERVER_FAULT_SHORT));
      }
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" loading={isPending} onClick={onClick}>
      Reopen chat
    </Button>
  );
}
