/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  registerPwaServiceWorker,
  setPwaReloadHooks,
  IDLE_UPDATE_RELOAD_MS,
  UPDATE_CHECK_THROTTLE_MS,
} from './pwa';

function setupMockSw(options: {
  controller?: object | null;
  readyState?: DocumentReadyState;
} = {}) {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const update = vi.fn().mockResolvedValue(undefined);
  const unregister = vi.fn().mockResolvedValue(true);
  const reg = { update, unregister } as unknown as ServiceWorkerRegistration;
  const register = vi.fn().mockResolvedValue(reg);
  const getRegistrations = vi.fn().mockResolvedValue([reg]);

  const swMock = {
    controller: options.controller ?? null,
    register,
    getRegistrations,
    addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
      listeners.get(type)?.delete(cb);
    }),
    dispatchEvent: (type: string) => {
      for (const cb of listeners.get(type) ?? []) {
        if (typeof cb === 'function') cb(new Event(type));
      }
    },
  };

  Object.defineProperty(navigator, 'serviceWorker', {
    value: swMock,
    configurable: true,
    writable: true,
  });

  if (options.readyState) {
    Object.defineProperty(document, 'readyState', {
      value: options.readyState,
      configurable: true,
    });
  }

  return { swMock, reg, register, update, unregister, getRegistrations };
}

describe('PWA silent Service Worker lifecycle (src/utils/pwa.ts)', () => {
  const originalReadyState = Object.getOwnPropertyDescriptor(document, 'readyState');
  const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const originalCaches = (globalThis as Record<string, unknown>).caches;
  const originalSw = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');

  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalReadyState) Object.defineProperty(document, 'readyState', originalReadyState);
    if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
    if (originalSw) Object.defineProperty(navigator, 'serviceWorker', originalSw);
    else delete (navigator as unknown as Record<string, unknown>).serviceWorker;

    if (originalCaches === undefined) {
      delete (globalThis as Record<string, unknown>).caches;
    } else {
      (globalThis as Record<string, unknown>).caches = originalCaches;
    }
  });

  it('registers /sw.js immediately when document is complete', async () => {
    const { register } = setupMockSw({ readyState: 'complete' });
    const cleanup = registerPwaServiceWorker({ isDev: false, port: '443' });

    await vi.runAllTicks();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
    cleanup();
  });

  it('waits for window load or 1200ms fallback when document is still loading', async () => {
    const { register } = setupMockSw({ readyState: 'loading' });
    const cleanup = registerPwaServiceWorker({ isDev: false, port: '443' });

    expect(register).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1200);
    await vi.runAllTicks();

    expect(register).toHaveBeenCalledTimes(1);

    // Firing load afterward must not double-register
    window.dispatchEvent(new Event('load'));
    expect(register).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('registers on window load before the 1200ms fallback elapses', async () => {
    const { register } = setupMockSw({ readyState: 'loading' });
    const cleanup = registerPwaServiceWorker({ isDev: false, port: '443' });

    window.dispatchEvent(new Event('load'));
    await vi.runAllTicks();
    expect(register).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1500);
    expect(register).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('bypasses registration and purges fractal-diver-* caches on dev/LAN ports', async () => {
    const { register, unregister, getRegistrations } = setupMockSw({ readyState: 'complete' });
    const cacheDelete = vi.fn().mockResolvedValue(true);
    const cacheKeys = vi
      .fn()
      .mockResolvedValue(['fractal-diver-v0.0.0-abc12345-shell', 'unrelated-cache']);
    (globalThis as Record<string, unknown>).caches = {
      keys: cacheKeys,
      delete: cacheDelete,
    };

    const cleanupDev = registerPwaServiceWorker({ isDev: true, port: '5173' });
    await vi.runAllTicks();
    expect(register).not.toHaveBeenCalled();
    expect(getRegistrations).toHaveBeenCalledTimes(1);
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(cacheDelete).toHaveBeenCalledWith('fractal-diver-v0.0.0-abc12345-shell');
    expect(cacheDelete).not.toHaveBeenCalledWith('unrelated-cache');
    cleanupDev();

    const cleanupLan = registerPwaServiceWorker({ isDev: false, port: '3443' });
    await vi.runAllTicks();
    expect(register).not.toHaveBeenCalled();
    cleanupLan();
  });

  it('never reloads mid-session on controllerchange, reloads silently only after >= 5m idle, and throttles visibility update checks', async () => {
    let clock = 1_000_000;
    const reloadPage = vi.fn();
    const { swMock, update } = setupMockSw({
      controller: {},
      readyState: 'complete',
    });

    const cleanup = registerPwaServiceWorker({
      isDev: false,
      port: '443',
      reloadPage,
      now: () => clock,
    });
    await vi.runAllTicks();

    // Update activates while user is actively viewing: must NOT interrupt
    swMock.dispatchEvent('controllerchange');
    expect(reloadPage).not.toHaveBeenCalled();

    // Short background switch (< 5 min): must NOT reload on wake, and checks update once
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS - 10_000;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reloadPage).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);

    // Within 60s throttle window, extra visible transitions do not re-poll registration.update()
    clock += 5_000;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);

    // After throttle window passes, visible check triggers update again
    clock += UPDATE_CHECK_THROTTLE_MS;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(2);

    // Idle away >= 5 min -> waking silently reloads into the pending updated controller
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reloadPage).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('reloads immediately if controllerchange arrives while already hidden >= 5m', async () => {
    let clock = 2_000_000;
    const reloadPage = vi.fn();
    const { swMock } = setupMockSw({
      controller: {},
      readyState: 'complete',
    });

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    const cleanup = registerPwaServiceWorker({
      isDev: false,
      port: '443',
      reloadPage,
      now: () => clock,
    });
    await vi.runAllTicks();

    clock += IDLE_UPDATE_RELOAD_MS + 1000;
    swMock.dispatchEvent('controllerchange');
    expect(reloadPage).toHaveBeenCalledTimes(1);
    // Second controllerchange before teardown must not double-invoke reloadPage / beforeReload
    swMock.dispatchEvent('controllerchange');
    expect(reloadPage).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('handles missing serviceWorker or rejected registration cleanly', async () => {
    const { register } = setupMockSw({ readyState: 'complete' });
    register.mockRejectedValueOnce(new Error('SW denied'));
    const cleanup = registerPwaServiceWorker({ isDev: false, port: '443' });
    await vi.runAllTicks();
    cleanup();

    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    const noopCleanup = registerPwaServiceWorker({ isDev: false, port: '443' });
    expect(() => noopCleanup()).not.toThrow();
  });

  it('defers idle-wake reload when canReload returns false and invokes beforeReload before reloading', async () => {
    let clock = 3_000_000;
    let busy = true;
    const reloadPage = vi.fn();
    const beforeReload = vi.fn();
    const { swMock } = setupMockSw({
      controller: {},
      readyState: 'complete',
    });

    setPwaReloadHooks({
      canReload: () => !busy,
      beforeReload,
    });

    const cleanup = registerPwaServiceWorker({
      isDev: false,
      port: '443',
      reloadPage,
      now: () => clock,
    });
    await vi.runAllTicks();

    // Update arrives while visible
    swMock.dispatchEvent('controllerchange');

    // Hide for >= 5m while busy (e.g. wallpaper capture) -> waking must NOT reload
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS + 500;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reloadPage).not.toHaveBeenCalled();
    expect(beforeReload).not.toHaveBeenCalled();

    // Once no longer busy, next >= 5m idle-wake runs beforeReload then reloads
    busy = false;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(beforeReload).toHaveBeenCalledTimes(1);
    expect(reloadPage).toHaveBeenCalledTimes(1);

    setPwaReloadHooks(null);
    cleanup();
  });

  it('defers SW registration to requestIdleCallback when available and cancels it on cleanup', async () => {
    const { register } = setupMockSw({ readyState: 'loading' });
    let idleCb: IdleRequestCallback | null = null;
    const reqIdle = vi.fn((cb: IdleRequestCallback) => {
      idleCb = cb;
      return 42;
    });
    const cancelIdle = vi.fn();
    Object.defineProperty(window, 'requestIdleCallback', {
      value: reqIdle,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      value: cancelIdle,
      configurable: true,
      writable: true,
    });

    try {
      const cleanup = registerPwaServiceWorker({ isDev: false, port: '443' });
      window.dispatchEvent(new Event('load'));
      expect(reqIdle).toHaveBeenCalledTimes(1);
      expect(register).not.toHaveBeenCalled();

      idleCb!({ didTimeout: false, timeRemaining: () => 50 });
      await vi.runAllTicks();
      expect(register).toHaveBeenCalledTimes(1);
      cleanup();

      // Cleanup before idle fires cancels pending idle registration
      const { register: register2 } = setupMockSw({ readyState: 'complete' });
      const cleanup2 = registerPwaServiceWorker({ isDev: false, port: '443' });
      expect(reqIdle).toHaveBeenCalledTimes(2);
      cleanup2();
      expect(cancelIdle).toHaveBeenCalledWith(42);
      expect(register2).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as Record<string, unknown>).requestIdleCallback;
      delete (window as unknown as Record<string, unknown>).cancelIdleCallback;
    }
  });

  it('precaches hashed /assets/* URLs with cache: "default" and "/" & "/manifest.webmanifest" with cache: "no-cache" in public/sw.js', async () => {
    const swPath = path.resolve(__dirname, '../../public/sw.js');
    const rawSw = fs.readFileSync(swPath, 'utf8');
    // Inject a hashed /assets/* bundle URL just as pwaAutoVersionPlugin does during production builds
    const stampedSw = rawSw.replace(
      /const APP_SHELL_URLS = \[\r?\n/,
      "const APP_SHELL_URLS = [\n  '/assets/index-HASH1234.js',\n",
    );

    const stores = new Map<string, Map<string, Response>>();
    const cachesMock = {
      open: vi.fn(async (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const map = stores.get(name)!;
        return {
          match: async (req: string) => map.get(req),
          put: async (req: string, res: Response) => {
            map.set(req, res);
          },
        };
      }),
      keys: vi.fn(async () => Array.from(stores.keys())),
      delete: vi.fn(async (name: string) => stores.delete(name)),
    };

    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const selfMock = {
      location: { origin: 'https://fractal.skorupski.org', port: '443' },
      skipWaiting: vi.fn().mockResolvedValue(undefined),
      clients: { claim: vi.fn().mockResolvedValue(undefined) },
      addEventListener: (type: string, cb: (event: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type)!.push(cb);
      },
    };
    const fetchMock = vi.fn(async (url: string) => {
      const contentType =
        url === '/'
          ? 'text/html; charset=utf-8'
          : url.endsWith('.js')
            ? 'application/javascript; charset=utf-8'
            : url.endsWith('.webmanifest')
              ? 'application/manifest+json; charset=utf-8'
              : 'image/png';
      const res = new Response(`ok:${url}`, { status: 200, headers: { 'Content-Type': contentType } });
      Object.defineProperty(res, 'type', { value: 'basic', configurable: true });
      return res;
    });

    new Function('self', 'caches', 'fetch', 'Response', 'Headers', 'URL', stampedSw)(
      selfMock,
      cachesMock,
      fetchMock,
      Response,
      Headers,
      URL,
    );

    const promises: Promise<unknown>[] = [];
    for (const cb of listeners.get('install') ?? []) {
      cb({ waitUntil: (p: Promise<unknown>) => promises.push(p) });
    }
    await Promise.all(promises);

    expect(fetchMock).toHaveBeenCalledWith('/assets/index-HASH1234.js', { cache: 'default' });
    expect(fetchMock).toHaveBeenCalledWith('/', { cache: 'no-cache' });
    expect(fetchMock).toHaveBeenCalledWith('/manifest.webmanifest', { cache: 'no-cache' });
  });
});
