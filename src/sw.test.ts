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
    if (map.has(exact)) return map.get(exact)!.clone();
    if (typeof req !== 'string') {
      try {
        const u = new URL(req.url);
        if (!u.hash && !u.search && map.has(u.pathname)) {
          return map.get(u.pathname)!.clone();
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
    // Seed non-JS/CSS files to verify they are excluded from APP_SHELL_URLS and hash
    fs.writeFileSync(path.join(assetsDir, 'og-image.jpg'), 'fake-jpeg');
    fs.writeFileSync(path.join(assetsDir, 'index-AAA111.js.map'), '{"version":3}');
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
    expect(stamped1).not.toContain('index-AAA111.js.map');

    // Re-running on identical inputs produces the exact same SHA-256 hash
    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    closeBundle();
    const stampedRepeat = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    expect(stampedRepeat).toBe(stamped1);

    // Mutating non-JS/CSS asset does not change the hash
    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    fs.writeFileSync(path.join(assetsDir, 'og-image.jpg'), 'fake-jpeg-v2');
    closeBundle();
    expect(fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8')).toBe(stamped1);

    // Mutating JS asset, index.html, or manifest.webmanifest each change the hash deterministically
    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    fs.writeFileSync(path.join(assetsDir, 'index-AAA111.js'), 'console.log("app v2");');
    closeBundle();
    const stamped2 = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    const match2 = /const CACHE_VERSION = '(fractal-diver-v1\.2\.3-[0-9a-f]{8})';/.exec(stamped2);
    expect(match2).not.toBeNull();
    expect(match2![1]).not.toBe(match1![1]);

    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>v2</body></html>');
    closeBundle();
    const matchHtml = /const CACHE_VERSION = '(fractal-diver-v1\.2\.3-[0-9a-f]{8})';/.exec(
      fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8'),
    );
    expect(matchHtml![1]).not.toBe(match2![1]);

    fs.copyFileSync(SW_PATH, path.join(distDir, 'sw.js'));
    fs.writeFileSync(path.join(distDir, 'manifest.webmanifest'), '{"name":"Fractal Diver v2"}');
    closeBundle();
    const matchManifest = /const CACHE_VERSION = '(fractal-diver-v1\.2\.3-[0-9a-f]{8})';/.exec(
      fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8'),
    );
    expect(matchManifest![1]).not.toBe(matchHtml![1]);
  });

  it('handles pwaAutoVersionPlugin edge cases (missing files, malformed package.json, CRLF, missing markers)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fd-sw-plugin-edge-'));
    tempDirs.push(tmpDir);
    const distDir = path.join(tmpDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    const closeBundle = pwaAutoVersionPlugin(distDir).closeBundle as () => void;

    // 1. Missing sw.js / index.html returns early without throwing
    expect(() => closeBundle()).not.toThrow();

    // 2. Malformed package.json falls back to 0.0.0; missing manifest/assetsDir still stamps
    fs.writeFileSync(path.join(tmpDir, 'package.json'), '{not-json');
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html></html>');
    const crlfSw = fs.readFileSync(SW_PATH, 'utf8').replace(/\n/g, '\r\n');
    fs.writeFileSync(path.join(distDir, 'sw.js'), crlfSw);
    closeBundle();
    const stampedNoAssets = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    expect(stampedNoAssets).toMatch(/const CACHE_VERSION = 'fractal-diver-v0\.0\.0-[0-9a-f]{8}';/);

    // 3. CRLF sw.js with bundled assets injects assets cleanly
    const assetsDir = path.join(distDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'z-last.js'), 'export const z=1;');
    fs.writeFileSync(path.join(assetsDir, 'a-first.css'), 'a{}');
    fs.writeFileSync(path.join(distDir, 'sw.js'), crlfSw);
    closeBundle();
    const stampedCrlf = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
    const firstIdx = stampedCrlf.indexOf("'/assets/a-first.css'");
    const lastIdx = stampedCrlf.indexOf("'/assets/z-last.js'");
    expect(firstIdx).toBeGreaterThan(-1);
    expect(lastIdx).toBeGreaterThan(firstIdx);

    // 4. Missing CACHE_VERSION marker throws explicitly
    fs.writeFileSync(path.join(distDir, 'sw.js'), 'const APP_SHELL_URLS = [\n];\n');
    expect(() => closeBundle()).toThrow(/missing CACHE_VERSION marker/);

    // 5. Missing APP_SHELL_URLS marker throws explicitly when JS/CSS assets exist
    fs.writeFileSync(path.join(distDir, 'sw.js'), "const CACHE_VERSION = 'fractal-diver-dev';\n");
    expect(() => closeBundle()).toThrow(/missing APP_SHELL_URLS marker/);

    // 6. Missing APP_SHELL_URLS marker is tolerated when assetsDir is empty
    fs.rmSync(assetsDir, { recursive: true, force: true });
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'sw.js'), "const CACHE_VERSION = 'fractal-diver-dev';\n");
    expect(() => closeBundle()).not.toThrow();
  });

  it('precaches hashed /assets/* URLs with cache: "default" and "/" & "/manifest.webmanifest" with cache: "no-cache"', async () => {
    const h = createSwHarness({
      port: '443',
      extraAssets: ['/assets/index-HASH1234.js'],
    });
    h.fetchMock.mockImplementation(async (url: string) => h.makeAssetResponse(url, `ok:${url}`));

    await h.dispatchExtendable('install');
    expect(h.fetchMock).toHaveBeenCalledWith('/assets/index-HASH1234.js', { cache: 'default' });
    expect(h.fetchMock).toHaveBeenCalledWith('/', { cache: 'no-cache' });
    expect(h.fetchMock).toHaveBeenCalledWith('/manifest.webmanifest', { cache: 'no-cache' });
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

    // 6. Optional icon returning HTTP 404 is skipped without aborting install
    const hOpt404 = createSwHarness({ port: '443' });
    hOpt404.fetchMock.mockImplementation(async (url: string) =>
      url === '/icon-512.png'
        ? hOpt404.makeAssetResponse(url, 'Not Found', 404)
        : hOpt404.makeAssetResponse(url, `ok:${url}`),
    );
    await hOpt404.dispatchExtendable('install');
    expect(hOpt404.ensureStore('fractal-diver-dev-shell').has('/icon-512.png')).toBe(false);
    expect(hOpt404.skipWaiting).toHaveBeenCalledTimes(1);

    // 7. Critical "/" returning null/undefined fetch response rejects with no-response error
    const hNull = createSwHarness({ port: '443' });
    hNull.fetchMock.mockImplementation(async (url: string) =>
      url === '/' ? undefined : hNull.makeAssetResponse(url, `ok:${url}`),
    );
    await expect(hNull.dispatchExtendable('install')).rejects.toThrow(/no-response/);

    // 8. Critical "/index.html" injected in APP_SHELL_URLS rejects install on non-HTML 200
    const hIndexHtml = createSwHarness({
      port: '443',
      extraAssets: ['/index.html'],
    });
    hIndexHtml.fetchMock.mockImplementation(async (url: string) => {
      if (url === '/index.html') {
        const res = new Response('not html', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
        Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
        return res;
      }
      return hIndexHtml.makeAssetResponse(url, `ok:${url}`);
    });
    await expect(hIndexHtml.dispatchExtendable('install')).rejects.toThrow(
      /Critical precache failed.*\/index\.html/,
    );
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

    // Valid JS bundle IS cached in runtime cache and subsequent fetch is served from cache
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
    h.fetchMock.mockClear();
    const cachedJs = await h.dispatchFetch('https://fractal.skorupski.org/assets/fresh-chunk.js');
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(await cachedJs!.text()).toBe('export default 1;');

    // Wrong MIME for .mjs is NOT cached
    const badMjs = new Response('not js', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
    Object.defineProperty(badMjs, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(badMjs);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/bad.mjs');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/bad.mjs'),
    ).toBe(false);

    // Valid CSS IS cached; wrong MIME (text/plain) for .css is NOT cached
    const validCss = new Response('body{color:#fff}', {
      status: 200,
      headers: { 'Content-Type': 'text/css; charset=utf-8' },
    });
    Object.defineProperty(validCss, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(validCss);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/good.css');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/good.css'),
    ).toBe(true);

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

    // Opaque, cors, & non-200 responses are NOT cached
    const opaqueRes = new Response('', { status: 200 });
    Object.defineProperty(opaqueRes, 'type', { value: 'opaque' });
    h.fetchMock.mockResolvedValueOnce(opaqueRes);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/opaque.png');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/opaque.png'),
    ).toBe(false);

    const corsRes = new Response('x', { status: 200, headers: { 'Content-Type': 'image/png' } });
    Object.defineProperty(corsRes, 'type', { value: 'cors' });
    h.fetchMock.mockResolvedValueOnce(corsRes);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/cors.png');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/cors.png'),
    ).toBe(false);

    const errRes = new Response('err', { status: 500 });
    Object.defineProperty(errRes, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(errRes);
    await h.dispatchFetch('https://fractal.skorupski.org/assets/fail.png');
    expect(
      h.ensureStore('fractal-diver-dev-runtime').has('https://fractal.skorupski.org/assets/fail.png'),
    ).toBe(false);

    // Vite dev internal prefixes (/src/, /@, /node_modules/) pass through untouched
    expect(await h.dispatchFetch('https://fractal.skorupski.org/src/main.tsx')).toBeUndefined();
    expect(await h.dispatchFetch('https://fractal.skorupski.org/@vite/client')).toBeUndefined();
    expect(await h.dispatchFetch('https://fractal.skorupski.org/node_modules/three/index.js')).toBeUndefined();

    // Offline asset fetch falls back to pathname match for cached shell asset; uncached returns 504
    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const fallbackManifest = await h.dispatchFetch('https://fractal.skorupski.org/manifest.webmanifest?offline=1');
    expect(fallbackManifest!.status).toBe(200);
    expect(await fallbackManifest!.text()).toBe('ok:/manifest.webmanifest');

    h.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const offlineMiss = await h.dispatchFetch('https://fractal.skorupski.org/assets/missing.js');
    expect(offlineMiss!.status).toBe(504);

    // Non-ok navigation falls back to cached "/"
    h.fetchMock.mockResolvedValueOnce(h.makeAssetResponse('/', 'bad gateway', 502));
    const nav502Fallback = await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(nav502Fallback!.status).toBe(200);
    expect(await nav502Fallback!.text()).toBe('<html>root-shell</html>');

    // Non-HTML 200 on "/" must NOT overwrite cached "/"
    const textRoot = new Response('plain-text', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    Object.defineProperty(textRoot, 'type', { value: 'basic' });
    h.fetchMock.mockResolvedValueOnce(textRoot);
    await h.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toBe('<html>root-shell</html>');

    // Navigating to /index.html updates cached "/"
    h.fetchMock.mockResolvedValueOnce(h.makeAssetResponse('/index.html', '<html>via-index-html</html>'));
    await h.dispatchFetch('https://fractal.skorupski.org/index.html', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toBe('<html>via-index-html</html>');

    // Empty-cache offline navigation returns 503 plain text shell message
    const hEmpty = createSwHarness({ port: '443' });
    hEmpty.fetchMock.mockRejectedValueOnce(new Error('offline'));
    const emptyNav = await hEmpty.dispatchFetch('https://fractal.skorupski.org/', {
      mode: 'navigate',
      destination: 'document',
    });
    expect(emptyNav!.status).toBe(503);
    expect(await emptyNav!.text()).toContain('Offline - Fractal Diver App Shell');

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
    expect(await h.ensureStore('fractal-diver-dev-shell').get('/')!.clone().text()).toBe('<html>via-index-html</html>');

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
      expect(await timeoutRes!.text()).toBe('<html>via-index-html</html>');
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
