'use client';

import { useRouter } from 'next/navigation';
import type { ApplicationStatus } from '@prisma/client';
import { Button } from '@/app/components/ui/button';
import { useWithdrawApplication, withdrawConfirmation } from '@/lib/query/applications';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';

/** The list's withdrawal, from the application page: same confirm, same status guard. */
export function WithdrawButton({
  userId,
  application,
  focusAfterId,
}: {
  userId: string;
  application: { id: string; status: ApplicationStatus; jobTitle: string };
  /** Where focus goes once the withdrawal lands and this button is gone. */
  focusAfterId: string;
}) {
  const router = useRouter();
  const withdraw = useWithdrawApplication(userId);

  function onClick() {
    if (!window.confirm(withdrawConfirmation(application))) return;
    withdraw.mutate(application, {
      onSuccess: () => {
        document.getElementById(focusAfterId)?.focus();
        toast.success('Application withdrawn');
      },
      onError: (err) => toast.error("Couldn't withdraw", errorMessage(err, SERVER_FAULT_SHORT)),
      // Either way the page re-reads the status: a refusal means it changed.
      onSettled: () => router.refresh(),
    });
  }

  return (
    <Button
      variant="danger"
      size="sm"
      className="mt-3"
      loading={withdraw.isPending}
      onClick={onClick}
    >
      Withdraw application
    </Button>
  );
}
