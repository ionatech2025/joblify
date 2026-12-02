// @vitest-environment jsdom
//
// What the bio coach says when its request fails. The route answers a lapsed
// session with 401 JSON; useChat hands that body over as the error's message.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BioCoachPanel } from '@/app/(authenticated)/jobseeker/profile/bio-coach-panel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ask(response: Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  );
  const user = userEvent.setup();
  render(<BioCoachPanel currentBio="Builds payment systems." onClose={() => {}} />);
  await user.type(screen.getByRole('textbox', { name: /ask the bio coach/i }), 'shorter');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  return screen.findByRole('alert');
}

describe('BioCoachPanel', () => {
  it('says the session ended and links to sign in again, instead of "busy"', async () => {
    const alert = await ask(Response.json({ error: 'unauthenticated' }, { status: 401 }));
    expect(alert.textContent).toMatch(/session has ended/i);
    expect(alert.textContent).not.toMatch(/busy/i);
    const link = screen.getByRole('link', { name: /sign in again/i });
    expect(link.getAttribute('href')).toBe(
      `/sign-in?redirect_url=${encodeURIComponent('/jobseeker/profile')}`,
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('still offers a retry when the coach is busy', async () => {
    const alert = await ask(new Response('Rate limit exceeded', { status: 429 }));
    expect(alert.textContent).toMatch(/try again/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
  });
});
