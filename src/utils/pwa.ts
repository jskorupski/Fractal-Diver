/**
 * @license
 * SPDX-License-Identifier: MIT
 */

export const IDLE_UPDATE_RELOAD_MS = 5 * 60 * 1000;
export const UPDATE_CHECK_THROTTLE_MS = 60_000;
export const PWA_RELOAD_VIEW_STORAGE_KEY = 'fractal-diver:pwa-reload-view';

/** Returns `true` when running inside an installed standalone PWA shell. */
export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as { standalone?: boolean }).standalone,
  );
}

export interface PwaReloadHooks {
  canReload?: () => boolean;
  beforeReload?: () => void;
}

export interface PwaRegistrationOptions extends PwaReloadHooks {
  isDev?: boolean;
  port?: string;
  reloadPage?: () => void;
  now?: () => number;
}

let activeReloadHooks: PwaReloadHooks | null = null;

/**
 * Registers runtime reload guards/persistence callbacks (e.g. deferring idle SW reloads
 * during wallpaper export and saving the active fractal view across silent reloads).
 */
export function setPwaReloadHooks(hooks: PwaReloadHooks | null): void {
  activeReloadHooks = hooks;
}

/**
 * Silently register `/sw.js` in production while bypassing local Vite dev / LAN ports (`:3000`, `:3443`).
 * Updates apply cleanly at online cold boot (Network-First HTML navigation in `sw.js`) or when
 * returning after `>= 5 minutes` hidden (`pendingControllerUpdate`), with zero in-app prompt or toast UI.
 */
export function registerPwaServiceWorker(options: PwaRegistrationOptions = {}): () => void {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    typeof document === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return () => {};
  }

  const envDev = Boolean((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV);
  const isDev = options.isDev ?? envDev;
  const port = options.port ?? window.location.port;

  if (isDev || port === '3000' || port === '3443') {
    if (typeof navigator.serviceWorker.getRegistrations === 'function') {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
    }
    if (typeof caches !== 'undefined') {
      void caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k.startsWith('fractal-diver-'))
              .map((k) => caches.delete(k)),
          ),
        )
        .catch(() => {});
    }
    return () => {};
  }

  const now = options.now ?? (() => Date.now());
  const reloadPage = options.reloadPage ?? (() => window.location.reload());

  let hadInitialController = Boolean(navigator.serviceWorker.controller);
  let pendingControllerUpdate = false;
  let isReloading = false;
  let hiddenSince: number | null =
    document.visibilityState === 'hidden' ? now() : null;
  let lastUpdateCheck = 0;
  let activeRegistration: ServiceWorkerRegistration | null = null;
  let disposed = false;
  let loadTimer: ReturnType<typeof setTimeout> | null = null;

  const attemptReload = (): boolean => {
    if (isReloading) return false;
    const canReloadFn = options.canReload ?? activeReloadHooks?.canReload;
    if (canReloadFn && !canReloadFn()) {
      pendingControllerUpdate = true;
      return false;
    }
    const beforeReloadFn = options.beforeReload ?? activeReloadHooks?.beforeReload;
    try {
      beforeReloadFn?.();
    } catch {
      // Ignore storage/persistence errors before reload
    }
    pendingControllerUpdate = false;
    isReloading = true;
    reloadPage();
    return true;
  };

  const onControllerChange = () => {
    if (disposed) return;
    if (!hadInitialController) {
      hadInitialController = true;
      return;
    }
    if (
      document.visibilityState === 'hidden' &&
      hiddenSince !== null &&
      now() - hiddenSince >= IDLE_UPDATE_RELOAD_MS
    ) {
      attemptReload();
      return;
    }
    pendingControllerUpdate = true;
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState === 'hidden') {
      hiddenSince = now();
      return;
    }

    if (
      pendingControllerUpdate &&
      hiddenSince !== null &&
      now() - hiddenSince >= IDLE_UPDATE_RELOAD_MS
    ) {
      if (attemptReload()) {
        return;
      }
    }

    hiddenSince = null;
    if (activeRegistration && now() - lastUpdateCheck >= UPDATE_CHECK_THROTTLE_MS) {
      lastUpdateCheck = now();
      void activeRegistration.update().catch(() => {});
    }
  };

  let registered = false;
  let idleHandle: number | null = null;
  const cancelIdle = () => {
    if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleHandle);
      idleHandle = null;
    }
  };
  const doRegister = () => {
    if (disposed || registered) return;
    registered = true;
    cancelIdle();
    if (loadTimer !== null) {
      clearTimeout(loadTimer);
      loadTimer = null;
    }
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        if (disposed) return;
        activeRegistration = reg;
        lastUpdateCheck = now();
      })
      .catch(() => {});
  };
  const scheduleIdleRegister = () => {
    if (disposed || registered) return;
    if (typeof window.requestIdleCallback === 'function') {
      if (idleHandle === null) {
        idleHandle = window.requestIdleCallback(
          () => {
            idleHandle = null;
            doRegister();
          },
          { timeout: 1500 },
        );
      }
      return;
    }
    doRegister();
  };

  navigator.serviceWorker.addEventListener?.('controllerchange', onControllerChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  if (document.readyState === 'complete') {
    scheduleIdleRegister();
  } else {
    window.addEventListener('load', scheduleIdleRegister, { once: true });
    loadTimer = setTimeout(scheduleIdleRegister, 1200);
  }

  return () => {
    disposed = true;
    cancelIdle();
    if (loadTimer !== null) {
      clearTimeout(loadTimer);
      loadTimer = null;
    }
    window.removeEventListener('load', scheduleIdleRegister);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    navigator.serviceWorker.removeEventListener?.('controllerchange', onControllerChange);
  };
}
