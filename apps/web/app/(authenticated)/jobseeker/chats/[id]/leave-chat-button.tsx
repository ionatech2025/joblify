'use client';

import { useTransition } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { leaveChat } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { errorMessage } from '@/lib/action-result';
import { toast } from '@/lib/stores/ui';

export function LeaveChatButton({ chatAreaId, title }: { chatAreaId: string; title: string }) {
  const [isPending, startTransition] = useTransition();

  function onClick() {
    if (!window.confirm(`Leave “${title}”? You will stop seeing its messages and cannot post.`)) {
      return;
    }
    startTransition(async () => {
      try {
        await leaveChat(chatAreaId);
      } catch (err) {
        // The action ends by redirecting to the chats list.
        unstable_rethrow(err);
        toast.error("Couldn't leave the chat", errorMessage(err, 'Try again.'));
      }
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" loading={isPending} onClick={onClick}>
      Leave chat
    </Button>
  );
}
