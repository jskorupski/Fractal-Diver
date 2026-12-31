/**
 * @license
 * SPDX-License-Identifier: MIT
 */

const CACHE_VERSION = 'fractal-diver-dev';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const RUNTIME_CACHE = `${CACHE_VERSION}-runtime`;
const IS_DEV_SERVER = self.location.port === '3000' || self.location.port === '3443';

const APP_SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/favicon-32x32.png',
  '/favicon-48x48.png',
  '/favicon.svg',
  '/icon-maskable.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

/**
 * Strip `redirected: true` before caching or returning a navigation Response so
 * Chromium/Android WebAPK top-level navigations never fail on cached redirects.
 */
async function stripRedirectFlag(response) {
  if (!response?.redirected) {
    return response;
  }
  const body = await response.clone().arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

function isCriticalShellUrl(url) {
  return url === '/' || url === '/index.html' || url.startsWith('/assets/');
}

function isCacheableAssetResponse(pathname, response) {
  if (!response?.ok || response.type !== 'basic') return false;
  const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
  if (pathname === '/' || pathname === '/index.html') {
    return contentType.includes('text/html');
  }
  if (contentType.includes('text/html')) return false;
  if (pathname.startsWith('/assets/')) {
    if (/\.(m?js)$/i.test(pathname) && !contentType.includes('javascript')) return false;
    if (/\.css$/i.test(pathname) && !contentType.includes('text/css')) return false;
  }
  return true;
}

function htmlMatchesShellAssets(html) {
  const refs = html.match(/\/assets\/[^"'`\s>?#]+\.(?:m?js|css)/gi);
  if (!refs || refs.length === 0) {
    return !APP_SHELL_URLS.some((u) => u.startsWith('/assets/'));
  }
  return refs.every((ref) => APP_SHELL_URLS.includes(ref));
}

self.addEventListener('install', (event) => {
  if (IS_DEV_SERVER) {
    event.waitUntil(self.skipWaiting());
    return;
  }
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.all(
        APP_SHELL_URLS.map(async (url) => {
          try {
            const res = await fetch(url, {
              cache: url.startsWith('/assets/') ? 'default' : 'no-cache',
            });
            if (!isCacheableAssetResponse(url, res)) {
              if (isCriticalShellUrl(url)) {
                const contentType = res?.headers?.get?.('content-type') || 'unknown';
                throw new Error(
                  `Critical precache failed (${res?.status ?? 'no-response'}, ${res?.type ?? 'no-type'}, ${contentType}): ${url}`,
                );
              }
              return;
            }
            await cache.put(url, await stripRedirectFlag(res));
          } catch (err) {
            if (isCriticalShellUrl(url)) {
              throw err;
            }
            // Optional icon asset failure resolves lazily on first fetch when back online
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (
            key.startsWith('fractal-diver-') &&
            (IS_DEV_SERVER || (key !== SHELL_CACHE && key !== RUNTIME_CACHE))
          ) {
            return caches.delete(key);
          }
          return Promise.resolve(false);
        }),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  if (IS_DEV_SERVER) return;
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/cdn-cgi/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/')
  ) {
    return;
  }

  // 1. HTML Navigation: Network-First (3s timeout) so online cold boots get the latest release
  // immediately, with instant fallback to cached shell when offline or on flaky networks.
  if (request.mode === 'navigate' || request.destination === 'document') {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(SHELL_CACHE);
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;

        try {
          const networkResponse = await fetch(
            request,
            controller ? { signal: controller.signal } : undefined,
          );
          if (networkResponse?.ok) {
            const shouldCacheRoot =
              (url.pathname === '/' || url.pathname === '/index.html') &&
              isCacheableAssetResponse(url.pathname, networkResponse);
            const cleanResponse = await stripRedirectFlag(networkResponse);
            if (shouldCacheRoot) {
              const html = await cleanResponse.clone().text();
              if (htmlMatchesShellAssets(html)) {
                await shellCache.put('/', cleanResponse.clone());
              }
            }
            return cleanResponse;
          }
        } catch {
          // Offline or network timeout -> serve cached shell
        } finally {
          if (timer !== null) clearTimeout(timer);
        }

        const cachedRoot =
          (await shellCache.match('/')) ||
          (await caches.match('/')) ||
          (await caches.match('/index.html'));
        if (cachedRoot) {
          return stripRedirectFlag(cachedRoot);
        }

        return new Response('Offline - Fractal Diver App Shell', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        });
      })(),
    );
    return;
  }

  // 2. Same-origin static assets & hashed bundles: Cache-First with runtime caching
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) {
        return stripRedirectFlag(cached);
      }

      try {
        const response = await fetch(request);
        if (isCacheableAssetResponse(url.pathname, response)) {
          const cleanResponse = await stripRedirectFlag(response);
          const isAppShellAsset = APP_SHELL_URLS.includes(url.pathname);
          const targetCacheName = isAppShellAsset ? SHELL_CACHE : RUNTIME_CACHE;
          const cache = await caches.open(targetCacheName);
          await cache.put(isAppShellAsset ? url.pathname : request, cleanResponse.clone());
          return cleanResponse;
        }
        return response;
      } catch {
        const fallback = await caches.match(url.pathname);
        if (fallback) return stripRedirectFlag(fallback);
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
});
