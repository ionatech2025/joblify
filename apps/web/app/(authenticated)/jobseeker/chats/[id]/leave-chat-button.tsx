'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { leaveChat, reopenChat } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';
import { toast } from '@/lib/stores/ui';

// One button for both states. The page refreshes in place instead of being
// navigated to again, so the button stays mounted and keeps keyboard focus.
export function LeaveChatButton({ threadId, left }: { threadId: string; left: boolean }) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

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
        // The label flips in place; this says so to a screen reader too.
        toast.success(left ? 'Chat reopened' : 'You left the chat');
      } catch (err) {
        toast.error(
          left ? "Couldn't reopen the chat" : "Couldn't leave the chat",
          errorMessage(err, SERVER_FAULT_SHORT),
        );
      }
      // Either way the page re-reads the thread: a failure may mean it changed.
      router.refresh();
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" loading={isPending} onClick={onClick}>
      {left ? 'Reopen chat' : 'Leave chat'}
    </Button>
  );
}
