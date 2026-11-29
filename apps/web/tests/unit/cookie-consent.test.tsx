// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CookieBanner } from '@/app/components/cookie-banner';
import { AnalyticsGate } from '@/app/components/analytics-gate';
import { Footer } from '@/app/components/footer';
import { useUiStore } from '@/lib/stores/ui';

vi.mock('@vercel/analytics/next', () => ({ Analytics: () => <i data-testid="analytics" /> }));
vi.mock('@vercel/speed-insights/next', () => ({
  SpeedInsights: () => <i data-testid="speed-insights" />,
}));

const banner = () => screen.queryByRole('complementary', { name: 'Cookie preferences' });

function chose(value: 'all' | 'necessary') {
  localStorage.setItem('joblify.consent', value);
  document.cookie = `joblify_consent=${value}; path=/`;
}

beforeEach(() => {
  localStorage.clear();
  document.cookie = 'joblify_consent=; path=/; max-age=0';
  useUiStore.setState(useUiStore.getInitialState());
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}')),
  );
  vi.stubGlobal('location', { ...window.location, reload: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('cookie consent', () => {
  it('asks a first-time visitor', () => {
    render(<CookieBanner />);
    expect(banner()).not.toBeNull();
  });

  it('can be dismissed when the browser refuses localStorage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    render(<CookieBanner />);
    await userEvent.click(screen.getByRole('button', { name: 'Necessary only' }));
    expect(banner()).toBeNull();
    expect(document.cookie).toContain('joblify_consent=necessary');
  });

  it('reopens from Cookie settings in the footer after a choice was made', async () => {
    chose('necessary');
    render(
      <>
        <Footer />
        <CookieBanner />
      </>,
    );
    expect(banner()).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cookie settings' }));
    expect(banner()).not.toBeNull();
  });

  it('withdrawing consent stops analytics and reloads so session replay stops too', async () => {
    chose('all');
    render(
      <>
        <Footer />
        <CookieBanner />
        <AnalyticsGate />
      </>,
    );
    expect(screen.queryByTestId('analytics')).not.toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Cookie settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Necessary only' }));

    expect(document.cookie).toContain('joblify_consent=necessary');
    expect(screen.queryByTestId('analytics')).toBeNull();
    expect(screen.queryByTestId('speed-insights')).toBeNull();
    expect(location.reload).toHaveBeenCalledTimes(1);
    expect(banner()).toBeNull();
  });

  it('does not reload when the choice is unchanged', async () => {
    chose('necessary');
    render(
      <>
        <Footer />
        <CookieBanner />
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cookie settings' }));
    await act(() => userEvent.click(screen.getByRole('button', { name: 'Necessary only' })));
    expect(location.reload).not.toHaveBeenCalled();
  });
});
