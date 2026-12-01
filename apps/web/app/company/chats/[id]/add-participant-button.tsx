'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { addChatParticipant } from '@/app/actions/chat';
import { Button } from '@/app/components/ui/button';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT, unwrap } from '@/lib/action-result';

export function AddParticipantButton({
  chatAreaId,
  jobSeekerUserId,
}: {
  chatAreaId: string;
  jobSeekerUserId: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      try {
        unwrap(await addChatParticipant(chatAreaId, jobSeekerUserId));
        toast.success('Added to chat');
        // Server-rendered participant/candidate lists — refresh to move this
        // seeker from one to the other.
        router.refresh();
      } catch (err) {
        const message = errorMessage(err, SERVER_FAULT_SHORT);
        toast.error("Couldn't add participant", message);
      }
    });
  }

  return (
    <Button type="button" variant="secondary" size="sm" onClick={onClick} loading={isPending}>
      Add
    </Button>
  );
}
