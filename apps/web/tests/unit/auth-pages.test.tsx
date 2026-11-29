// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import SignInPage from '@/app/(auth)/sign-in/[[...sign-in]]/page';
import SignUpPage from '@/app/(auth)/sign-up/[[...sign-up]]/page';
import ClerkRuntime from '@/app/components/clerk-runtime';
import { useClerkSlots } from '@/lib/stores/clerk-slots';

// The sign-in and sign-up cards are Clerk's, and paint only once clerk-js has
// loaded from Clerk's CDN. Until then the page showed an aria-hidden skeleton,
// and when the script never came (blocked, offline, a dead DNS name) it showed
// that skeleton forever: no heading, no message, nothing to press.

const clerk = vi.hoisted(() => ({ failed: false }));

vi.mock('@/app/components/clerk-provider', () => ({
  ClerkClientProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@clerk/clerk-react', () => ({
  useAuth: () => ({ isLoaded: false }),
  // clerk-react renders this when its script failed to load.
  ClerkFailed: ({ children }: { children: ReactNode }) => (clerk.failed ? children : null),
}));
vi.mock('@clerk/nextjs', () => ({
  SignIn: () => null,
  SignUp: () => null,
  UserButton: () => null,
}));

beforeEach(() => {
  clerk.failed = false;
  useClerkSlots.setState({ slots: [], started: false, ready: false, failed: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('/sign-in before Clerk’s card has loaded', () => {
  it('shows the page’s heading, with nothing announced as wrong', () => {
    render(<SignInPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in to Joblify' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says sign-in could not load, and offers a retry, when clerk-js fails to load', async () => {
    clerk.failed = true;
    render(<SignInPage />);
    render(<ClerkRuntime />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/sign-in could not load/i);
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('says so after a while when clerk-js has neither loaded nor failed', () => {
    vi.useFakeTimers();
    render(<SignInPage />);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => void vi.advanceTimersByTime(15_000));
    expect(screen.getByRole('alert').textContent).toMatch(/sign-in could not load/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('gives way to the card once clerk-js has loaded', () => {
    render(<SignInPage />);
    act(() => useClerkSlots.getState().setReady(true));
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });
});

describe('/sign-up before Clerk’s card has loaded', () => {
  it('shows its heading, and says sign-up could not load when clerk-js fails', async () => {
    render(<SignUpPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Create your Joblify account' }),
    ).toBeTruthy();
    clerk.failed = true;
    render(<ClerkRuntime />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/sign-up could not load/i);
  });
});
