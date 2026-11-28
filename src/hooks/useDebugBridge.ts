/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect } from 'react';
import { type RenderConfigInput, clampRenderConfig } from '../renderConfig/types';
import { applyCameraUpdate } from '../utils/cpuFractalDE';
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
import type { useHudOverlays } from './useHudOverlays';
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
}

/**
 * Exposes the deterministic `window.__FRACTAL_DIVER_DEBUG__` automation bridge for
 * visual probes, perf probes, and integration tests.
 */
export function useDebugBridge({ views, timing, viewport, overlays }: UseDebugBridgeOptions): void {
  useEffect(() => {
    const applyFractalType = (nextType: number, syncPanelAndInside = true) => {
      if (!isValidFractalType(nextType)) return;
      views.fractalTypeRef.current = nextType;
      timing.startCameraTransition();
      views.setFractalType(nextType);
      if (syncPanelAndInside) {
        const targetView = views.fractalViewsRef.current[nextType];
        overlays.setSlicerExpanded(false);
        overlays.setWorldPickerOpen(false);
        if (targetView) {
          views.syncInsideForView(nextType, targetView, targetView.parameters, targetView.slicer);
        } else {
          views.isInsideFractalRef.current = false;
          views.setIsInsideFractal(false);
        }
      }
    };

    const bridge: FractalDiverDebugBridge = {
      getState: () => {
        const activeType = views.fractalTypeRef.current;
        const activeView = views.fractalViewsRef.current[activeType];
        return {
          fractalType: activeType,
          isSettledQualityLocked: timing.isSettledQualityLockedRef.current,
          settleTime: timing.settleTimeRef.current,
          renderCount: timing.renderCountRef.current,
          fps: timing.fpsRef.current,
          dpr: viewport.dprRef.current,
          viewportSize: { ...viewport.viewportSizeRef.current },
          panels: { ...overlays.panelsRef.current },
          renderConfig: activeView ? clampRenderConfig(activeView.renderConfig) : null,
          view: activeView ? buildDebugViewSnapshot(activeView) : null,
        };
      },
      setFractalType: (nextType: number) => applyFractalType(nextType, true),
      setView: (updates) => {
        const targetType =
          updates.fractalType !== undefined ? updates.fractalType : views.fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const curSnap = views.fractalViewsRef.current[targetType];
        if (!curSnap) return;

        const sanitized = sanitizeDebugViewUpdates(targetType, curSnap, updates);
        const { cameraPatch, hasCamUpdate } = sanitized;

        if (updates.fractalType !== undefined) {
          applyFractalType(targetType, false);
          overlays.setSlicerExpanded(false);
          overlays.setWorldPickerOpen(false);
        } else if (hasCamUpdate) {
          timing.startCameraTransition();
        } else {
          timing.settleTimeRef.current = 0;
          timing.setIsSettledQualityLocked(false);
        }
        if (hasCamUpdate) {
          views.setCameraJumpId((n) => n + 1);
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
          views.syncInsideForView(targetType, nextView, nextView.parameters, nextView.slicer);
          views.patchFractalView(targetType, (cur) =>
            cur === curSnap
              ? nextView
              : (() => {
                  const s = sanitizeDebugViewUpdates(targetType, cur, updates);
                  return {
                    ...cur,
                    ...(s.hasCamUpdate ? applyCameraUpdate(cur, s.cameraPatch) : {}),
                    parameters: s.parameters ?? cur.parameters,
                    slicer: s.slicer ?? cur.slicer,
                    renderConfig: s.renderConfig ?? cur.renderConfig,
                  };
                })(),
          );
        } else if (updates.fractalType !== undefined) {
          views.syncInsideForView(targetType, curSnap, curSnap.parameters, curSnap.slicer);
        }
      },
      setPanels: (panels) => {
        if (panels.paramsEnabled !== undefined) {
          overlays.setParamsEnabled(panels.paramsEnabled);
          if (panels.paramsEnabled) {
            overlays.setSlicerExpanded(false);
            overlays.setWorldPickerOpen(false);
            overlays.setOverflowOpen(false);
          }
        }
        if (panels.slicerExpanded !== undefined) {
          overlays.setSlicerExpanded(panels.slicerExpanded);
          if (panels.slicerExpanded) {
            overlays.setParamsEnabled(false);
            overlays.setWorldPickerOpen(false);
            overlays.setOverflowOpen(false);
          }
        }
        if (panels.debugExpanded !== undefined) overlays.setDebugExpanded(panels.debugExpanded);
      },
      resetView: (type) => {
        const targetType = type !== undefined ? type : views.fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const configKey = targetType.toString();
        const defaultView = buildDefaultViewState(configKey);
        views.viewHistoryRef.current = [];
        views.setViewHistory([]);
        views.redoHistoryRef.current = [];
        views.setRedoHistory([]);
        views.setIsInsideFractal(false);
        timing.resetTilesAndRef();
        views.setCameraJumpId((n) => n + 1);
        applyFractalType(targetType, false);
        overlays.setSlicerExpanded(false);
        overlays.setWorldPickerOpen(false);
        views.fractalViewsRef.current = {
          ...views.fractalViewsRef.current,
          [targetType]: defaultView,
        };
        views.setFractalViews((prev) => {
          const next = { ...prev, [targetType]: defaultView };
          views.fractalViewsRef.current = next;
          return next;
        });
      },
      getRenderConfig: () => {
        const activeView = views.fractalViewsRef.current[views.fractalTypeRef.current];
        return activeView ? clampRenderConfig(activeView.renderConfig) : null;
      },
      setRenderConfig: (updates: RenderConfigInput) => {
        const targetType = views.fractalTypeRef.current;
        const curSnap = views.fractalViewsRef.current[targetType];
        if (!curSnap) return;
        timing.settleTimeRef.current = 0;
        timing.setIsSettledQualityLocked(false);
        views.patchFractalView(targetType, (cur) => ({
          ...cur,
          renderConfig: mergeRenderConfig(cur.renderConfig, updates),
        }));
      },
    };

    window.__FRACTAL_DIVER_DEBUG__ = bridge;
    return () => {
      if (window.__FRACTAL_DIVER_DEBUG__ === bridge) {
        delete window.__FRACTAL_DIVER_DEBUG__;
      }
    };
  }, [overlays, timing, views, viewport]);
}
