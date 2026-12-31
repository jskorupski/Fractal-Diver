/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { computePrecisionMode, type Vec3Tuple } from '../utils/cpuFractalDE';
import { getDeepZoomDprBudget, getDprBounds, isSplitDf64Kernel } from '../utils/dpr';
import type { Df64KernelMode, GpuTierConfig } from '../utils/gpuTier';

interface UseViewportDprOptions {
  fractalType: number;
  currentView: { position: Vec3Tuple; zoom: number } | undefined;
  activeDf64: boolean;
  df64Kernel?: Df64KernelMode | null;
  tierInfo: GpuTierConfig | null;
  settleTimeRef: React.MutableRefObject<number>;
  setIsSettledQualityLocked: (locked: boolean) => void;
}

/**
 * Tracks viewport size, native devicePixelRatio, tab visibility, coarse pointer status,
 * precision-regime hysteresis (`f32` <-> `df64`), and DPR budgets imported strictly from `src/utils/dpr.ts`.
 */
export function useViewportDpr({
  fractalType,
  currentView,
  activeDf64,
  df64Kernel,
  tierInfo,
  settleTimeRef,
  setIsSettledQualityLocked,
}: UseViewportDprOptions) {
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches),
  );
  const [devicePixelRatio, setDevicePixelRatio] = useState<number>(() =>
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  );
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 1 : 1,
    height: typeof window !== 'undefined' ? window.innerHeight || 1 : 1,
  }));
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const dprRef = useRef<number>(1);
  const precisionHysteresisRef = useRef<Record<number, 0 | 1>>({});

  useEffect(() => {
    const mql = typeof window !== 'undefined' ? window.matchMedia?.('(pointer: coarse)') : undefined;
    if (!mql?.addEventListener) return;
    const onChange = (e: MediaQueryListEvent) => setIsTouchDevice(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;
    let lastDpr = window.devicePixelRatio || 1;
    const handleResize = () => {
      const newWidth = window.innerWidth;
      const newHeight = window.innerHeight;
      const newDpr = window.devicePixelRatio || 1;
      const sizeChanged =
        Math.abs(newWidth - lastWidth) > 5 || Math.abs(newHeight - lastHeight) > 5;
      const dprChanged = Math.abs(newDpr - lastDpr) > 1e-3;
      if (sizeChanged || dprChanged) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
        if (sizeChanged) {
          setViewportSize({ width: newWidth || 1, height: newHeight || 1 });
        }
        if (dprChanged) {
          setDevicePixelRatio(newDpr);
          attachDprListener();
        }
        lastWidth = newWidth;
        lastHeight = newHeight;
        lastDpr = newDpr;
      }
    };
    window.addEventListener('resize', handleResize);

    let cleanupMql: (() => void) | null = null;
    function attachDprListener() {
      cleanupMql?.();
      cleanupMql = null;
      if (typeof window.matchMedia !== 'function') return;
      const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onDprChange = () => {
        handleResize();
        attachDprListener();
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onDprChange);
        cleanupMql = () => mql.removeEventListener('change', onDprChange);
      } else if (typeof (mql as { addListener?: (fn: () => void) => void }).addListener === 'function') {
        (mql as { addListener: (fn: () => void) => void }).addListener(onDprChange);
        cleanupMql = () =>
          (mql as { removeListener?: (fn: () => void) => void }).removeListener?.(onDprChange);
      }
    }
    attachDprListener();

    return () => {
      window.removeEventListener('resize', handleResize);
      cleanupMql?.();
    };
  }, [setIsSettledQualityLocked, settleTimeRef]);

  useEffect(() => {
    const handleVisibilityChange = () => setIsVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  const handleDprChange = useCallback((dpr: number) => {
    dprRef.current = dpr;
  }, []);

  const prevPrecisionMode = precisionHysteresisRef.current[fractalType] ?? 0;
  const precisionDemand = currentView
    ? currentView.zoom *
      Math.max(
        1.0,
        Math.abs(currentView.position[0]),
        Math.abs(currentView.position[1]),
        Math.abs(currentView.position[2]),
      )
    : 1;
  const resolvedPrecisionMode = currentView
    ? computePrecisionMode(currentView.position, currentView.zoom, prevPrecisionMode)
    : 0;
  useEffect(() => {
    precisionHysteresisRef.current[fractalType] = resolvedPrecisionMode;
  }, [fractalType, resolvedPrecisionMode]);

  const targetIsDeepZoom = resolvedPrecisionMode === 1;
  const isDeepZoom = targetIsDeepZoom || activeDf64;
  const isSplitKernel = isSplitDf64Kernel(df64Kernel);
  const activeDprBudget = useMemo(
    () =>
      tierInfo && isDeepZoom
        ? getDeepZoomDprBudget(tierInfo.id, tierInfo.dprBudget, isSplitKernel)
        : tierInfo?.dprBudget,
    [tierInfo, isDeepZoom, isSplitKernel],
  );

  const interactiveDprBounds = useMemo(
    () =>
      getDprBounds(
        viewportSize.width,
        viewportSize.height,
        devicePixelRatio,
        false,
        activeDprBudget,
      ),
    [viewportSize.width, viewportSize.height, devicePixelRatio, activeDprBudget],
  );
  const settledDprBounds = useMemo(
    () =>
      getDprBounds(
        viewportSize.width,
        viewportSize.height,
        devicePixelRatio,
        true,
        activeDprBudget,
      ),
    [viewportSize.width, viewportSize.height, devicePixelRatio, activeDprBudget],
  );

  const minInteractiveScale = interactiveDprBounds.minDpr / interactiveDprBounds.maxDpr;
  const minSettledScale = settledDprBounds.minDpr / settledDprBounds.maxDpr;

  return useMemo(
    () => ({
      isVisible,
      isTouchDevice,
      devicePixelRatio,
      viewportSize,
      viewportSizeRef,
      dprRef,
      handleDprChange,
      isDeepZoom,
      precisionDemand,
      interactiveDprBounds,
      minInteractiveScale,
      minSettledScale,
    }),
    [
      isVisible,
      isTouchDevice,
      devicePixelRatio,
      viewportSize,
      handleDprChange,
      isDeepZoom,
      precisionDemand,
      interactiveDprBounds,
      minInteractiveScale,
      minSettledScale,
    ],
  );
}
