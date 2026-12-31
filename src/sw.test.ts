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

function createSwHarness(
  options: { port?: string; hasActive?: boolean; extraAssets?: string[] } = {},
) {
  const stores = new Map<string, Map<string, Response>>();
  const ensureStore = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  // Preserve full URL (including `#v=` fragments and query strings) on put/keys
  // so tests immediately catch accidental per-hash cache bloat.
  const keyOf = (req: Request | string): string => (typeof req === 'string' ? req : req.url);
  const lookupInMap = (map: Map<string, Response>, req: Request | string): Response | undefined => {
    const exact = keyOf(req);
    if (map.has(exact)) return map.get(exact);
    if (typeof req !== 'string') {
      try {
        const u = new URL(req.url);
        if (!u.hash && !u.search && map.has(u.pathname)) {
          return map.get(u.pathname);
        }
      } catch {
        // Ignore unparseable URL
      }
    }
    return undefined;
  };

  const cachesApi = {
    open: vi.fn(async (name: string): Promise<MockCacheStore> => {
      const map = ensureStore(name);
      return {
        match: async (req) => lookupInMap(map, req),
        put: async (req, res) => {
          map.set(keyOf(req), res);
        },
      };
    }),
    keys: vi.fn(async () => Array.from(stores.keys())),
    delete: vi.fn(async (name: string) => stores.delete(name)),
    match: vi.fn(async (req: Request | string) => {
      for (const map of stores.values()) {
        const hit = lookupInMap(map, req);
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

  let swSource = fs.readFileSync(SW_PATH, 'utf8');
  if (options.extraAssets?.length) {
    const injected = options.extraAssets.map((u) => `  '${u}',`).join('\n');
    swSource = swSource.replace(
      /const APP_SHELL_URLS = \[\r?\n/,
      `const APP_SHELL_URLS = [\n${injected}\n`,
    );
  }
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

  const makeAssetResponse = (url: string, body = `content:${url}`, status = 200) => {
    const contentType =
      url === '/' || url === '/index.html'
        ? 'text/html; charset=utf-8'
        : /\.(m?js)$/i.test(url)
          ? 'application/javascript; charset=utf-8'
          : /\.css$/i.test(url)
            ? 'text/css; charset=utf-8'
            : url.endsWith('.webmanifest')
              ? 'application/manifest+json; charset=utf-8'
              : url.endsWith('.svg')
                ? 'image/svg+xml'
                : url.endsWith('.ico')
                  ? 'image/x-icon'
                  : 'image/png';
    const res = new Response(body, { status, headers: { 'Content-Type': contentType } });
    Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
    return res;
  };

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
    makeAssetResponse,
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
      const res = h.makeAssetResponse(url);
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
    h.fetchMock.mockResolvedValueOnce(h.makeAssetResponse('/', '<html>fresh-online</html>'));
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
    h.fetchMock.mockImplementation(async (url: string) => h.makeAssetResponse(url, `asset:${url}`));

    await h.dispatchExtendable('install');
    await h.dispatchExtendable('activate');
    h.fetchMock.mockClear();

    const sharedA = 'https://fractal.skorupski.org/#v=eyJmIjo0fQ';
    const sharedB = 'https://fractal.skorupski.org/#v=eyJmIjoyfQ';
    h.fetchMock.mockResolvedValueOnce(h.makeAssetResponse('/', '<html>online-shared-shell</html>'));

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
      if (url === '/') return hCrit.makeAssetResponse(url, 'Server Error', 503);
      return hCrit.makeAssetResponse(url, `ok:${url}`);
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
      return hOpt.makeAssetResponse(url, `ok:${url}`);
    });

    await hOpt.dispatchExtendable('install');
    expect(hOpt.skipWaiting).toHaveBeenCalledTimes(1);

    await hOpt.dispatchExtendable('activate');
    expect(hOpt.stores.has('fractal-diver-old-shell')).toBe(false);
    expect(hOpt.stores.has('other-origin-app-cache')).toBe(true);

    // 3. Failing critical /assets/* bundle rejects install and never calls skipWaiting()
    const hAssetCrit = createSwHarness({
      port: '443',
      extraAssets: ['/assets/index-deadbeef.js'],
    });
    hAssetCrit.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/assets/index-deadbeef.js') {
        return hAssetCrit.makeAssetResponse(url, 'Not Found', 404);
      }
      return hAssetCrit.makeAssetResponse(url, `ok:${url}`);
    });
    await expect(hAssetCrit.dispatchExtendable('install')).rejects.toThrow(
      /Critical precache failed.*index-deadbeef\.js/,
    );
    expect(hAssetCrit.skipWaiting).not.toHaveBeenCalled();

    // 4. Mid-deploy 200 text/html SPA fallback for /assets/*.js rejects install (no cache poisoning)
    const hAssetHtml = createSwHarness({
      port: '443',
      extraAssets: ['/assets/DebugPanel-deadbeef.js'],
    });
    hAssetHtml.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/assets/DebugPanel-deadbeef.js') {
        const res = new Response('<!doctype html><html>spa</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
        Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
        return res;
      }
      return hAssetHtml.makeAssetResponse(url, `ok:${url}`);
    });
    await expect(hAssetHtml.dispatchExtendable('install')).rejects.toThrow(
      /Critical precache failed.*DebugPanel-deadbeef\.js/,
    );
    expect(hAssetHtml.skipWaiting).not.toHaveBeenCalled();
    expect(hAssetHtml.ensureStore('fractal-diver-dev-shell').has('/assets/DebugPanel-deadbeef.js')).toBe(false);

    // 5. Optional icon returning 200 text/html SPA fallback is skipped (not cached)
    const hOptHtml = createSwHarness({ port: '443' });
    hOptHtml.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/icon-192.png') {
        const res = new Response('<!doctype html><html>spa</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
        Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
        return res;
      }
      return hOptHtml.makeAssetResponse(url, `ok:${url}`);
    });
    await hOptHtml.dispatchExtendable('install');
    expect(hOptHtml.ensureStore('fractal-diver-dev-shell').has('/icon-192.png')).toBe(false);
  });

  it('bypasses LAN HTTPS port 3443, non-GET/cross-origin requests, opaque/non-200 responses, and guards nav/asset caching', async () => {
    // 1. Port 3443 LAN HTTPS bypasses interception and clears fractal-diver caches
    const hLan = createSwHarness({ port: '3443' });
    hLan.ensureStore('fractal-diver-v1-shell').set('/', new Response('cached'));
    await hLan.dispatchExtendable('install');
    await hLan.dispatchExtendable('activate');
    expect(hLan.stores.has('fractal-diver-v1-shell')).toBe(false);
    expect(await hLan.dispatchFetch('http://localhost:3443/', { mode: 'navigate' })).toBeUndefined();

    // 2. Active production SW
    const h = createSwHarness({ port: '443' });
    h.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/') {
        return h.makeAssetResponse(url, '<html>root-shell</html>');
      }
      return h.makeAssetResponse(url, `ok:${url}`);
    });
    await h.dispatchExtendable('install');
    await h.dispatchExtendable('activate');
    h.fetchMock.mockClear();

    // Non-GET & cross-origin pass through untouched
    expect(await h.dispatchFetch('https://fractal.skorupski.org/api', { method: 'POST' })).toBeUndefined();
    expect(await h.dispatchFetch('https://example.com/other.js')).toBeUndefined();

    // SPA 200 text/html fallback for stale /assets/old-chunk.js must NOT be cached
    const htmlFallback = new Response('<html>spa fallback</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    Object.defineProperty(htmlFallback, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(htmlFallback);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/old-chunk.js');
    expect(h.ensureStore('fractal-diver-dev-runtime').size).toBe(0);

    // Valid JS bundle IS cached in runtime cache
    const validJs = new Response('export default 1;', {
      status: 200,
      headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
    });
    Object.defineProperty(validJs, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(validJs);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/fresh-chunk.js');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/fresh-chunk.js'),
    ).toBe(true);

    // Valid CSS IS cached; wrong MIME (text/plain) for .css is NOT cached
    const badCss = new Response('not css', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
    Object.defineProperty(badCss, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(badCss);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/bad.css');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/bad.css'),
    ).toBe(false);

    // Opaque & non-200 responses are NOT cached
    const opaqueRes = new Response('', { status: 200 });
    Object.defineProperty(opaqueRes, 'type', { value: 'opaque' });
    h.fetchMock.mockResolvedValueOnce(opaqueRes);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/opaque.png');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/opaque.png'),
    ).toBe(false);

    const errRes = new Response('err', { status: 500 });
    Object.defineProperty(errRes, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(errRes);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/fail.png');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/fail.png'),
    ).toBe(false);

    // Navigating to /404 (SPA 200 text/html) must NOT overwrite cached "/"
    h.fetchMock.mockResolvedValueOnce(
      new Response('<html>404-spa</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    await h.dispatchFetch('https://fractal.skorupski.org/404', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toBe('<html>root-shell</html>');

    // 3s navigation abort falls back cleanly to cached "/"
    vi.useFakeTimers();
    try {
      h.fetchMock.mockImplementationOnce(
        (_req: unknown, init?: { signal?: AbortSignal }) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          }),
      );
      const navPromise = h.dispatchFetch('https://fractal.skorupski.org/', {
        mode: 'navigate',
        destination: 'document',
      });
      await vi.advanceTimersByTimeAsync(3005);
      const timeoutRes = await navPromise;
      expect(await timeoutRes!.text()).toBe('<html>root-shell</html>');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps cached "/" intact on online nav when newer HTML references uncached /assets/* chunks and keys APP_SHELL_URLS by pathname', async () => {
    const h = createSwHarness({
      port: '443',
      extraAssets: ['/assets/index-V1.js'],
    });
    h.fetchMock.mockImplementation(async (url: string) =>
      url === '/'
        ? h.makeAssetResponse('/', '<html><script src="/assets/index-V1.js"></script></html>')
        : h.makeAssetResponse(url, `ok:${url}`),
    );
    await h.dispatchExtendable('install');
    await h.dispatchExtendable('activate');
    h.fetchMock.mockClear();

    // Online nav returns v2 HTML referencing an uncached chunk -> returned live, but SHELL_CACHE "/" stays v1
    h.fetchMock.mockResolvedValueOnce(
      h.makeAssetResponse('/', '<html><script src="/assets/index-V2.js"></script></html>'),
    );
    const liveRes = await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await liveRes!.text()).toContain('index-V2.js');
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toContain('index-V1.js');

    // Query-stringed request for an APP_SHELL_URLS asset caches under canonical pathname key
    h.fetchMock.mockResolvedValueOnce(h.makeAssetResponse('/manifest.webmanifest', '{"v":2}'));
    await h.dispatchFetch('https://fractal.skorupski.org/manifest.webmanifest?v=2');
    expect(
      h.ensureStore('fractal-diver-dev-shell').has('https://fractal.skorupski.org/manifest.webmanifest?v=2'),
    ).toBe(false);
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/manifest.webmanifest')!.clone().text()).toBe('{"v":2}');

    // Redirected online navigation to "/" still validates basic type before stripRedirectFlag and updates cache
    const redirHtml = h.makeAssetResponse('/', '<html><script src="/assets/index-V1.js"></script><!--r--></html>');
    Object.defineProperty(redirHtml, 'redirected', { value: true, configurable: true });
    h.fetchMock.mockResolvedValueOnce(redirHtml);
    const redirRes = await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(redirRes!.redirected).toBe(false);
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toContain('<!--r-->');
  });
});
