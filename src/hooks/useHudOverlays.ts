/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

/** True when the viewport is narrow/short enough that DebugPanel overlaps dock panels. */
export function isCompactViewport(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.innerWidth < 1024 || window.innerHeight <= 500)
  );
}

interface UseHudOverlaysOptions {
  isInteracting: boolean;
}

/**
 * Manages open/closed state for HUD popovers/dialogs (World Gallery, Slicer, Sculpt,
 * Overflow menu, Telemetry, Help), whisper hint persistence, navigation notices,
 * and outside-click dismissal.
 */
export function useHudOverlays({ isInteracting }: UseHudOverlaysOptions) {
  const [paramsEnabled, setParamsEnabled] = useState<boolean>(false);
  const [slicerExpanded, setSlicerExpanded] = useState<boolean>(false);
  const [worldPickerOpen, setWorldPickerOpen] = useState<boolean>(false);
  const [overflowOpen, setOverflowOpen] = useState<boolean>(false);
  const [uiHidden, setUiHidden] = useState<boolean>(false);
  const [debugExpanded, setDebugExpanded] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [whisperDismissed, setWhisperDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return window.localStorage?.getItem('fd-whisper-dismissed') === '1';
    } catch {
      return true;
    }
  });

  const worldListboxId = useId();
  const worldTriggerRef = useRef<HTMLButtonElement | null>(null);
  const worldInitialFocusRef = useRef<number | null>(null);
  const worldOpenedViaSpaceRef = useRef<boolean>(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const topRightRef = useRef<HTMLDivElement | null>(null);
  const dockOverlayRef = useRef<HTMLDivElement | null>(null);
  const navNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const panelsRef = useRef({ paramsEnabled, slicerExpanded, debugExpanded });
  panelsRef.current = { paramsEnabled, slicerExpanded, debugExpanded };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (navNoticeTimerRef.current !== null) {
        clearTimeout(navNoticeTimerRef.current);
        navNoticeTimerRef.current = null;
      }
    };
  }, []);

  const showNavNotice = useCallback((msg: string) => {
    if (navNoticeTimerRef.current !== null) {
      clearTimeout(navNoticeTimerRef.current);
    }
    setNavNotice(msg);
    navNoticeTimerRef.current = setTimeout(() => {
      navNoticeTimerRef.current = null;
      if (isMountedRef.current) setNavNotice(null);
    }, 2200);
  }, []);

  const dismissWhisper = useCallback(() => {
    setWhisperDismissed((prev) => {
      if (prev) return prev;
      try {
        window.localStorage?.setItem('fd-whisper-dismissed', '1');
      } catch {
        // Ignore storage restrictions
      }
      return true;
    });
  }, []);

  useEffect(() => {
    if (isInteracting && !whisperDismissed) dismissWhisper();
  }, [isInteracting, whisperDismissed, dismissWhisper]);

  const closeOverlays = useCallback((keep?: 'world' | 'params' | 'slicer' | 'overflow' | 'debug') => {
    if (keep !== 'world') setWorldPickerOpen(false);
    if (keep !== 'params') setParamsEnabled(false);
    if (keep !== 'slicer') setSlicerExpanded(false);
    if (keep !== 'overflow') setOverflowOpen(false);
    if (keep && keep !== 'debug' && keep !== 'overflow' && isCompactViewport()) {
      setDebugExpanded(false);
    }
  }, []);

  const handleToggleSculptPopover = useCallback(() => {
    closeOverlays('params');
    setParamsEnabled((prev) => !prev);
  }, [closeOverlays]);

  const handleToggleWorldPicker = useCallback(() => {
    closeOverlays('world');
    setWorldPickerOpen((prev) => !prev);
  }, [closeOverlays]);

  const handleOpenWorldPickerWithFocus = useCallback(
    (idx?: number, viaSpace?: boolean, fallbackType = 0) => {
      closeOverlays('world');
      worldInitialFocusRef.current = idx ?? fallbackType;
      worldOpenedViaSpaceRef.current = Boolean(viaSpace);
      setWorldPickerOpen(true);
    },
    [closeOverlays],
  );

  const handleCloseHelp = useCallback(() => setHelpOpen(false), []);
  const handleCloseDebug = useCallback(() => setDebugExpanded(false), []);

  useEffect(() => {
    if (!worldPickerOpen && !paramsEnabled && !slicerExpanded && !overflowOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (overflowOpen && topRightRef.current && !topRightRef.current.contains(target)) {
        setOverflowOpen(false);
      }
      if (
        (worldPickerOpen || paramsEnabled || slicerExpanded) &&
        dockOverlayRef.current &&
        !dockOverlayRef.current.contains(target)
      ) {
        setWorldPickerOpen(false);
        setParamsEnabled(false);
        setSlicerExpanded(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [worldPickerOpen, paramsEnabled, slicerExpanded, overflowOpen]);

  return useMemo(
    () => ({
      paramsEnabled,
      setParamsEnabled,
      slicerExpanded,
      setSlicerExpanded,
      worldPickerOpen,
      setWorldPickerOpen,
      overflowOpen,
      setOverflowOpen,
      uiHidden,
      setUiHidden,
      debugExpanded,
      setDebugExpanded,
      helpOpen,
      setHelpOpen,
      navNotice,
      whisperDismissed,
      worldListboxId,
      worldTriggerRef,
      worldInitialFocusRef,
      worldOpenedViaSpaceRef,
      moreButtonRef,
      topRightRef,
      dockOverlayRef,
      panelsRef,
      showNavNotice,
      dismissWhisper,
      closeOverlays,
      handleToggleSculptPopover,
      handleToggleWorldPicker,
      handleOpenWorldPickerWithFocus,
      handleCloseHelp,
      handleCloseDebug,
    }),
    [
      paramsEnabled,
      slicerExpanded,
      worldPickerOpen,
      overflowOpen,
      uiHidden,
      debugExpanded,
      helpOpen,
      navNotice,
      whisperDismissed,
      worldListboxId,
      showNavNotice,
      dismissWhisper,
      closeOverlays,
      handleToggleSculptPopover,
      handleToggleWorldPicker,
      handleOpenWorldPickerWithFocus,
      handleCloseHelp,
      handleCloseDebug,
    ],
  );
}
