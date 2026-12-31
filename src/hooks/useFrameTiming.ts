/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FrameTimeSliceMeta, usePerformanceAdaptation } from './usePerformanceAdaptation';

export const REFINING_SHOW_DELAY_MS = 250;

type OverrideKnobsFn = ReturnType<typeof usePerformanceAdaptation>['overrideKnobs'];
type PerformanceKnobs = Parameters<OverrideKnobsFn>[0];

interface UseFrameTimingOptions {
  isDragging: boolean;
}

interface FrameTimingRuntimeDeps {
  fractalType: number;
  onFrameTime: (delta: number, now: number, meta?: FrameTimeSliceMeta) => boolean | 'waiting';
  overrideKnobs: OverrideKnobsFn;
  resetKnobs?: () => void;
  resetSettledTiles: () => void;
  lastActualMoveTimeRef: React.MutableRefObject<number>;
}

/**
 * Coordinates interactive/transitioning state, FPS telemetry, settled-quality locking,
 * and tile accumulation invalidation without circular dependency on `usePerformanceAdaptation`.
 */
export function useFrameTiming({ isDragging }: UseFrameTimingOptions) {
  const [isInteracting, setIsInteracting] = useState<boolean>(false);
  const isInteractingRef = useRef<boolean>(false);
  isInteractingRef.current = isInteracting;

  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  isTransitioningRef.current = isTransitioning;

  const [interactionType, setInteractionType] = useState<number>(0);
  const [isSettledQualityLocked, setIsSettledQualityLocked] = useState<boolean>(false);
  const isSettledQualityLockedRef = useRef<boolean>(isSettledQualityLocked);
  isSettledQualityLockedRef.current = isSettledQualityLocked;

  const [isRefiningVisible, setIsRefiningVisible] = useState<boolean>(false);
  const isRefiningVisibleRef = useRef<boolean>(false);
  const settledRenderActiveRef = useRef<boolean>(false);
  const refiningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settleTimeRef = useRef<number>(0);
  const renderCountRef = useRef<number>(0);
  const fpsRef = useRef<number>(0);
  const tileCountRef = useRef<number>(1);
  const lastFpsTimeRef = useRef<number>(0);
  const framesSinceLastFpsRef = useRef<number>(0);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const runtimeDepsRef = useRef<FrameTimingRuntimeDeps | null>(null);
  const prevFractalTypeRef = useRef<number | null>(null);

  const activeInteracting = isInteracting || isDragging || isTransitioning;
  const activeInteractingRef = useRef<boolean>(activeInteracting);
  activeInteractingRef.current = activeInteracting;
  const isDraggingRef = useRef<boolean>(isDragging);
  isDraggingRef.current = isDragging;

  const clearRefiningIndicator = useCallback(() => {
    if (refiningTimerRef.current !== null) {
      clearTimeout(refiningTimerRef.current);
      refiningTimerRef.current = null;
    }
    if (isRefiningVisibleRef.current) {
      isRefiningVisibleRef.current = false;
      setIsRefiningVisible(false);
    }
  }, []);

  const handleSettledRenderActiveChange = useCallback(
    (active: boolean) => {
      settledRenderActiveRef.current = active;
      if (!active || activeInteractingRef.current || isSettledQualityLockedRef.current) {
        clearRefiningIndicator();
        return;
      }
      if (isRefiningVisibleRef.current || refiningTimerRef.current !== null) {
        return;
      }
      refiningTimerRef.current = setTimeout(() => {
        refiningTimerRef.current = null;
        if (
          !isMountedRef.current ||
          !settledRenderActiveRef.current ||
          activeInteractingRef.current ||
          isSettledQualityLockedRef.current
        ) {
          return;
        }
        isRefiningVisibleRef.current = true;
        setIsRefiningVisible(true);
      }, REFINING_SHOW_DELAY_MS);
    },
    [clearRefiningIndicator],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (transitionTimerRef.current !== null) {
        clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      if (refiningTimerRef.current !== null) {
        clearTimeout(refiningTimerRef.current);
        refiningTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (activeInteracting) {
      setIsSettledQualityLocked(false);
      settleTimeRef.current = 0;
      tileCountRef.current = 1;
      clearRefiningIndicator();
    }
  }, [activeInteracting, clearRefiningIndicator]);

  useEffect(() => {
    if (isSettledQualityLocked) {
      clearRefiningIndicator();
    }
  }, [isSettledQualityLocked, clearRefiningIndicator]);

  const syncRuntimeDeps = useCallback(
    (deps: FrameTimingRuntimeDeps) => {
      runtimeDepsRef.current = deps;
      if (prevFractalTypeRef.current !== null && prevFractalTypeRef.current !== deps.fractalType) {
        isSettledQualityLockedRef.current = false;
        setIsSettledQualityLocked(false);
        tileCountRef.current = 1;
        fpsRef.current = 0;
        lastFpsTimeRef.current = 0;
        framesSinceLastFpsRef.current = 0;
        clearRefiningIndicator();
      }
      prevFractalTypeRef.current = deps.fractalType;
    },
    [clearRefiningIndicator],
  );

  const resetTilesAndRef = useCallback(() => {
    tileCountRef.current = 1;
    runtimeDepsRef.current?.resetSettledTiles();
  }, []);

  const startCameraTransition = useCallback(() => {
    const epoch = ++transitionEpochRef.current;
    settleTimeRef.current = 0;
    isTransitioningRef.current = true;
    setIsTransitioning(true);
    isSettledQualityLockedRef.current = false;
    setIsSettledQualityLocked(false);
    clearRefiningIndicator();
    if (transitionTimerRef.current !== null) {
      clearTimeout(transitionTimerRef.current);
    }
    transitionTimerRef.current = setTimeout(() => {
      transitionTimerRef.current = null;
      if (isMountedRef.current && transitionEpochRef.current === epoch && isTransitioningRef.current) {
        isTransitioningRef.current = false;
        setIsTransitioning(false);
      }
    }, 2500);
  }, [clearRefiningIndicator]);

  const handleAccumulationInvalidated = useCallback(() => {
    settleTimeRef.current = 0;
    isSettledQualityLockedRef.current = false;
    setIsSettledQualityLocked(false);
    resetTilesAndRef();
    clearRefiningIndicator();
  }, [clearRefiningIndicator, resetTilesAndRef]);

  const handleUpdateDebugKnobs = useCallback(
    (knobs: PerformanceKnobs) => {
      const changed = runtimeDepsRef.current?.overrideKnobs(knobs);
      if (
        changed !== false &&
        (knobs.settledIterations !== undefined ||
          knobs.settledEpsilon !== undefined ||
          knobs.settledSteps !== undefined)
      ) {
        settleTimeRef.current = 0;
        isSettledQualityLockedRef.current = false;
        setIsSettledQualityLocked(false);
        clearRefiningIndicator();
      }
    },
    [clearRefiningIndicator],
  );

  const handleResetDebugKnobs = useCallback(() => {
    if (runtimeDepsRef.current?.resetKnobs) {
      runtimeDepsRef.current.resetKnobs();
      tileCountRef.current = 1;
    } else {
      resetTilesAndRef();
    }
    settleTimeRef.current = 0;
    isSettledQualityLockedRef.current = false;
    setIsSettledQualityLocked(false);
    clearRefiningIndicator();
  }, [clearRefiningIndicator, resetTilesAndRef]);

  const handleFrameTime = useCallback(
    (delta: number, isMoving: boolean, meta?: FrameTimeSliceMeta) => {
      const deps = runtimeDepsRef.current;
      if (!deps) return;
      const now = performance.now();

      const curInteracting = isInteractingRef.current;
      const curDragging = isDraggingRef.current;
      let currentlyTransitioning = isTransitioningRef.current;
      if (currentlyTransitioning && !isMoving) {
        currentlyTransitioning = false;
        isTransitioningRef.current = false;
        transitionEpochRef.current += 1;
        if (transitionTimerRef.current !== null) {
          clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        setIsTransitioning(false);
        if (meta?.mode !== 'settled-slice' && !curInteracting && !curDragging) {
          return;
        }
      }
      const effectiveInteracting = curInteracting || curDragging || currentlyTransitioning;

      if (!effectiveInteracting && isSettledQualityLockedRef.current && !isMoving) {
        return;
      }

      renderCountRef.current = (renderCountRef.current + 1) % 100;
      const elapsedSinceFps = now - lastFpsTimeRef.current;
      if (lastFpsTimeRef.current === 0 || elapsedSinceFps > 1500) {
        lastFpsTimeRef.current = now;
        framesSinceLastFpsRef.current = 0;
        if (Number.isFinite(delta) && delta > 0 && delta < 1.0) {
          fpsRef.current = Math.max(1, Math.round(1 / delta));
        }
      } else {
        framesSinceLastFpsRef.current++;
        if (elapsedSinceFps >= 1000) {
          fpsRef.current = Math.round((framesSinceLastFpsRef.current * 1000) / elapsedSinceFps);
          framesSinceLastFpsRef.current = 0;
          lastFpsTimeRef.current = now;
        }
      }

      const isActuallyMoving = now - deps.lastActualMoveTimeRef.current < 100 || isMoving;
      const enrichedMeta = meta
        ? meta.isMoving === isMoving
          ? meta
          : ({ ...meta, isMoving } as FrameTimeSliceMeta)
        : undefined;

      if (meta?.mode === 'settled-slice') {
        if (meta.tileCount !== undefined) {
          tileCountRef.current = meta.tileCount;
        }
        deps.onFrameTime(delta, now, enrichedMeta);
        if (meta.completedAccumulation) {
          clearRefiningIndicator();
          if (!effectiveInteracting && !isMoving && settleTimeRef.current >= 1.0) {
            isSettledQualityLockedRef.current = true;
            setIsSettledQualityLocked(true);
          }
        }
        return;
      }

      if (effectiveInteracting || isMoving) {
        settleTimeRef.current = 0;
        clearRefiningIndicator();
      } else if (meta === undefined) {
        settleTimeRef.current = Math.min(1.0, settleTimeRef.current + delta * 2.5);
      }

      const updated = deps.onFrameTime(delta, now, enrichedMeta);

      if (meta === undefined) {
        if (
          !effectiveInteracting &&
          (updated === false || delta >= 0.2) &&
          settleTimeRef.current >= 1.0 &&
          !isActuallyMoving
        ) {
          setIsSettledQualityLocked(true);
          clearRefiningIndicator();
        }
      }
    },
    [clearRefiningIndicator],
  );

  return useMemo(
    () => ({
      isInteracting,
      isInteractingRef,
      setIsInteracting,
      isTransitioning,
      isTransitioningRef,
      interactionType,
      setInteractionType,
      isSettledQualityLocked,
      isSettledQualityLockedRef,
      setIsSettledQualityLocked,
      activeInteracting,
      isRefiningVisible,
      handleSettledRenderActiveChange,
      settleTimeRef,
      renderCountRef,
      fpsRef,
      tileCountRef,
      syncRuntimeDeps,
      resetTilesAndRef,
      startCameraTransition,
      handleAccumulationInvalidated,
      handleUpdateDebugKnobs,
      handleResetDebugKnobs,
      handleFrameTime,
    }),
    [
      isInteracting,
      isTransitioning,
      interactionType,
      isSettledQualityLocked,
      activeInteracting,
      isRefiningVisible,
      handleSettledRenderActiveChange,
      syncRuntimeDeps,
      resetTilesAndRef,
      startCameraTransition,
      handleAccumulationInvalidated,
      handleUpdateDebugKnobs,
      handleResetDebugKnobs,
      handleFrameTime,
    ],
  );
}
