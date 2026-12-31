/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect } from 'react';
import { type RenderConfigInput, clampRenderConfig } from '../renderConfig/types';
import { applyCameraUpdate, withSlicerInvert } from '../utils/cpuFractalDE';
import {
  type FractalDiverDebugBridge,
  type FractalViewState,
  buildDebugViewSnapshot,
  buildDefaultViewState,
  isValidFractalType,
  mergeRenderConfig,
  sanitizeDebugViewUpdates,
} from '../utils/debugBridge';
import type { useFractalViews } from './useFractalViews';
import type { useFrameTiming } from './useFrameTiming';
import { isCompactViewport, type useHudOverlays } from './useHudOverlays';
import type { useViewportDpr } from './useViewportDpr';

interface UseDebugBridgeOptions {
  views: Pick<
    ReturnType<typeof useFractalViews>,
    | 'fractalTypeRef'
    | 'fractalViewsRef'
    | 'viewHistoryRef'
    | 'redoHistoryRef'
    | 'setViewHistory'
    | 'setRedoHistory'
    | 'setFractalType'
    | 'setFractalViews'
    | 'setIsInsideFractal'
    | 'isInsideFractalRef'
    | 'setCameraJumpId'
    | 'patchFractalView'
    | 'syncInsideForView'
  >;
  timing: Pick<
    ReturnType<typeof useFrameTiming>,
    | 'isSettledQualityLockedRef'
    | 'settleTimeRef'
    | 'renderCountRef'
    | 'fpsRef'
    | 'setIsSettledQualityLocked'
    | 'startCameraTransition'
    | 'resetTilesAndRef'
  >;
  viewport: Pick<ReturnType<typeof useViewportDpr>, 'dprRef' | 'viewportSizeRef'>;
  overlays: Pick<
    ReturnType<typeof useHudOverlays>,
    | 'panelsRef'
    | 'setParamsEnabled'
    | 'setSlicerExpanded'
    | 'setWorldPickerOpen'
    | 'setOverflowOpen'
    | 'setDebugExpanded'
  >;
  onBeforeCameraJumpRef?: React.MutableRefObject<(() => void) | null>;
}

/**
 * Exposes the deterministic `window.__FRACTAL_DIVER_DEBUG__` automation bridge for
 * visual probes, perf probes, and integration tests.
 */
export function useDebugBridge({
  views,
  timing,
  viewport,
  overlays,
  onBeforeCameraJumpRef,
}: UseDebugBridgeOptions): void {
  const {
    fractalTypeRef,
    fractalViewsRef,
    viewHistoryRef,
    redoHistoryRef,
    setViewHistory,
    setRedoHistory,
    setFractalType,
    setFractalViews,
    setIsInsideFractal,
    isInsideFractalRef,
    setCameraJumpId,
    patchFractalView,
    syncInsideForView,
  } = views;
  const {
    isSettledQualityLockedRef,
    settleTimeRef,
    renderCountRef,
    fpsRef,
    setIsSettledQualityLocked,
    startCameraTransition,
    resetTilesAndRef,
  } = timing;
  const { dprRef, viewportSizeRef } = viewport;
  const {
    panelsRef,
    setParamsEnabled,
    setSlicerExpanded,
    setWorldPickerOpen,
    setOverflowOpen,
    setDebugExpanded,
  } = overlays;

  useEffect(() => {
    const applyFractalType = (nextType: number, syncPanelAndInside = true) => {
      if (!isValidFractalType(nextType)) return;
      fractalTypeRef.current = nextType;
      startCameraTransition();
      setFractalType(nextType);
      if (syncPanelAndInside) {
        const targetView = fractalViewsRef.current[nextType];
        setSlicerExpanded(false);
        setWorldPickerOpen(false);
        if (targetView) {
          syncInsideForView(
            nextType,
            targetView,
            targetView.parameters,
            withSlicerInvert(targetView.slicer, targetView.renderConfig),
          );
        } else {
          isInsideFractalRef.current = false;
          setIsInsideFractal(false);
        }
      }
    };

    const bridge: FractalDiverDebugBridge = {
      getState: () => {
        const activeType = fractalTypeRef.current;
        const activeView = fractalViewsRef.current[activeType];
        return {
          fractalType: activeType,
          isSettledQualityLocked: isSettledQualityLockedRef.current,
          settleTime: settleTimeRef.current,
          renderCount: renderCountRef.current,
          fps: fpsRef.current,
          dpr: dprRef.current,
          viewportSize: { ...viewportSizeRef.current },
          panels: { ...panelsRef.current },
          renderConfig: activeView ? clampRenderConfig(activeView.renderConfig) : null,
          view: activeView ? buildDebugViewSnapshot(activeView) : null,
        };
      },
      setFractalType: (nextType: number) => applyFractalType(nextType, true),
      setView: (updates) => {
        if (!updates || typeof updates !== 'object') return;
        const targetType =
          updates.fractalType !== undefined ? updates.fractalType : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const curSnap = fractalViewsRef.current[targetType];
        if (!curSnap) return;

        const sanitized = sanitizeDebugViewUpdates(targetType, curSnap, updates);
        const { cameraPatch, hasCamUpdate } = sanitized;

        if (updates.fractalType !== undefined) {
          onBeforeCameraJumpRef?.current?.();
          applyFractalType(targetType, false);
          setSlicerExpanded(false);
          setWorldPickerOpen(false);
        } else if (hasCamUpdate) {
          onBeforeCameraJumpRef?.current?.();
          startCameraTransition();
        } else {
          settleTimeRef.current = 0;
          setIsSettledQualityLocked(false);
        }
        if (hasCamUpdate) {
          setCameraJumpId((n) => n + 1);
        }

        if (hasCamUpdate || sanitized.slicer || sanitized.parameters || sanitized.renderConfig) {
          const syncedCam = hasCamUpdate ? applyCameraUpdate(curSnap, cameraPatch) : null;
          const nextView: FractalViewState = {
            ...curSnap,
            ...(syncedCam ?? {}),
            parameters: sanitized.parameters ?? curSnap.parameters,
            slicer: sanitized.slicer ?? curSnap.slicer,
            renderConfig: sanitized.renderConfig ?? curSnap.renderConfig,
          };
          let resolvedView = nextView;
          patchFractalView(targetType, (cur) => {
            if (cur === curSnap) {
              resolvedView = nextView;
              return nextView;
            }
            const s = sanitizeDebugViewUpdates(targetType, cur, updates);
            resolvedView = {
              ...cur,
              ...(s.hasCamUpdate ? applyCameraUpdate(cur, s.cameraPatch) : {}),
              parameters: s.parameters ?? cur.parameters,
              slicer: s.slicer ?? cur.slicer,
              renderConfig: s.renderConfig ?? cur.renderConfig,
            };
            return resolvedView;
          });
          syncInsideForView(
            targetType,
            resolvedView,
            resolvedView.parameters,
            withSlicerInvert(resolvedView.slicer, resolvedView.renderConfig),
          );
        } else if (updates.fractalType !== undefined) {
          syncInsideForView(
            targetType,
            curSnap,
            curSnap.parameters,
            withSlicerInvert(curSnap.slicer, curSnap.renderConfig),
          );
        }
      },
      setPanels: (panels) => {
        const compact = isCompactViewport();
        if (panels.paramsEnabled !== undefined) {
          setParamsEnabled(panels.paramsEnabled);
          if (panels.paramsEnabled) {
            setSlicerExpanded(false);
            setWorldPickerOpen(false);
            setOverflowOpen(false);
            if (compact) setDebugExpanded(false);
          }
        }
        if (panels.slicerExpanded !== undefined) {
          setSlicerExpanded(panels.slicerExpanded);
          if (panels.slicerExpanded) {
            setParamsEnabled(false);
            setWorldPickerOpen(false);
            setOverflowOpen(false);
            if (compact) setDebugExpanded(false);
          }
        }
        if (panels.debugExpanded !== undefined) {
          setDebugExpanded(panels.debugExpanded);
          if (panels.debugExpanded && compact) {
            setParamsEnabled(false);
            setSlicerExpanded(false);
            setWorldPickerOpen(false);
            setOverflowOpen(false);
          }
        }
      },
      resetView: (type) => {
        const targetType = type !== undefined ? type : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const configKey = targetType.toString();
        const defaultView = buildDefaultViewState(configKey);
        viewHistoryRef.current = [];
        setViewHistory([]);
        redoHistoryRef.current = [];
        setRedoHistory([]);
        isInsideFractalRef.current = false;
        setIsInsideFractal(false);
        resetTilesAndRef();
        setCameraJumpId((n) => n + 1);
        applyFractalType(targetType, false);
        setSlicerExpanded(false);
        setWorldPickerOpen(false);
        fractalViewsRef.current = {
          ...fractalViewsRef.current,
          [targetType]: defaultView,
        };
        setFractalViews((prev) => {
          const next = { ...prev, [targetType]: defaultView };
          fractalViewsRef.current = next;
          return next;
        });
      },
      getRenderConfig: () => {
        const activeView = fractalViewsRef.current[fractalTypeRef.current];
        return activeView ? clampRenderConfig(activeView.renderConfig) : null;
      },
      setRenderConfig: (updates: RenderConfigInput) => {
        if (!updates || typeof updates !== 'object') return;
        const targetType = fractalTypeRef.current;
        const curSnap = fractalViewsRef.current[targetType];
        if (!curSnap) return;
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
        let resolvedView = curSnap;
        patchFractalView(targetType, (cur) => {
          resolvedView = {
            ...cur,
            renderConfig: mergeRenderConfig(cur.renderConfig, updates),
          };
          return resolvedView;
        });
        if (
          resolvedView.slicer.enabled &&
          resolvedView.renderConfig.flags.slicerInvert !== curSnap.renderConfig.flags.slicerInvert
        ) {
          syncInsideForView(
            targetType,
            resolvedView,
            resolvedView.parameters,
            withSlicerInvert(resolvedView.slicer, resolvedView.renderConfig),
          );
        }
      },
    };

    window.__FRACTAL_DIVER_DEBUG__ = bridge;
    return () => {
      if (window.__FRACTAL_DIVER_DEBUG__ === bridge) {
        delete window.__FRACTAL_DIVER_DEBUG__;
      }
    };
  }, [
    dprRef,
    fpsRef,
    fractalTypeRef,
    fractalViewsRef,
    isInsideFractalRef,
    isSettledQualityLockedRef,
    onBeforeCameraJumpRef,
    panelsRef,
    patchFractalView,
    redoHistoryRef,
    renderCountRef,
    resetTilesAndRef,
    setCameraJumpId,
    setDebugExpanded,
    setFractalType,
    setFractalViews,
    setIsInsideFractal,
    setIsSettledQualityLocked,
    setOverflowOpen,
    setParamsEnabled,
    setRedoHistory,
    setSlicerExpanded,
    setViewHistory,
    setWorldPickerOpen,
    settleTimeRef,
    startCameraTransition,
    syncInsideForView,
    viewHistoryRef,
    viewportSizeRef,
  ]);
}
