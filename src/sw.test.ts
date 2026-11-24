/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pwaAutoVersionPlugin } from '../vite.config';

const REPO_ROOT = path.resolve(__dirname, '..');
const SW_PATH = path.join(REPO_ROOT, 'public', 'sw.js');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface MockCacheStore {
  match: (req: Request | string) => Promise<Response | undefined>;
  put: (req: Request | string, res: Response) => Promise<void>;
}

function createSwHarness(options: { port?: string; hasActive?: boolean } = {}) {
  const stores = new Map<string, Map<string, Response>>();
  const ensureStore = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  const keyOf = (req: Request | string): string => {
    if (typeof req === 'string') return req;
    try {
      return new URL(req.url).pathname;
    } catch {
      return req.url;
    }
  };

  const cachesApi = {
    open: vi.fn(async (name: string): Promise<MockCacheStore> => {
      const map = ensureStore(name);
      return {
        match: async (req) => map.get(keyOf(req)) ?? map.get(typeof req === 'string' ? req : req.url),
        put: async (req, res) => {
          map.set(keyOf(req), res);
        },
      };
    }),
    keys: vi.fn(async () => Array.from(stores.keys())),
    delete: vi.fn(async (name: string) => stores.delete(name)),
    match: vi.fn(async (req: Request | string) => {
      const k = keyOf(req);
      for (const map of stores.values()) {
        const hit = map.get(k);
        if (hit) return hit;
      }
      return undefined;
    }),
  };

  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(undefined);
  const fetchMock = vi.fn();

  const port = options.port ?? '443';
  const origin = port === '443' ? 'https://fractal.skorupski.org' : `http://localhost:${port}`;

  const selfMock = {
    location: { origin, port },
    registration: { active: options.hasActive ? {} : null },
    skipWaiting,
    clients: { claim },
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(cb);
    },
  };

  const swSource = fs.readFileSync(SW_PATH, 'utf8');
  const factory = new Function(
    'self',
    'caches',
    'fetch',
    'Response',
    'Headers',
    'URL',
    swSource,
  );
  factory(selfMock, cachesApi, fetchMock, Response, Headers, URL);

  const dispatchExtendable = async (type: 'install' | 'activate') => {
    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get(type) ?? []) {
      cb({
        waitUntil: (p: Promise<unknown>) => promises.push(p),
      });
    }
    await Promise.all(promises);
  };

  const dispatchFetch = async (
    url: string,
    init: { method?: string; mode?: string; destination?: string } = {},
  ): Promise<Response | undefined> => {
    let responsePromise: Promise<Response> | undefined;
    const req = {
      url,
      method: init.method ?? 'GET',
      mode: init.mode ?? 'cors',
      destination: init.destination ?? '',
    } as unknown as Request;

    for (const cb of listeners.get('fetch') ?? []) {
      cb({
        request: req,
        respondWith: (p: Promise<Response>) => {
          responsePromise = p;
        },
      });
    }
    return responsePromise ? await responsePromise : undefined;
  };

  return {
    stores,
    ensureStore,
    cachesApi,
    skipWaiting,
    claim,
    fetchMock,
    dispatchExtendable,
    dispatchFetch,
  };
}

describe('Build SW auto-versioning plugin & Service Worker runtime (src/sw.test.ts)', () => {
  it('stamps deterministic SHA-256 CACHE_VERSION and bundled assets into dist/sw.js', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-sw-plugin-'));
    tempDirs.push(tmpDir);

    const distDir = path.join(tmpDir, 'dist');
    const assetsDir = path.join(distDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>v1</body></html>');
    fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), '{"name":"Fractal Diver"}');
    fs.writeFileSync(path.join(assetsDir, 'index-AAA111.js'), 'console.log("app");');
    fs.writeFileSync(path.join(assetsDir, 'index-BBB222.css'), 'body{background:#000}');
    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));

    const plugin = pwaAutoVersionPlugin(distDir);
    const closeBundle = plugin.closeBundle as () => void;
    closeBundle();

    const stamped1 = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    const match1 = /const CACHE_VERSION = '(fractal-diver-v1\.2\.3-[0-9a-f]{8})';/.exec(stamped1);
    expect(match1).not.toBeNull();
    expect(stamped1).toContain("'/assets/index-AAA111.js'");
    expect(stamped1).toContain("'/assets/index-BBB222.css'");
    expect(stamped1).not.toContain('og-image.jpg');

    // Mutate asset and confirm hash changes deterministically
    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    fs.writeFileSync(path.join(assetsDir, 'index-AAA111.js'), 'console.log("app v2");');
    closeBundle();
    const stamped2 = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    const match2 = /const CACHE_VERSION = '(fractal-diver-v1\.2\.3-[0-9a-f]{8})';/.exec(stamped2);
    expect(match2).not.toBeNull();
    expect(match2![1]).not.toBe(match1![1]);
  });

  it('precaches APP_SHELL_URLS on install, strips redirect flag, prunes old caches on activate, and serves offline navigation & assets', async () => {
    const h = createSwHarness({ port: '443' });

    // Simulate an old cache version lingering from a previous deployment
    h.ensureStore('fractal-diver-v0.0.0-stale-shell').set('/', new Response('old html'));

    // Redirected root response should be sanitized before putting in cache
    h.fetchMock.mockImplementation(async (url: string) => {
      const body = `content:${url}`;
      const res = new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } });
      Object.defineProperty(res, 'redirected', { value: url === '/', configurable: true });
      return res;
    });

    await h.dispatchExtendable('install');
    expect(h.skipWaiting).toHaveBeenCalledTimes(1);

    const shellStore = h.ensureStore('fractal-diver-dev-shell');
    const cachedRoot = shellStore.get('/');
    expect(cachedRoot).toBeDefined();
    expect(cachedRoot!.redirected).toBe(false);
    expect(shellStore.has('/manifest.webmanifest')).toBe(true);

    await h.dispatchExtendable('activate');
    expect(h.stores.has('fractal-diver-v0.0.0-stale-shell')).toBe(false);
    expect(h.stores.has('fractal-diver-dev-shell')).toBe(true);
    expect(h.claim).toHaveBeenCalledTimes(1);

    // Online navigation fetches fresh network HTML (hitting Cloudflare edge) even when cached
    h.fetchMock.mockClear();
    h.fetchMock.mockResolvedValueOnce(
      new Response('<html>fresh-online</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    const onlineNav = await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(await onlineNav!.text()).toBe('<html>fresh-online</html>');

    // Offline navigation falls back cleanly to latest cached root HTML
    h.fetchMock.mockRejectedValueOnce(new Error('ERR_INTERNET_DISCONNECTED'));
    const offlineNav = await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await offlineNav!.text()).toBe('<html>fresh-online</html>');

    // Cached static asset serves offline from Cache-First store without network fetch
    const cachedManifestRes = await h.dispatchFetch('https://fractal.skorupski.org/manifest.webmanifest');
    expect(await cachedManifestRes!.text()).toBe('content:/manifest.webmanifest');

    // GA4 and Cloudflare Web/Worker Analytics endpoints pass through untouched
    expect(
      await h.dispatchFetch('https://www.googletagmanager.com/gtag/js?id=G-6DV4H4P9ZF'),
    ).toBeUndefined();
    expect(
      await h.dispatchFetch('https://www.google-analytics.com/g/collect', { method: 'POST' }),
    ).toBeUndefined();
    expect(
      await h.dispatchFetch('https://static.cloudflareinsights.com/beacon.min.js'),
    ).toBeUndefined();
    expect(
      await h.dispatchFetch('https://cloudflareinsights.com/cdn-cgi/rum', { method: 'POST' }),
    ).toBeUndefined();
    expect(
      await h.dispatchFetch('https://fractal.skorupski.org/cdn-cgi/zaraz/i.js'),
    ).toBeUndefined();
    expect(
      await h.dispatchFetch('https://fractal.skorupski.org/cdn-cgi/rum', { method: 'POST' }),
    ).toBeUndefined();
  });

  it('bypasses SW fetch interception and clears caches on Vite dev port 3000', async () => {
    const h = createSwHarness({ port: '3000' });
    h.ensureStore('fractal-diver-v1-shell').set('/', new Response('cached'));

    await h.dispatchExtendable('install');
    expect(h.skipWaiting).toHaveBeenCalledTimes(1);
    expect(h.fetchMock).not.toHaveBeenCalled();

    await h.dispatchExtendable('activate');
    expect(h.stores.has('fractal-diver-v1-shell')).toBe(false);

    const intercepted = await h.dispatchFetch('http://localhost:3000/', { mode: 'navigate' });
    expect(intercepted).toBeUndefined();
  });

  it('keys navigation under "/" without per-hash cache bloat and resolves #v= URLs offline', async () => {
    const h = createSwHarness({ port: '443' });
    h.fetchMock.mockImplementation(async (url: string) => {
      return new Response(`asset:${url}`, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    await h.dispatchExtendable('install');
    await h.dispatchExtendable('activate');
    h.fetchMock.mockClear();

    const sharedA = 'https://fractal.skorupski.org/#v=eyJmIjo0fQ';
    const sharedB = 'https://fractal.skorupski.org/#v=eyJmIjoyfQ';
    h.fetchMock.mockResolvedValueOnce(
      new Response('<html>online-shared-shell</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const onlineRes = await h.dispatchFetch(sharedA, {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await onlineRes!.text()).toBe('<html>online-shared-shell</html>');

    const shellStoreKeys = Array.from(
      (await h.ensureStore('fractal-diver-dev-shell')).keys?.() ?? [],
    );
    expect(shellStoreKeys.some((k) => String(k).includes('#v='))).toBe(false);
    const runtimeStoreKeys = Array.from(
      (await h.ensureStore('fractal-diver-dev-runtime')).keys?.() ?? [],
    );
    expect(runtimeStoreKeys.some((k) => String(k).includes('#v='))).toBe(false);

    h.fetchMock.mockRejectedValueOnce(new Error('ERR_INTERNET_DISCONNECTED'));
    const offlineShared = await h.dispatchFetch(sharedB, {
      mode: 'navigate',
      destination: 'document',
    });
    expect(offlineShared!.status).toBe(200);
    expect(offlineShared!.redirected).toBe(false);
    expect(await offlineShared!.text()).toBe('<html>online-shared-shell</html>');
  });

  it('aborts SW install when critical root or /assets/* bundle fails, tolerates optional icon failures, and preserves non-fractal-diver caches on activate', async () => {
    // 1. Failing critical root "/" rejects install and never calls skipWaiting()
    const hCrit = createSwHarness({ port: '443' });
    hCrit.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/') return new Response('Server Error', { status: 503 });
      return new Response(`ok:${url}`, { status: 200 });
    });
    await expect(hCrit.dispatchExtendable('install')).rejects.toThrow(/Critical precache failed/);
    expect(hCrit.skipWaiting).not.toHaveBeenCalled();

    // 2. Failing optional icon still succeeds install, and activate only deletes fractal-diver-* caches
    const hOpt = createSwHarness({ port: '443' });
    hOpt.ensureStore('fractal-diver-old-shell').set('/', new Response('stale'));
    hOpt.ensureStore('other-origin-app-cache').set('/data', new Response('keep'));
    hOpt.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/apple-touch-icon.png') {
        throw new Error('transient icon error');
      }
      return new Response(`ok:${url}`, { status: 200 });
    });

    await hOpt.dispatchExtendable('install');
    expect(hOpt.skipWaiting).toHaveBeenCalledTimes(1);

    await hOpt.dispatchExtendable('activate');
    expect(hOpt.stores.has('fractal-diver-old-shell')).toBe(false);
    expect(hOpt.stores.has('other-origin-app-cache')).toBe(true);
  });
});
