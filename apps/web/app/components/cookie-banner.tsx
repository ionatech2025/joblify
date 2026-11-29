'use client';

import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '@/lib/stores/ui';
import { useHydrated } from '@/lib/use-hydrated';

// Slim self-hosted consent banner. Two choices — "Necessary only" and
// "Accept all" (necessary + analytics). The choice is written to localStorage,
// to a `joblify_consent` cookie (so <AnalyticsGate> and the server can read it),
// and mirrored to User.consentJson via /api/v1/consent when signed in.
// <AnalyticsGate> in app/layout.tsx only mounts Analytics/SpeedInsights when the
// cookie is 'all', so nothing analytics-related loads before consent.
// "Cookie settings" in the footer reopens it, so consent can be withdrawn.

type ConsentChoice = 'all' | 'necessary';

// localStorage throws rather than returning null in some privacy modes, and
// this one is read during render, where a throw would take the page with it.
// The cookie holds the same choice, so it answers when storage cannot.
function storedConsent(): string | null {
  try {
    const stored = localStorage.getItem('joblify.consent');
    if (stored) return stored;
  } catch {
    // fall through to the cookie
  }
  return /(?:^|; )joblify_consent=(all|necessary)(?:;|$)/.exec(document.cookie)?.[1] ?? null;
}

export function CookieBanner() {
  const hydrated = useHydrated();
  const reopened = useUiStore((s) => s.isCookieBannerOpen);
  const setOpen = useUiStore((s) => s.setCookieBannerOpen);
  // Hides the banner even where neither storage nor the cookie can be written.
  const [dismissed, setDismissed] = useState(false);

  function decide(choice: ConsentChoice) {
    const previous = storedConsent();
    try {
      localStorage.setItem('joblify.consent', choice);
    } catch {
      // The cookie below records the choice on its own.
    }
    // Cookie so <AnalyticsGate> and the server can read the choice.
    document.cookie = `joblify_consent=${choice}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    // Let the analytics gate re-evaluate without a reload.
    window.dispatchEvent(new Event('joblify:consent'));
    // Best-effort compliance mirror — no-op when signed out. keepalive lets it
    // finish through the reload below.
    void fetch('/api/v1/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ analytics: choice === 'all' }),
      keepalive: true,
    }).catch(() => {});
    setDismissed(true);
    // Analytics and the replay recorder cannot be unloaded once they have run,
    // so a withdrawal reloads the page, which then starts without them.
    if (previous === 'all' && choice !== 'all') location.reload();
    // Last, and only after a reopen: the store persists to localStorage, so
    // this write throws where storage does.
    if (reopened) setOpen(false);
  }

  // Kept out of the prerendered shell: it used to be baked in and shown to
  // everyone, including people who answered it months ago, until an effect
  // closed it again. That is a visible flash on every cold load, and
  // onboarding is four cold loads. The stored choice is read synchronously
  // here for the same reason. `reopened` is the footer's "Cookie settings".
  if (!hydrated || (!reopened && (dismissed || storedConsent()))) return null;

  return <Banner decide={decide} />;
}

/** Footer control that brings the banner back so a choice can be changed. */
export function CookieSettingsButton({ className }: { className?: string }) {
  const setOpen = useUiStore((s) => s.setCookieBannerOpen);
  return (
    <button type="button" className={className} onClick={() => setOpen(true)}>
      Cookie settings
    </button>
  );
}

function Banner({ decide }: { decide: (choice: ConsentChoice) => void }) {
  const ref = useRef<HTMLElement>(null);

  // The banner is position:fixed, so it sits on top of whatever is at the
  // bottom of the viewport — including the element a Tab press just focused
  // (the footer links were reachable only underneath it: WCAG 2.2 SC 2.4.11
  // Focus Not Obscured). Publish the space it takes; globals.css turns that
  // into scroll-padding-bottom (so scrolling a focused element into view stops
  // above the banner) and bottom padding (so the end of the page can scroll
  // clear of it). Removed again as soon as the banner goes.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () =>
      root.style.setProperty(
        '--consent-banner-h',
        // + bottom-4 (16px) and a little slack so focus rings are not clipped.
        `${Math.ceil(el.getBoundingClientRect().height) + 24}px`,
      );
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--consent-banner-h');
    };
  }, []);

  return (
    <aside
      ref={ref}
      // No role="dialog" here: <aside>'s implicit role is `complementary`, and
      // ARIA forbids overriding it with `dialog` (aria-allowed-role) — this
      // banner doesn't trap focus or block the page like a real dialog does,
      // so `complementary` is also the more accurate role.
      aria-label="Cookie preferences"
      className="rounded-card bg-band text-band-fg shadow-raised fixed inset-x-4 bottom-4 z-[1000] mx-auto flex max-w-3xl flex-col gap-3 px-5 py-4"
    >
      <p className="m-0 text-sm">
        Joblify uses essential cookies to keep you signed in. With your consent, we also use
        analytics to understand how the site is used.{' '}
        <a href="/legal/privacy" className="text-band-fg underline">
          Privacy policy
        </a>
      </p>
      {/* Pills, matching every other CTA in the app. These can't use <Button>:
          its variants resolve against the page surface, and this banner sits on
          the always-dark band regardless of theme. */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => decide('all')}
          className="bg-band-fg text-band focus-visible:ring-band-fg focus-visible:ring-offset-band rounded-full px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          Accept all
        </button>
        <button
          onClick={() => decide('necessary')}
          className="border-band-fg/30 text-band-fg hover:bg-band-fg/10 focus-visible:ring-band-fg focus-visible:ring-offset-band rounded-full border px-4 py-2 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          Necessary only
        </button>
      </div>
    </aside>
  );
}
