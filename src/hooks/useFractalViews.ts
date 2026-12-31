/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import {
  DEFAULT_RENDER_CONFIG,
  type RenderConfig,
  type RenderConfigInput,
  clampRenderConfig,
} from '../renderConfig/types';
import {
  type Vec3Tuple,
  applyCameraUpdate,
  getCameraFocalLength,
  resolveOrbitSession,
  withSlicerInvert,
} from '../utils/cpuFractalDE';
import {
  type FractalViewState,
  buildDefaultViewState,
  isValidFractalType,
  mergeRenderConfig,
} from '../utils/debugBridge';
import {
  type DecodedViewHash,
  type ViewNavMode,
  type ViewWaypoint,
  cameraNeedsGlide,
  createWaypoint,
  isWaypointDistinct,
  pushWaypoint,
} from '../utils/viewHistory';
import { clearStaleViewHash } from './useViewPersistence';

export function getCpuNavIterations(fractalType: number, interactiveIters?: number): number {
  const config = FRACTAL_CONFIGS[String(fractalType)];
  const settledBaseline =
    config?.defaultSettledIterations ?? config?.defaultInteractiveIterations ?? 10;
  return Math.max(interactiveIters ?? settledBaseline, settledBaseline);
}

export function resolveViewInside(
  fractalType: number,
  cam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
  },
  parameters: FractalViewState['parameters'],
  slicer: FractalViewState['slicer'] & { invert?: boolean },
  baseIters?: number,
  focalLength?: number,
): boolean {
  const rot = Array.isArray(cam.rotation)
    ? new THREE.Quaternion(cam.rotation[0], cam.rotation[1], cam.rotation[2], cam.rotation[3]).normalize()
    : (cam.rotation as THREE.Quaternion);
  return resolveOrbitSession(
    fractalType,
    { position: cam.position, focusDist: cam.focusDist, rotation: rot },
    parameters,
    getCpuNavIterations(fractalType, baseIters),
    slicer,
    focalLength,
    { isInsideOnly: true },
  ).isInside;
}

interface UseFractalViewsOptions {
  bootView: DecodedViewHash | null;
  settleTimeRef: React.MutableRefObject<number>;
  setIsSettledQualityLocked: (locked: boolean) => void;
  startCameraTransition: () => void;
  resetTilesAndRef: () => void;
  onFractalChangedOverlays: () => void;
  onBeforeCameraJumpRef?: React.MutableRefObject<(() => void) | null>;
  onRestoreNavModeRef?: React.MutableRefObject<((mode: ViewNavMode) => void) | null>;
}

/**
 * Manages per-fractal canonical/legacy camera views, `RenderConfig` state,
 * 24-waypoint Undo/Redo history, view restoration, and interior badge state.
 */
export function useFractalViews({
  bootView,
  settleTimeRef,
  setIsSettledQualityLocked,
  startCameraTransition,
  resetTilesAndRef,
  onFractalChangedOverlays,
  onBeforeCameraJumpRef,
  onRestoreNavModeRef,
}: UseFractalViewsOptions) {
  const navModeRef = useRef<ViewNavMode>(bootView?.navMode ?? bootView?.view.navMode ?? 'inspect');
  const viewportSizeRef = useRef<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? window.innerWidth || 1 : 1,
    height: typeof window !== 'undefined' ? window.innerHeight || 1 : 1,
  });

  const syncViewContext = useCallback(
    (navMode: 'inspect' | 'fly', viewportSize: { width: number; height: number }) => {
      navModeRef.current = navMode;
      viewportSizeRef.current = viewportSize;
    },
    [],
  );
  const [fractalType, setFractalType] = useState<number>(() => bootView?.fractalType ?? 0);
  const fractalTypeRef = useRef(fractalType);
  fractalTypeRef.current = fractalType;

  const [fractalViews, setFractalViews] = useState<Record<number, FractalViewState>>(() => {
    const initial: Record<number, FractalViewState> = {};
    Object.keys(FRACTAL_CONFIGS).forEach((key) => {
      initial[parseInt(key, 10)] = buildDefaultViewState(key);
    });
    if (bootView && initial[bootView.fractalType]) {
      const { navMode: _bootNavMode, ...bootViewFields } = bootView.view;
      void _bootNavMode;
      initial[bootView.fractalType] = {
        ...bootViewFields,
        renderConfig: clampRenderConfig(bootView.renderConfig ?? bootView.view.renderConfig),
      };
    }
    return initial;
  });
  const fractalViewsRef = useRef(fractalViews);
  fractalViewsRef.current = fractalViews;

  const [viewHistory, setViewHistory] = useState<ViewWaypoint[]>([]);
  const viewHistoryRef = useRef<ViewWaypoint[]>(viewHistory);
  viewHistoryRef.current = viewHistory;

  const [redoHistory, setRedoHistory] = useState<ViewWaypoint[]>([]);
  const redoHistoryRef = useRef<ViewWaypoint[]>(redoHistory);
  redoHistoryRef.current = redoHistory;

  const [cameraJumpId, setCameraJumpId] = useState<number>(0);
  const [keyboardDragResetNonce, setKeyboardDragResetNonce] = useState<number>(0);

  const [isInsideFractal, setIsInsideFractal] = useState<boolean>(() =>
    bootView
      ? resolveViewInside(
          bootView.fractalType,
          bootView.view,
          bootView.view.parameters,
          withSlicerInvert(bootView.view.slicer, bootView.renderConfig ?? bootView.view.renderConfig),
          undefined,
          getCameraFocalLength(
            bootView.navMode ?? bootView.view.navMode ?? 'inspect',
            viewportSizeRef.current.width,
            viewportSizeRef.current.height,
          ),
        )
      : false,
  );
  const isInsideFractalRef = useRef<boolean>(isInsideFractal);
  isInsideFractalRef.current = isInsideFractal;

  const interactiveIterationsRef = useRef<number>(10);

  const getActiveFocalLength = useCallback(
    () =>
      getCameraFocalLength(
        navModeRef.current,
        viewportSizeRef.current.width,
        viewportSizeRef.current.height,
      ),
    [navModeRef, viewportSizeRef],
  );

  const syncInsideForView = useCallback(
    (
      type: number,
      cam: {
        position: Vec3Tuple;
        focusDist: number;
        rotation: THREE.Quaternion | readonly [number, number, number, number];
      },
      params: FractalViewState['parameters'],
      sl: FractalViewState['slicer'] & { invert?: boolean },
      baseIters?: number,
      focalLengthOverride?: number,
    ) => {
      const inside = resolveViewInside(
        type,
        cam,
        params,
        sl,
        baseIters,
        focalLengthOverride ?? getActiveFocalLength(),
      );
      isInsideFractalRef.current = inside;
      setIsInsideFractal(inside);
    },
    [getActiveFocalLength],
  );

  const patchFractalView = useCallback(
    (targetType: number, updater: (cur: FractalViewState) => FractalViewState) => {
      const curSnap = fractalViewsRef.current[targetType];
      if (!curSnap) return;
      const nextView = updater(curSnap);
      if (nextView === curSnap) return;
      fractalViewsRef.current = { ...fractalViewsRef.current, [targetType]: nextView };
      setFractalViews((prev) => {
        const cur = prev[targetType];
        if (!cur) return prev;
        if (cur === curSnap) {
          return { ...prev, [targetType]: nextView };
        }
        const resolved = updater(cur);
        const next = { ...prev, [targetType]: resolved };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [],
  );

  const updateCurrentView = useCallback(
    (
      updates: Partial<{
        position: Vec3Tuple;
        focusDist: number;
        zoom: number;
        offset: THREE.Vector3;
        rotation: THREE.Quaternion;
        parameters: Partial<{
          qualityOffset: number;
          param1: number;
          param2: number;
          param3: number;
          baseColor: string;
          accentColor: string;
        }>;
        slicer: Partial<{ enabled: boolean; offset: number; axis: number }>;
        renderConfig: RenderConfigInput;
      }>,
    ) => {
      clearStaleViewHash();
      if (updates.parameters || updates.slicer || updates.renderConfig) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }

      const hasCamChange =
        updates.position !== undefined ||
        updates.focusDist !== undefined ||
        updates.zoom !== undefined ||
        updates.offset !== undefined ||
        updates.rotation !== undefined;

      patchFractalView(fractalTypeRef.current, (current) => ({
        ...current,
        ...(hasCamChange ? applyCameraUpdate(current, updates) : {}),
        parameters: updates.parameters ? { ...current.parameters, ...updates.parameters } : current.parameters,
        slicer: updates.slicer ? { ...current.slicer, ...updates.slicer } : current.slicer,
        renderConfig: updates.renderConfig
          ? mergeRenderConfig(current.renderConfig, updates.renderConfig)
          : current.renderConfig,
      }));
    },
    [patchFractalView, setIsSettledQualityLocked, settleTimeRef],
  );

  const setFractalViewsFromInteraction = useCallback<
    React.Dispatch<React.SetStateAction<Record<number, FractalViewState>>>
  >((action) => {
    clearStaleViewHash();
    setFractalViews((prev) => {
      const next = typeof action === 'function' ? action(prev) : action;
      if (next !== prev) {
        fractalViewsRef.current = next;
      }
      return next;
    });
  }, []);

  const pushViewToHistory = useCallback(
    (targetType: number, snapView?: FractalViewState & { navMode?: ViewNavMode }) => {
      if (!snapView) return;
      const wp = createWaypoint(targetType, {
        ...snapView,
        navMode: snapView.navMode ?? navModeRef.current,
      });
      const nextStack = pushWaypoint(viewHistoryRef.current, wp);
      if (nextStack !== viewHistoryRef.current) {
        viewHistoryRef.current = nextStack;
        setViewHistory(nextStack);
        if (redoHistoryRef.current.length > 0) {
          redoHistoryRef.current = [];
          setRedoHistory([]);
        }
      }
    },
    [],
  );

  const handleGestureWaypoint = useCallback(
    (snapView: FractalViewState) => {
      pushViewToHistory(fractalTypeRef.current, snapView);
    },
    [pushViewToHistory],
  );

  const restoreDecodedView = useCallback(
    (
      targetType: number,
      nextView: {
        position: Vec3Tuple;
        focusDist: number;
        rotation: THREE.Quaternion | readonly [number, number, number, number];
        parameters: FractalViewState['parameters'];
        slicer: FractalViewState['slicer'];
        renderConfig?: RenderConfig;
        navMode?: ViewNavMode;
      },
    ) => {
      if (!Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, String(targetType))) return;
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      const nextNavMode: ViewNavMode = nextView.navMode === 'fly' ? 'fly' : 'inspect';
      const navModeChanged = nextNavMode !== navModeRef.current;
      const rotQuat = Array.isArray(nextView.rotation)
        ? new THREE.Quaternion(
            nextView.rotation[0],
            nextView.rotation[1],
            nextView.rotation[2],
            nextView.rotation[3],
          ).normalize()
        : (nextView.rotation as THREE.Quaternion).clone().normalize();

      const needsGlide =
        targetType !== curType ||
        navModeChanged ||
        !curView ||
        cameraNeedsGlide(curView, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        });

      if (needsGlide) {
        startCameraTransition();
        setCameraJumpId((n) => n + 1);
      } else {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }

      if (navModeChanged) {
        navModeRef.current = nextNavMode;
        onRestoreNavModeRef?.current?.(nextNavMode);
      }

      if (targetType !== curType) {
        fractalTypeRef.current = targetType;
        setFractalType(targetType);
        onFractalChangedOverlays();
      }
      syncInsideForView(
        targetType,
        { position: nextView.position, focusDist: nextView.focusDist, rotation: rotQuat },
        nextView.parameters,
        withSlicerInvert(nextView.slicer, nextView.renderConfig),
        undefined,
        getCameraFocalLength(
          nextNavMode,
          viewportSizeRef.current.width,
          viewportSizeRef.current.height,
        ),
      );

      patchFractalView(targetType, (existing) => ({
        ...existing,
        ...applyCameraUpdate(existing, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        }),
        parameters: { ...nextView.parameters },
        slicer: { ...nextView.slicer },
        renderConfig: clampRenderConfig(nextView.renderConfig ?? DEFAULT_RENDER_CONFIG),
      }));
    },
    [
      onFractalChangedOverlays,
      onRestoreNavModeRef,
      patchFractalView,
      setIsSettledQualityLocked,
      settleTimeRef,
      startCameraTransition,
      syncInsideForView,
    ],
  );

  const stepHistory = useCallback(
    (direction: 'back' | 'forward') => {
      const srcRef = direction === 'back' ? viewHistoryRef : redoHistoryRef;
      const dstRef = direction === 'back' ? redoHistoryRef : viewHistoryRef;
      const setSrc = direction === 'back' ? setViewHistory : setRedoHistory;
      const setDst = direction === 'back' ? setRedoHistory : setViewHistory;
      const stack = srcRef.current;
      if (stack.length === 0) return;
      const wp = stack[stack.length - 1];
      const nextSrc = stack.slice(0, -1);
      srcRef.current = nextSrc;
      setSrc(nextSrc);

      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (curView) {
        const nextDst = pushWaypoint(
          dstRef.current,
          createWaypoint(curType, { ...curView, navMode: navModeRef.current }),
        );
        dstRef.current = nextDst;
        setDst(nextDst);
      }

      clearStaleViewHash();
      onBeforeCameraJumpRef?.current?.();
      restoreDecodedView(wp.fractalType, wp);
    },
    [onBeforeCameraJumpRef, restoreDecodedView],
  );

  const handleStepBack = useCallback(() => stepHistory('back'), [stepHistory]);
  const handleStepForward = useCallback(() => stepHistory('forward'), [stepHistory]);

  const resetView = useCallback(() => {
    const curType = fractalTypeRef.current;
    const configKey = curType.toString();
    const config = FRACTAL_CONFIGS[configKey];
    if (config) {
      const curView = fractalViewsRef.current[curType];
      if (
        curView &&
        isWaypointDistinct(
          createWaypoint(curType, curView),
          createWaypoint(curType, buildDefaultViewState(configKey)),
        )
      ) {
        pushViewToHistory(curType, curView);
      }
      onBeforeCameraJumpRef?.current?.();
      isInsideFractalRef.current = false;
      setIsInsideFractal(false);
      resetTilesAndRef();
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      updateCurrentView({
        zoom: config.zoom,
        offset: new THREE.Vector3(...config.offset),
        rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        parameters: { qualityOffset: 0, ...config.parameters },
        slicer: { ...config.slicer },
        renderConfig: DEFAULT_RENDER_CONFIG,
      });
    }
  }, [onBeforeCameraJumpRef, pushViewToHistory, resetTilesAndRef, startCameraTransition, updateCurrentView]);

  const handleSelectFractal = useCallback(
    (type: number) => {
      if (!isValidFractalType(type) || type === fractalTypeRef.current) return;
      clearStaleViewHash();
      const curType = fractalTypeRef.current;
      const prevView = fractalViewsRef.current[curType];
      pushViewToHistory(curType, prevView);
      fractalTypeRef.current = type;
      const targetView = fractalViewsRef.current[type];
      if (targetView) {
        syncInsideForView(
          type,
          targetView,
          targetView.parameters,
          withSlicerInvert(targetView.slicer, targetView.renderConfig),
        );
      } else {
        isInsideFractalRef.current = false;
        setIsInsideFractal(false);
      }
      if (!prevView || !targetView || cameraNeedsGlide(prevView, targetView)) {
        startCameraTransition();
      } else {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }
      setFractalType(type);
      onFractalChangedOverlays();
    },
    [
      onFractalChangedOverlays,
      pushViewToHistory,
      setIsSettledQualityLocked,
      settleTimeRef,
      startCameraTransition,
      syncInsideForView,
    ],
  );

  const handleResetParams = useCallback(() => {
    const curType = fractalTypeRef.current;
    const cfg = FRACTAL_CONFIGS[String(curType)];
    const curView = fractalViewsRef.current[curType];
    if (!cfg || !curView) return;
    const { param1, param2, param3, baseColor, accentColor } = cfg.parameters;
    const resetParams = { qualityOffset: 0, param1, param2, param3, baseColor, accentColor };
    const preservedInvert = Boolean(curView.renderConfig?.flags?.slicerInvert);
    const resetRenderConfig: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: preservedInvert },
    };
    const targetCandidate = createWaypoint(curType, {
      ...curView,
      parameters: resetParams,
      renderConfig: resetRenderConfig,
      navMode: navModeRef.current,
    });
    if (
      isWaypointDistinct(
        createWaypoint(curType, { ...curView, navMode: navModeRef.current }),
        targetCandidate,
      )
    ) {
      pushViewToHistory(curType, curView);
    }
    updateCurrentView({ parameters: resetParams, renderConfig: resetRenderConfig });
    syncInsideForView(
      curType,
      curView,
      { ...curView.parameters, ...resetParams },
      withSlicerInvert(curView.slicer, resetRenderConfig),
      interactiveIterationsRef.current,
    );
  }, [pushViewToHistory, syncInsideForView, updateCurrentView]);

  const currentView = fractalViews[fractalType];

  return useMemo(
    () => ({
      fractalType,
      setFractalType,
      fractalTypeRef,
      fractalViews,
      setFractalViews,
      fractalViewsRef,
      currentView,
      viewHistory,
      setViewHistory,
      viewHistoryRef,
      redoHistory,
      setRedoHistory,
      redoHistoryRef,
      cameraJumpId,
      setCameraJumpId,
      keyboardDragResetNonce,
      setKeyboardDragResetNonce,
      isInsideFractal,
      setIsInsideFractal,
      isInsideFractalRef,
      interactiveIterationsRef,
      getActiveFocalLength,
      syncViewContext,
      syncInsideForView,
      patchFractalView,
      updateCurrentView,
      setFractalViewsFromInteraction,
      pushViewToHistory,
      handleGestureWaypoint,
      restoreDecodedView,
      handleStepBack,
      handleStepForward,
      handleSelectFractal,
      resetView,
      handleResetParams,
    }),
    [
      fractalType,
      fractalViews,
      currentView,
      viewHistory,
      redoHistory,
      cameraJumpId,
      keyboardDragResetNonce,
      isInsideFractal,
      getActiveFocalLength,
      syncViewContext,
      syncInsideForView,
      patchFractalView,
      updateCurrentView,
      setFractalViewsFromInteraction,
      pushViewToHistory,
      handleGestureWaypoint,
      restoreDecodedView,
      handleStepBack,
      handleStepForward,
      handleSelectFractal,
      resetView,
      handleResetParams,
    ],
  );
}
