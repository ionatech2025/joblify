// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { SwRegister } from '@/app/components/sw-register';

// The service worker gives the PWA its offline page. Two ways it failed: it was
// never registered when hydration ran after the load event (the usual case in
// production), and its cache-first store of hashed build assets was one cache
// for every deploy, so it grew with each one until the browser evicted the
// origin's storage.

const ORIGIN = 'https://joblify.test';
const SW_SOURCE = readFileSync(join(__dirname, '..', '..', 'public', 'sw.js'), 'utf8');

/** Cache Storage, enough of it for public/sw.js. */
class FakeCacheStorage {
  readonly stores = new Map<string, Map<string, Response>>();
  async open(name: string) {
    const store = this.stores.get(name) ?? new Map<string, Response>();
    this.stores.set(name, store);
    const key = (req: string | Request) =>
      new URL(typeof req === 'string' ? req : req.url, ORIGIN).href;
    return {
      addAll: async (urls: string[]) => {
        for (const url of urls) store.set(key(url), new Response(url));
      },
      match: async (req: string | Request) => store.get(key(req))?.clone(),
      put: async (req: Request, res: Response) => void store.set(key(req), res),
    };
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
  storedUrls() {
    return [...this.stores.values()].flatMap((store) => [...store.keys()]);
  }
}

type WorkerEvent = {
  waitUntil: (p: Promise<unknown>) => void;
  respondWith: (p: Promise<Response>) => void;
};

/** Runs public/sw.js as the browser would for the given script URL. */
function bootWorker(scriptUrl: string, caches: FakeCacheStorage) {
  const listeners: Record<string, (event: WorkerEvent & { request?: Request }) => void> = {};
  const scope = {
    location: new URL(scriptUrl, ORIGIN),
    registration: {},
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type: string, fn: (typeof listeners)[string]) => (listeners[type] = fn),
  };
  const network = vi.fn(async (req: Request) => new Response(`network ${req.url}`));
  new Function('self', 'caches', 'fetch', SW_SOURCE)(scope, caches, network);

  const dispatch = async (type: string, request?: Request) => {
    const pending: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    listeners[type]!({
      request,
      waitUntil: (p) => {
        pending.push(p);
      },
      respondWith: (p) => {
        response = p;
      },
    });
    await Promise.all(pending);
    return response;
  };
  return {
    network,
    deploy: async () => {
      await dispatch('install');
      await dispatch('activate');
    },
    fetch: (url: string) => dispatch('fetch', new Request(new URL(url, ORIGIN))),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('public/sw.js', () => {
  it('drops the previous deploy’s build assets when the next deploy’s worker activates', async () => {
    const caches = new FakeCacheStorage();
    const monday = bootWorker('/sw.js?v=dpl_monday', caches);
    await monday.deploy();
    await monday.fetch('/_next/static/chunks/monday.js');
    expect(caches.storedUrls()).toContain(`${ORIGIN}/_next/static/chunks/monday.js`);

    const tuesday = bootWorker('/sw.js?v=dpl_tuesday', caches);
    await tuesday.deploy();
    await tuesday.fetch('/_next/static/chunks/tuesday.js');

    const stored = caches.storedUrls();
    expect(stored).not.toContain(`${ORIGIN}/_next/static/chunks/monday.js`);
    expect(stored).toContain(`${ORIGIN}/_next/static/chunks/tuesday.js`);
    expect(stored).toContain(`${ORIGIN}/offline`);
  });

  it('serves a build asset it already holds without the network', async () => {
    const caches = new FakeCacheStorage();
    const worker = bootWorker('/sw.js?v=dpl_1', caches);
    await worker.deploy();
    await worker.fetch('/_next/static/chunks/a.js');
    const again = await (await worker.fetch('/_next/static/chunks/a.js'))!.text();
    expect(again).toBe(`network ${ORIGIN}/_next/static/chunks/a.js`);
    expect(worker.network).toHaveBeenCalledTimes(1);
  });
});

describe('SwRegister', () => {
  it('registers this deploy’s worker even when the page finished loading before hydration', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SW_VERSION', 'dpl_tuesday');
    const register = vi.fn(async () => ({}));
    Object.defineProperty(navigator, 'serviceWorker', { value: { register }, configurable: true });
    expect(document.readyState).toBe('complete');

    render(<SwRegister />);

    expect(register).toHaveBeenCalledWith('/sw.js?v=dpl_tuesday');
  });
});
