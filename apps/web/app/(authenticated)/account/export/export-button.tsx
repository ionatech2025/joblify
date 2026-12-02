'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Button } from '@/app/components/ui/button';
import { toast } from '@/lib/stores/ui';
import { errorMessage, SERVER_FAULT_SHORT } from '@/lib/action-result';

const SIGN_IN_AGAIN = `/sign-in?redirect_url=${encodeURIComponent('/account/export')}`;
const DAILY_LIMIT = 'You can download your data twice a day. Try again tomorrow.';

export function ExportButton() {
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  function fail(message: string) {
    setError(message);
    toast.error('Export failed', message);
  }

  function start() {
    setMessage(null);
    setError(null);
    setSignedOut(false);
    startTransition(async () => {
      try {
        const res = await fetch('/api/v1/account/export', { method: 'POST' });
        if (res.status === 401) {
          setSignedOut(true);
          toast.error('Session ended', 'Sign in again to download your data.');
          return;
        }
        if (res.status === 429) return fail(DAILY_LIMIT);
        // The route's error bodies are codes for logs, not sentences for people.
        if (!res.ok) throw new Error(`export answered ${res.status}`);
        // The response IS the file — nothing is stored server-side and there is
        // no link to share or leak. Hand it to the browser as a download.
        const blob = await res.blob();
        const name =
          /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
          'joblify-data-export.json';
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(href);
        setMessage(`Your export was downloaded as ${name}.`);
        toast.success('Export ready', 'Your file has been downloaded.');
      } catch (err) {
        fail(errorMessage(err, SERVER_FAULT_SHORT));
      }
    });
  }

  return (
    <div className="mt-6">
      <Button onClick={start} loading={isPending}>
        {isPending ? 'Building export…' : 'Request data export'}
      </Button>
      {message && (
        <p role="status" className="mt-4 text-success">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 text-danger">
          {error}
        </p>
      )}
      {signedOut && (
        <p role="alert" className="mt-4 text-danger">
          Your session has ended.{' '}
          <Link href={SIGN_IN_AGAIN} className="underline">
            Sign in again
          </Link>
          , then request the export.
        </p>
      )}
    </div>
  );
}
