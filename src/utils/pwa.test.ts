/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isStandaloneDisplayMode,
  registerPwaServiceWorker,
  setPwaReloadHooks,
  IDLE_UPDATE_RELOAD_MS,
  PWA_RELOAD_VIEW_STORAGE_KEY,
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
    setPwaReloadHooks(null);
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

  it('exposes PWA_RELOAD_VIEW_STORAGE_KEY and detects standalone display mode safely', () => {
    expect(PWA_RELOAD_VIEW_STORAGE_KEY).toBe('fractal-diver:pwa-reload-view');

    const origMatchMedia = window.matchMedia;
    const origStandalone = Object.getOwnPropertyDescriptor(navigator, 'standalone');
    try {
      Object.defineProperty(window, 'matchMedia', {
        value: vi.fn().mockReturnValue({ matches: false }),
        configurable: true,
        writable: true,
      });
      expect(isStandaloneDisplayMode()).toBe(false);

      Object.defineProperty(window, 'matchMedia', {
        value: vi.fn().mockReturnValue({ matches: true }),
        configurable: true,
        writable: true,
      });
      expect(isStandaloneDisplayMode()).toBe(true);

      Object.defineProperty(window, 'matchMedia', {
        value: vi.fn().mockReturnValue({ matches: false }),
        configurable: true,
        writable: true,
      });
      Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
      expect(isStandaloneDisplayMode()).toBe(true);

      // SSR safety when window is undefined
      const savedWindow = globalThis.window;
      vi.stubGlobal('window', undefined);
      try {
        expect(isStandaloneDisplayMode()).toBe(false);
      } finally {
        vi.stubGlobal('window', savedWindow);
      }
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        value: origMatchMedia,
        configurable: true,
        writable: true,
      });
      if (origStandalone) Object.defineProperty(navigator, 'standalone', origStandalone);
      else delete (navigator as unknown as Record<string, unknown>).standalone;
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

    const cleanupPort3000 = registerPwaServiceWorker({ isDev: false, port: '3000' });
    await vi.runAllTicks();
    expect(register).not.toHaveBeenCalled();
    cleanupPort3000();

    // Swallows rejected getRegistrations() / caches.keys() in dev bypass
    const { getRegistrations: rejectRegs } = setupMockSw({ readyState: 'complete' });
    rejectRegs.mockRejectedValueOnce(new Error('denied'));
    cacheKeys.mockRejectedValueOnce(new Error('cache error'));
    const cleanupErr = registerPwaServiceWorker({ isDev: true, port: '3000' });
    await vi.runAllTicks();
    cleanupErr();
  });

  it('ignores the first controllerchange when no initial controller existed and clears loadTimer on cleanup', async () => {
    let clock = 5_000_000;
    const reloadPage = vi.fn();
    const { swMock, register } = setupMockSw({
      controller: null,
      readyState: 'loading',
    });

    const cleanup = registerPwaServiceWorker({
      isDev: false,
      port: '443',
      reloadPage,
      now: () => clock,
    });

    // First-ever controller claim should NOT queue a reload even after >= 5m hidden
    swMock.dispatchEvent('controllerchange');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS + 1000;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reloadPage).not.toHaveBeenCalled();

    // Cleanup before 1200ms loadTimer fires cancels registration
    cleanup();
    vi.advanceTimersByTime(2000);
    await vi.runAllTicks();
    expect(register).not.toHaveBeenCalled();

    // Second controllerchange after cleanup is ignored (disposed guard)
    swMock.dispatchEvent('controllerchange');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('swallows beforeReload errors, respects option hook precedence, and swallows rejected update()', async () => {
    let clock = 6_000_000;
    const reloadPage = vi.fn();
    const globalBefore = vi.fn();
    const optBefore = vi.fn(() => {
      throw new Error('storage quota');
    });
    const { swMock, update } = setupMockSw({
      controller: {},
      readyState: 'complete',
    });
    update.mockRejectedValueOnce(new Error('network down'));

    setPwaReloadHooks({
      canReload: () => false,
      beforeReload: globalBefore,
    });

    const cleanup = registerPwaServiceWorker({
      isDev: false,
      port: '443',
      reloadPage,
      canReload: () => true,
      beforeReload: optBefore,
      now: () => clock,
    });
    await vi.runAllTicks();

    // Trigger rejected registration.update() after throttle window
    clock += UPDATE_CHECK_THROTTLE_MS;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.runAllTicks();
    expect(update).toHaveBeenCalledTimes(1);

    // Options override global hooks; thrown beforeReload still reloads
    swMock.dispatchEvent('controllerchange');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    clock += IDLE_UPDATE_RELOAD_MS;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(optBefore).toHaveBeenCalledTimes(1);
    expect(globalBefore).not.toHaveBeenCalled();
    expect(reloadPage).toHaveBeenCalledTimes(1);
    cleanup();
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
});
