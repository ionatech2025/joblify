import { afterEach, describe, expect, it, vi } from 'vitest';

// The enforced CSP must allow Clerk's frontend API wherever the publishable key
// points: the dev wildcard for pk_test keys, and the production instance's own
// domain (clerk.<domain>) once a pk_live key is set. Before this, the origin was
// a hand-edit in next.config.ts, and switching keys without it blocked clerk-js.

const pk = (kind: 'test' | 'live', host: string) => `pk_${kind}_${btoa(`${host}$`)}`;

async function enforcedCsp(publishableKey: string): Promise<Record<string, string>> {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', publishableKey);
  const config = (await import('../../next.config')).default;
  const rules = await config.headers!();
  const value = rules
    .flatMap((r) => r.headers)
    .find((h) => h.key.toLowerCase() === 'content-security-policy')?.value;
  if (!value) throw new Error('no enforced Content-Security-Policy header');
  return Object.fromEntries(
    value.split(';').map((d) => {
      const [name, ...sources] = d.trim().split(/\s+/);
      return [name, sources.join(' ')];
    }),
  );
}

afterEach(() => vi.unstubAllEnvs());

describe('CSP Clerk origin', () => {
  it('allows a production instance’s own frontend API from its pk_live key', async () => {
    const csp = await enforcedCsp(pk('live', 'clerk.example.com'));
    for (const d of ['script-src', 'connect-src', 'frame-src']) {
      expect(csp[d], d).toContain('https://clerk.example.com');
      expect(csp[d], d).toContain('https://*.clerk.accounts.dev');
    }
  });

  it('keeps only the dev wildcard for a pk_test key', async () => {
    const csp = await enforcedCsp(pk('test', 'merry-fawn-11.clerk.accounts.dev'));
    expect(csp['script-src']).toContain('https://*.clerk.accounts.dev');
    expect(csp['script-src']).not.toContain('merry-fawn-11');
  });

  it('ignores a key that does not decode to a host', async () => {
    const csp = await enforcedCsp('pk_live_not base64!');
    expect(csp['script-src']).toContain('https://*.clerk.accounts.dev');
    expect(csp['script-src']).not.toMatch(/https:\/\/[^ ]*not/);
  });
});
