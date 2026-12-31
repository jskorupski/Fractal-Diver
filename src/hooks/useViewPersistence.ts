/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect } from 'react';
import type { FractalViewState } from '../utils/debugBridge';
import { PWA_RELOAD_VIEW_STORAGE_KEY, isStandaloneDisplayMode, setPwaReloadHooks } from '../utils/pwa';
import {
  type DecodedViewHash,
  type ViewNavMode,
  type ViewWaypoint,
  createWaypoint,
  decodeViewHash,
  encodeViewHash,
  isWaypointDistinct,
} from '../utils/viewHistory';

/** Clears `#v=` from browser URL bar on first navigation while preserving pathname and query params. */
export function clearStaleViewHash(): void {
  if (typeof window === 'undefined' || isStandaloneDisplayMode()) return;
  if (!window.location.hash.startsWith('#v=')) return;
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch {
    // Ignore history restrictions in sandboxed/opaque origins
  }
}

/** Reads initial boot view synchronously from PWA `sessionStorage` reload slot or `#v=` URL hash. */
export function readBootView(): {
  bootView: DecodedViewHash | null;
  bootedFromSession: boolean;
} {
  let bootView: DecodedViewHash | null = null;
  let bootedFromSession = false;
  if (typeof window !== 'undefined') {
    try {
      const saved = window.sessionStorage?.getItem(PWA_RELOAD_VIEW_STORAGE_KEY);
      if (saved) {
        bootView = decodeViewHash(saved);
        if (bootView) bootedFromSession = true;
      }
    } catch {
      // Ignore sessionStorage restrictions
    }
    if (!bootView) {
      bootView = decodeViewHash(window.location.hash);
    }
  }
  return { bootView, bootedFromSession };
}

interface UseViewPersistenceOptions {
  bootedFromSession: boolean;
  fractalTypeRef: React.MutableRefObject<number>;
  fractalViewsRef: React.MutableRefObject<Record<number, FractalViewState>>;
  isCapturingRef: React.MutableRefObject<boolean>;
  navModeRef?: React.MutableRefObject<ViewNavMode>;
  viewHistoryRef?: React.MutableRefObject<ViewWaypoint[]>;
  redoHistoryRef?: React.MutableRefObject<ViewWaypoint[]>;
  pushViewToHistory: (targetType: number, snapView?: FractalViewState) => void;
  restoreDecodedView: (targetType: number, nextView: DecodedViewHash['view']) => void;
  onBeforeRestore?: () => void;
}

/**
 * Registers PWA silent-reload view preservation (`sessionStorage`) and listens for live
 * `hashchange` `#v=` navigation events.
 */
export function useViewPersistence({
  bootedFromSession,
  fractalTypeRef,
  fractalViewsRef,
  isCapturingRef,
  navModeRef,
  viewHistoryRef,
  redoHistoryRef,
  pushViewToHistory,
  restoreDecodedView,
  onBeforeRestore,
}: UseViewPersistenceOptions): void {
  useEffect(() => {
    if (bootedFromSession && typeof window !== 'undefined') {
      try {
        window.sessionStorage?.removeItem(PWA_RELOAD_VIEW_STORAGE_KEY);
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
    setPwaReloadHooks({
      canReload: () => !isCapturingRef.current,
      beforeReload: () => {
        const activeType = fractalTypeRef.current;
        const activeView = fractalViewsRef.current[activeType];
        if (!activeView || typeof window === 'undefined') return;
        try {
          const hash = encodeViewHash(activeType, {
            ...activeView,
            ...(navModeRef?.current === 'fly' ? { navMode: 'fly' as const } : {}),
          });
          window.sessionStorage?.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, hash);
        } catch {
          // Ignore sessionStorage quota/security errors
        }
      },
    });
    return () => {
      setPwaReloadHooks(null);
    };
  }, [bootedFromSession, fractalTypeRef, fractalViewsRef, isCapturingRef, navModeRef]);

  useEffect(() => {
    const onHashChange = () => {
      const decoded = decodeViewHash(window.location.hash);
      if (!decoded) return;
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (curView) {
        const curWp = createWaypoint(curType, {
          ...curView,
          ...(navModeRef?.current === 'fly' ? { navMode: 'fly' as const } : {}),
        });
        const nextWp = createWaypoint(decoded.fractalType, decoded.view);
        const undoTop = viewHistoryRef?.current[viewHistoryRef.current.length - 1];
        const redoTop = redoHistoryRef?.current[redoHistoryRef.current.length - 1];
        const matchesAdjacentHistory =
          (undoTop !== undefined && !isWaypointDistinct(nextWp, undoTop)) ||
          (redoTop !== undefined && !isWaypointDistinct(nextWp, redoTop));
        if (!matchesAdjacentHistory && isWaypointDistinct(curWp, nextWp)) {
          pushViewToHistory(curType, curView);
        }
      }
      onBeforeRestore?.();
      restoreDecodedView(decoded.fractalType, decoded.view);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [
    fractalTypeRef,
    fractalViewsRef,
    navModeRef,
    onBeforeRestore,
    pushViewToHistory,
    redoHistoryRef,
    restoreDecodedView,
    viewHistoryRef,
  ]);
}
