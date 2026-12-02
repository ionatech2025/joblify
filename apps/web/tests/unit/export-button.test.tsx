// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExportButton } from '@/app/(authenticated)/account/export/export-button';
import { useUiStore } from '@/lib/stores/ui';

// The export downloads whatever the route answers. When the session has lapsed
// the route answers 401, and the person must be told to sign in again: not told
// the export worked, and not handed a file that is not their data.

const createObjectURL = vi.fn(() => 'blob:x');

beforeEach(() => {
  useUiStore.setState({ toasts: [] });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  createObjectURL.mockClear();
});

describe('ExportButton', () => {
  it('asks a person whose session lapsed to sign in again, and downloads nothing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'unauthenticated' }, { status: 401 })),
    );
    render(<ExportButton />);
    await userEvent.click(screen.getByRole('button', { name: /request data export/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/session has ended/i);
    expect(screen.getByRole('link', { name: /sign in again/i }).getAttribute('href')).toBe(
      '/sign-in?redirect_url=%2Faccount%2Fexport',
    );
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch')), /connection/i],
    [
      'a server fault',
      async () => Response.json({ error: 'export failed' }, { status: 500 }),
      /on our side/i,
    ],
    [
      'the daily limit',
      async () => Response.json({ error: 'rate-limited' }, { status: 429 }),
      /twice a day/i,
    ],
  ])('explains %s in plain words', async (_name, answer, expected) => {
    vi.stubGlobal('fetch', vi.fn(answer));
    render(<ExportButton />);
    await userEvent.click(screen.getByRole('button', { name: /request data export/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(expected);
    for (const raw of ['Failed to fetch', 'export failed', 'rate-limited', 'Failed: ']) {
      expect(document.body.textContent).not.toContain(raw);
    }
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('downloads the file for a signed-in person', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{"user":{}}', {
            headers: { 'content-disposition': 'attachment; filename="joblify-export.json"' },
          }),
      ),
    );
    render(<ExportButton />);
    await userEvent.click(screen.getByRole('button', { name: /request data export/i }));

    expect((await screen.findByRole('status')).textContent).toContain('joblify-export.json');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });
});
