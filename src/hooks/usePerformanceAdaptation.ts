/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import {
  MAX_F32_FALLBACK_ZOOM,
  PerformanceController,
  resolveScaleFloors,
  type AdaptationState,
  type FrameTimeSliceMeta,
  type PerformanceAdaptationOptions,
  type PerformanceSnapshot,
} from '../engine/performanceController';

export { MAX_F32_FALLBACK_ZOOM };
export type { AdaptationState, FrameTimeSliceMeta, PerformanceAdaptationOptions };

/**
 * React adapter over the pure framework-free `PerformanceController`.
 * Preserves synchronous per-render snapshot updates and delegates EMA tracking,
 * 4-tier interactive shedding/recovery, sticky `forceInteractiveF32`, and
 * settled-slice tile splitting/lag protection to `PerformanceController`.
 */
export function usePerformanceAdaptation(
  fractalType: number,
  isInteracting: boolean,
  options?: PerformanceAdaptationOptions,
) {
  const controllerRef = useRef<PerformanceController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new PerformanceController(fractalType, isInteracting, options);
  }
  const controller = controllerRef.current;
  controller.ensureFractal(fractalType);

  const [, setVersion] = useState(0);
  const bumpVersion = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  const { minInteractiveScale } = resolveScaleFloors(options);
  const maxInteractiveDpr = options?.maxInteractiveDpr;
  const tierId = options?.tierId;
  const maxTileCount = options?.maxTileCount;
  const isDeepZoom = Boolean(options?.isDeepZoom);
  const df64Kernel = options?.df64Kernel;
  const allowInteractiveF32Fallback = options?.allowInteractiveF32Fallback;
  const effectiveDemand = options?.precisionDemand ?? options?.zoom;
  const zoomVal = options?.zoom;
  const zoomTooDeep = effectiveDemand !== undefined && effectiveDemand >= MAX_F32_FALLBACK_ZOOM;
  const cameraJumpId = options?.cameraJumpId;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const changed = controller.syncContext(fractalType, isInteracting, optionsRef.current);
    if (changed) {
      bumpVersion();
    }
  }, [
    controller,
    fractalType,
    isInteracting,
    minInteractiveScale,
    maxInteractiveDpr,
    tierId,
    maxTileCount,
    isDeepZoom,
    df64Kernel,
    allowInteractiveF32Fallback,
    zoomTooDeep,
    effectiveDemand,
    zoomVal,
    cameraJumpId,
    bumpVersion,
  ]);

  const onFrameTime = useCallback(
    (delta: number, now: number, sliceMeta?: FrameTimeSliceMeta) => {
      const result = controller.onFrameTime(delta, now, sliceMeta);
      if (controller.consumeDirty()) {
        bumpVersion();
      }
      return result;
    },
    [controller, bumpVersion],
  );

  const overrideKnobs = useCallback(
    (knobs: Partial<AdaptationState>): boolean => {
      if (controller.overrideKnobs(knobs)) {
        controller.consumeDirty();
        bumpVersion();
        return true;
      }
      return false;
    },
    [controller, bumpVersion],
  );

  const resetKnobs = useCallback(() => {
    if (controller.resetKnobs()) {
      controller.consumeDirty();
      bumpVersion();
    }
  }, [controller, bumpVersion]);

  const resetSettledTiles = useCallback(() => {
    if (controller.resetSettledTiles()) {
      controller.consumeDirty();
      bumpVersion();
    }
  }, [controller, bumpVersion]);

  const snapshotRef = useRef<PerformanceSnapshot | null>(null);
  const nextSnapshot = controller.getSnapshot(fractalType, options);
  const prevSnap = snapshotRef.current;
  if (
    !prevSnap ||
    prevSnap.interactiveResolutionScale !== nextSnapshot.interactiveResolutionScale ||
    prevSnap.settledResolutionScale !== nextSnapshot.settledResolutionScale ||
    prevSnap.interactiveSteps !== nextSnapshot.interactiveSteps ||
    prevSnap.settledSteps !== nextSnapshot.settledSteps ||
    prevSnap.interactiveEpsilon !== nextSnapshot.interactiveEpsilon ||
    prevSnap.settledEpsilon !== nextSnapshot.settledEpsilon ||
    prevSnap.interactiveIterations !== nextSnapshot.interactiveIterations ||
    prevSnap.settledIterations !== nextSnapshot.settledIterations ||
    prevSnap.settledTileCount !== nextSnapshot.settledTileCount ||
    prevSnap.targetSettledSamples !== nextSnapshot.targetSettledSamples ||
    prevSnap.forceInteractiveF32 !== nextSnapshot.forceInteractiveF32 ||
    prevSnap.smoothedDelta !== nextSnapshot.smoothedDelta
  ) {
    snapshotRef.current = nextSnapshot;
  }
  const snapshot = snapshotRef.current!;

  return {
    ...snapshot,
    onFrameTime,
    overrideKnobs,
    resetKnobs,
    resetSettledTiles,
  };
}
