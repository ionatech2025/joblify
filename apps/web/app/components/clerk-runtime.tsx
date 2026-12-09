'use client';

import { Suspense, useEffect } from 'react';
import { createPortal } from 'react-dom';
// The widgets come from the provider's own package. @clerk/nextjs re-exports
// them from its own @clerk/clerk-react, and once a version bump left it a
// separate copy, each copy's context was empty to the other: SignIn threw
// "useSession can only be used within <ClerkProvider />" (#133).
import { ClerkFailed, SignIn, SignUp, UserButton, useAuth } from '@clerk/clerk-react';
import { useClerkSlots, type ClerkSlotEntry } from '@/lib/stores/clerk-slots';
import { clearDraftsOnSignOut } from '@/lib/stores/clear-drafts';
import { ClerkClientProvider } from './clerk-provider';
import { ClerkLoadFailed } from './clerk-slot';

// The part of the Clerk integration that actually imports Clerk's React SDK and
// its components. Loaded only through clerk-host.tsx, and only once a slot has
// registered, so nothing on the first-load path of a page without a Clerk widget
// reaches it — and nothing outside this file may import them (see
// tests/unit/clerk-boundary.test.ts, and the build check in
// scripts/check-bundle-budget.ts that looks for the SDK in first-load chunks).

/** Tells the slots clerk-js has loaded, so they can drop their placeholders. */
function ReadySignal() {
  const { isLoaded } = useAuth();
  const setReady = useClerkSlots((s) => s.setReady);

  useEffect(() => {
    if (isLoaded) setReady(true);
  }, [isLoaded, setReady]);

  return null;
}

/**
 * The UserButton's "Sign out" wipes the form drafts. It calls the clerk-js
 * instance's signOut, which offers no callback of its own, so the wrap goes on
 * that instance (window.Clerk) once it has loaded.
 */
function SignOutClearsDrafts() {
  const { isLoaded } = useAuth();

  useEffect(() => {
    const clerk = (window as Window & { Clerk?: Parameters<typeof clearDraftsOnSignOut>[0] }).Clerk;
    if (isLoaded && clerk) return clearDraftsOnSignOut(clerk);
  }, [isLoaded]);

  return null;
}

function Widget({ slot }: { slot: ClerkSlotEntry }) {
  switch (slot.widget) {
    case 'userButton':
      return <UserButton {...slot.props} />;
    case 'signIn':
      return <SignIn {...slot.props} />;
    case 'signUp':
      return <SignUp {...slot.props} />;
  }
}

export default function ClerkRuntime() {
  const slots = useClerkSlots((s) => s.slots);

  return (
    <ClerkClientProvider>
      <ReadySignal />
      {/* clerk-react renders this when clerk-js could not be downloaded. */}
      <ClerkFailed>
        <ClerkLoadFailed />
      </ClerkFailed>
      <SignOutClearsDrafts />
      {/* A widget that suspends must not take the page's root with it. */}
      <Suspense fallback={null}>
        {slots.map((slot) => createPortal(<Widget slot={slot} />, slot.node, slot.id))}
      </Suspense>
    </ClerkClientProvider>
  );
}
