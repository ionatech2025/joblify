'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/app/components/ui/button';
import { Skeleton } from '@/app/components/ui/skeleton';
import { useClerkSlots } from '@/lib/stores/clerk-slots';

// clerk-js is ~300 KB from Clerk's CDN; this leaves a slow mobile link time to
// finish before the page calls the load failed. If it lands later anyway, the
// card still replaces this.
const LOAD_TIMEOUT_MS = 20_000;

const COPY = {
  'sign-in': { title: 'Sign in to Joblify', failed: 'Sign-in could not load.' },
  'sign-up': { title: 'Create your Joblify account', failed: 'Sign-up could not load.' },
} as const;

/**
 * What /sign-in and /sign-up show until Clerk's card mounts: the page's heading
 * over a card-shaped skeleton, then, once clerk-js has failed or run out of
 * time, a message and a Retry. One shared component (same reasoning as
 * jobs/[slug]/job-detail-skeleton.tsx) keeps the two pages from drifting apart.
 *
 * This was an aria-hidden skeleton and nothing else, which a page whose script
 * never arrived kept forever.
 */
export function AuthFormFallback({ flow }: { flow: keyof typeof COPY }) {
  const failed = useClerkSlots((s) => s.failed);
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  const { title, failed: failedText } = COPY[flow];
  const gaveUp = failed || timedOut;

  return (
    <div className="border-border bg-surface rounded-card w-full max-w-sm border p-6 shadow-soft">
      <h1 className="text-fg m-0 text-[17px] font-semibold">{title}</h1>
      {gaveUp ? (
        <>
          <p role="alert" className="text-fg-muted mt-3 mb-0 text-sm">
            {failedText} Check your connection and try again.
          </p>
          <Button className="mt-6 w-full" onClick={() => window.location.reload()}>
            Retry
          </Button>
        </>
      ) : (
        <div aria-hidden>
          <div className="mt-6 flex flex-col gap-3">
            <Skeleton className="rounded-control h-11 w-full" />
            <Skeleton className="rounded-control h-11 w-full" />
          </div>
          <Skeleton className="rounded-control mt-6 h-10 w-full" />
        </div>
      )}
    </div>
  );
}
