/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { AnchorReticleHandle } from '../components/AnchorReticle';
import {
  type Vec3Tuple,
  applyCameraUpdate,
  computeFitEscapeTarget,
  computeFlyStep,
  computeOverviewTarget,
  computeRollStep,
  computeStrafeStep,
  computeSurfaceTarget,
  computeZoomInTarget,
  getCameraBasis,
  getCameraFocalLength,
  getHomeFocusDist,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  isFiniteFractal,
  withSlicerInvert,
} from '../utils/cpuFractalDE';
import type { FractalViewState } from '../utils/debugBridge';
import { clearStaleViewHash } from './useViewPersistence';
import { getCpuNavIterations } from './useFractalViews';

interface UseCameraNavigationOptions {
  fractalType: number;
  currentView: FractalViewState;
  fractalTypeRef: React.MutableRefObject<number>;
  fractalViewsRef: React.MutableRefObject<Record<number, FractalViewState>>;
  interactiveIterationsRef: React.MutableRefObject<number>;
  isInsideFractalRef: React.MutableRefObject<boolean>;
  setIsInsideFractal: (inside: boolean) => void;
  isInteractingRef: React.MutableRefObject<boolean>;
  setIsInteracting: (interacting: boolean) => void;
  setInteractionType: (type: number) => void;
  viewportSizeRef: React.MutableRefObject<{ width: number; height: number }>;
  reticleRef: React.RefObject<AnchorReticleHandle | null>;
  isUiFaded: boolean;
  initialNavMode?: 'inspect' | 'fly';
  getActiveFocalLength: () => number;
  syncInsideForView: (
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
  ) => void;
  patchFractalView: (targetType: number, updater: (cur: FractalViewState) => FractalViewState) => void;
  pushViewToHistory: (targetType: number, snapView?: FractalViewState) => void;
  startCameraTransition: () => void;
  setCameraJumpId: React.Dispatch<React.SetStateAction<number>>;
  setKeyboardDragResetNonce: React.Dispatch<React.SetStateAction<number>>;
  showNavNotice: (msg: string) => void;
}

/**
 * Encapsulates Inspect/Fly mode switching, continuous Fly-hold RAF thrusters,
 * Dive/Surface/Fit camera jumps, WASD/Arrow fly & strafe, Q/E barrel roll,
 * and rail affordance state (`canSurface`, `canOverview`, `isAtPrecisionLimit`).
 */
export function useCameraNavigation({
  fractalType,
  currentView,
  fractalTypeRef,
  fractalViewsRef,
  interactiveIterationsRef,
  isInsideFractalRef,
  setIsInsideFractal,
  isInteractingRef,
  setIsInteracting,
  setInteractionType,
  viewportSizeRef,
  reticleRef,
  isUiFaded,
  initialNavMode = 'inspect',
  getActiveFocalLength,
  syncInsideForView,
  patchFractalView,
  pushViewToHistory,
  startCameraTransition,
  setCameraJumpId,
  setKeyboardDragResetNonce,
  showNavNotice,
}: UseCameraNavigationOptions) {
  const [navMode, setNavMode] = useState<'inspect' | 'fly'>(initialNavMode);
  const navModeRef = useRef<'inspect' | 'fly'>(navMode);
  navModeRef.current = navMode;

  const [flyHoldDir, setFlyHoldDir] = useState<0 | 1 | -1>(0);
  const isFlyHolding = flyHoldDir !== 0;

  const flyHoldRef = useRef<{
    active: boolean;
    holding: boolean;
    dir: 1 | -1;
    rafId: number | null;
    downTs: number;
    lastTs: number;
    btnEl: HTMLButtonElement | null;
    cleanupListeners: (() => void) | null;
  }>({
    active: false,
    holding: false,
    dir: 1,
    rafId: null,
    downTs: 0,
    lastTs: 0,
    btnEl: null,
    cleanupListeners: null,
  });
  const flyPointerHandledRef = useRef<0 | 1 | -1>(0);
  const flyPointerClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interruptedFlyCleanupRef = useRef<(() => void) | null>(null);
  const lastFlyWaypointTimeRef = useRef<number>(0);
  const lastRollWaypointTimeRef = useRef<number>(0);
  const canOverviewRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const interactionMoveTimeRef = useRef<React.MutableRefObject<number> | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const bindLastActualMoveTimeRef = useCallback((ref: React.MutableRefObject<number>) => {
    interactionMoveTimeRef.current = ref;
  }, []);

  const handleReticleCue = useCallback(
    (x: number, y: number, kind: 'dive' | 'phase' | 'surface') => {
      reticleRef.current?.show(x, y, kind);
    },
    [reticleRef],
  );

  const stopFlyHold = useCallback(
    (refreshOnStop = true, clearPointerHandled = true) => {
      const state = flyHoldRef.current;
      const heldBtnEl = state.btnEl;
      state.btnEl = null;
      if (clearPointerHandled) {
        // If interrupted while pointer is still physically held inside a Fly button (e.g. F/Ctrl+Z/Shift+R),
        // keep flyPointerHandledRef intact until release so pointerup's trailing click cannot step again.
        if (state.active && heldBtnEl !== null && flyPointerHandledRef.current !== 0 && isMountedRef.current) {
          interruptedFlyCleanupRef.current?.();
          if (flyPointerClearTimerRef.current !== null) {
            clearTimeout(flyPointerClearTimerRef.current);
            flyPointerClearTimerRef.current = null;
          }
          const onInterruptedRelease = (ev?: Event) => {
            interruptedFlyCleanupRef.current?.();
            interruptedFlyCleanupRef.current = null;
            const releasedOutside =
              ev?.type === 'pointercancel' ||
              ev?.type === 'blur' ||
              (ev?.target instanceof Node && !heldBtnEl.contains(ev.target));
            if (releasedOutside) {
              flyPointerHandledRef.current = 0;
            } else {
              if (flyPointerClearTimerRef.current !== null) {
                clearTimeout(flyPointerClearTimerRef.current);
              }
              flyPointerClearTimerRef.current = setTimeout(() => {
                flyPointerClearTimerRef.current = null;
                flyPointerHandledRef.current = 0;
              }, 0);
            }
          };
          window.addEventListener('pointerup', onInterruptedRelease);
          window.addEventListener('pointercancel', onInterruptedRelease);
          window.addEventListener('blur', onInterruptedRelease);
          interruptedFlyCleanupRef.current = () => {
            window.removeEventListener('pointerup', onInterruptedRelease);
            window.removeEventListener('pointercancel', onInterruptedRelease);
            window.removeEventListener('blur', onInterruptedRelease);
          };
        } else if (!state.active && interruptedFlyCleanupRef.current !== null && isMountedRef.current) {
          // A subsequent stopFlyHold(false) (e.g. useEffect([fractalType])) must not tear down
          // the pending release guard before the physical pointerup arrives.
          return;
        } else {
          interruptedFlyCleanupRef.current?.();
          interruptedFlyCleanupRef.current = null;
          if (flyPointerClearTimerRef.current !== null) {
            clearTimeout(flyPointerClearTimerRef.current);
            flyPointerClearTimerRef.current = null;
          }
          flyPointerHandledRef.current = 0;
        }
      } else {
        interruptedFlyCleanupRef.current?.();
        interruptedFlyCleanupRef.current = null;
      }
      if (!state.active) return;
      state.active = false;
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      state.cleanupListeners?.();
      state.cleanupListeners = null;
      if (state.holding) {
        state.holding = false;
        setFlyHoldDir(0);
        setIsInteracting(false);
        setInteractionType(0);
        if (refreshOnStop && isMountedRef.current) {
          startCameraTransition();
          const curType = fractalTypeRef.current;
          const curView = fractalViewsRef.current[curType];
          if (curView && !curView.slicer.enabled) {
            syncInsideForView(
              curType,
              curView,
              curView.parameters,
              withSlicerInvert(curView.slicer, curView.renderConfig),
              interactiveIterationsRef.current,
            );
          }
        }
      }
    },
    [
      fractalTypeRef,
      fractalViewsRef,
      interactiveIterationsRef,
      setInteractionType,
      setIsInteracting,
      startCameraTransition,
      syncInsideForView,
    ],
  );

  const commitNavCam = useCallback(
    (
      curType: number,
      curView: FractalViewState,
      targetCam: { position: Vec3Tuple; focusDist: number; rotation: THREE.Quaternion },
      baseIters: number,
      reticleKind: 'dive' | 'phase' | 'surface',
      screenX?: number,
      screenY?: number,
      nextSlicer?: FractalViewState['slicer'],
    ) => {
      clearStaleViewHash();
      stopFlyHold(false);
      pushViewToHistory(curType, curView);
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      syncInsideForView(
        curType,
        targetCam,
        curView.parameters,
        withSlicerInvert(nextSlicer ?? curView.slicer, curView.renderConfig),
        baseIters,
      );
      const rx =
        typeof screenX === 'number' && Number.isFinite(screenX)
          ? screenX
          : (viewportSizeRef.current?.width ?? window.innerWidth ?? 800) * 0.5;
      const ry =
        typeof screenY === 'number' && Number.isFinite(screenY)
          ? screenY
          : (viewportSizeRef.current?.height ?? window.innerHeight ?? 600) * 0.5;
      reticleRef.current?.show(rx, ry, reticleKind);
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, targetCam),
        ...(nextSlicer ? { slicer: { ...nextSlicer } } : {}),
      }));
    },
    [patchFractalView, pushViewToHistory, reticleRef, setCameraJumpId, startCameraTransition, stopFlyHold, syncInsideForView, viewportSizeRef],
  );

  const handleZoomInOneLevel = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
    const targetCam = computeZoomInTarget(
      curType,
      curView,
      curView.parameters,
      baseIters,
      withSlicerInvert(curView.slicer, curView.renderConfig),
      getActiveFocalLength(),
    );
    if (!targetCam) {
      if (curView.focusDist > getPrecisionMinFocusDist(curType, curView.position) * 1.05) {
        showNavNotice('Aim at fractal to zoom in');
      }
      return;
    }
    commitNavCam(curType, curView, targetCam, baseIters, 'dive');
  }, [commitNavCam, fractalTypeRef, fractalViewsRef, getActiveFocalLength, interactiveIterationsRef, showNavNotice]);

  const handleSurfaceOneLevel = useCallback(
    (screenX?: number, screenY?: number) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const targetCam = computeSurfaceTarget(
        curType,
        curView,
        curView.parameters,
        baseIters,
        withSlicerInvert(curView.slicer, curView.renderConfig),
        getActiveFocalLength(),
      );
      if (!targetCam) return;
      commitNavCam(curType, curView, targetCam, baseIters, 'surface', screenX, screenY);
    },
    [commitNavCam, fractalTypeRef, fractalViewsRef, getActiveFocalLength, interactiveIterationsRef],
  );

  const handleSurfaceOneLevelClick = useCallback(() => {
    handleSurfaceOneLevel();
  }, [handleSurfaceOneLevel]);

  const handleSurfaceToOverview = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
    const res = computeFitEscapeTarget(
      curType,
      curView,
      curView.parameters,
      baseIters,
      withSlicerInvert(curView.slicer, curView.renderConfig),
      getActiveFocalLength(),
    );
    if (!res) return;
    commitNavCam(curType, curView, res.cam, baseIters, 'surface');
  }, [commitNavCam, fractalTypeRef, fractalViewsRef, getActiveFocalLength, interactiveIterationsRef]);

  const handleMoveStep = useCallback(
    (mode: 'fly' | 'strafe', directionSign: 1 | -1, isRepeat: boolean, stepOverride?: number) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const fn = mode === 'fly' ? computeFlyStep : computeStrafeStep;
      const stepFrac = stepOverride ?? (mode === 'fly' ? 0.18 : 0.16);
      const result = fn(
        curType,
        curView,
        directionSign,
        stepFrac,
        curView.parameters,
        baseIters,
        withSlicerInvert(curView.slicer, curView.renderConfig),
        {
          skipInsideResolve: isRepeat || curView.slicer.enabled,
          curInsideHint: isInsideFractalRef.current,
          focalLength: getActiveFocalLength(),
        },
      );
      if (!result) return;
      clearStaleViewHash();
      const now = performance.now();
      if (!isRepeat && now - lastFlyWaypointTimeRef.current > 800) {
        pushViewToHistory(curType, curView);
        lastFlyWaypointTimeRef.current = now;
      }
      if (!flyHoldRef.current.holding) {
        startCameraTransition();
      }
      if (interactionMoveTimeRef.current) {
        interactionMoveTimeRef.current.current = now;
      }
      if (isInteractingRef.current && !flyHoldRef.current.active) {
        setKeyboardDragResetNonce((n) => n + 1);
      }
      if (result.isInside !== isInsideFractalRef.current) {
        isInsideFractalRef.current = result.isInside;
        setIsInsideFractal(result.isInside);
      }
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, {
          position: result.cam.position,
          focusDist: result.cam.focusDist,
          rotation: current.rotation,
        }),
      }));
    },
    [
      fractalTypeRef,
      fractalViewsRef,
      getActiveFocalLength,
      interactiveIterationsRef,
      isInsideFractalRef,
      isInteractingRef,
      patchFractalView,
      pushViewToHistory,
      setIsInsideFractal,
      setKeyboardDragResetNonce,
      startCameraTransition,
    ],
  );

  useEffect(() => () => {
    interruptedFlyCleanupRef.current?.();
    interruptedFlyCleanupRef.current = null;
    if (flyPointerClearTimerRef.current !== null) {
      clearTimeout(flyPointerClearTimerRef.current);
      flyPointerClearTimerRef.current = null;
    }
    stopFlyHold(false);
  }, [stopFlyHold]);
  useEffect(() => {
    stopFlyHold(false);
  }, [fractalType, stopFlyHold]);

  const toggleNavMode = useCallback(() => {
    stopFlyHold(false);
    startCameraTransition();
    const next = navModeRef.current === 'fly' ? 'inspect' : 'fly';
    navModeRef.current = next;
    setNavMode(next);
    if (next === 'fly') {
      showNavNotice(
        typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
          ? 'Fly mode · Drag to look · Hold ▲ / ▼'
          : 'Fly mode · Drag to look · WASD or ▲ / ▼',
      );
    }
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (curView) {
      const nextFocal = getCameraFocalLength(
        next,
        viewportSizeRef.current?.width,
        viewportSizeRef.current?.height,
      );
      syncInsideForView(
        curType,
        curView,
        curView.parameters,
        withSlicerInvert(curView.slicer, curView.renderConfig),
        interactiveIterationsRef.current,
        nextFocal,
      );
    }
  }, [
    fractalTypeRef,
    fractalViewsRef,
    interactiveIterationsRef,
    showNavNotice,
    startCameraTransition,
    stopFlyHold,
    syncInsideForView,
    viewportSizeRef,
  ]);

  const handleFlyPointerDown = useCallback(
    (dir: 1 | -1) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stopFlyHold();
      interruptedFlyCleanupRef.current?.();
      interruptedFlyCleanupRef.current = null;
      if (flyPointerClearTimerRef.current !== null) {
        clearTimeout(flyPointerClearTimerRef.current);
        flyPointerClearTimerRef.current = null;
      }
      const btnEl = e.currentTarget;
      flyPointerHandledRef.current = dir;
      handleMoveStep('fly', dir, false, 0.18);

      const now = performance.now();
      const state = flyHoldRef.current;
      state.active = true;
      state.holding = false;
      state.dir = dir;
      state.downTs = now;
      state.lastTs = now;
      state.btnEl = btnEl;

      const onRelease = (ev?: Event) => {
        state.btnEl = null;
        const releasedOutside =
          ev?.type === 'pointercancel' ||
          ev?.type === 'blur' ||
          (ev?.target instanceof Node && !btnEl.contains(ev.target));
        if (releasedOutside) {
          stopFlyHold(true, true);
        } else {
          if (flyPointerClearTimerRef.current !== null) {
            clearTimeout(flyPointerClearTimerRef.current);
          }
          flyPointerClearTimerRef.current = setTimeout(() => {
            flyPointerClearTimerRef.current = null;
            flyPointerHandledRef.current = 0;
          }, 0);
          stopFlyHold(true, false);
        }
      };
      window.addEventListener('pointerup', onRelease);
      window.addEventListener('pointercancel', onRelease);
      window.addEventListener('blur', onRelease);
      state.cleanupListeners = () => {
        window.removeEventListener('pointerup', onRelease);
        window.removeEventListener('pointercancel', onRelease);
        window.removeEventListener('blur', onRelease);
      };

      const tick = (ts: number) => {
        if (!state.active) return;
        const wasHolding = state.holding;
        const maxDt = wasHolding ? 0.15 : 0.05;
        const dt = Math.min(maxDt, Math.max(0.004, (ts - state.lastTs) / 1000));
        state.lastTs = ts;
        if (!wasHolding && ts - state.downTs >= 160) {
          state.holding = true;
          setFlyHoldDir(state.dir);
          setIsInteracting(true);
          setInteractionType(2);
        }
        if (state.holding) {
          handleMoveStep('fly', state.dir, true, dt * 0.55);
        }
        state.rafId = requestAnimationFrame(tick);
      };
      state.rafId = requestAnimationFrame(tick);
    },
    [handleMoveStep, setInteractionType, setIsInteracting, stopFlyHold],
  );

  const handleFlyClick = useCallback(
    (dir: 1 | -1) => () => {
      if (flyPointerClearTimerRef.current !== null) {
        clearTimeout(flyPointerClearTimerRef.current);
        flyPointerClearTimerRef.current = null;
      }
      if (flyPointerHandledRef.current === dir) {
        flyPointerHandledRef.current = 0;
        return;
      }
      handleMoveStep('fly', dir, false, 0.18);
    },
    [handleMoveStep],
  );

  const handleRollStep = useCallback(
    (directionSign: 1 | -1, isRepeat: boolean) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      clearStaleViewHash();
      const now = performance.now();
      if (!isRepeat && now - lastRollWaypointTimeRef.current > 800) {
        pushViewToHistory(curType, curView);
        lastRollWaypointTimeRef.current = now;
      }
      startCameraTransition();
      if (interactionMoveTimeRef.current) {
        interactionMoveTimeRef.current.current = now;
      }
      if (isInteractingRef.current) {
        setKeyboardDragResetNonce((n) => n + 1);
      }
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, {
          position: current.position,
          focusDist: current.focusDist,
          rotation: computeRollStep(current, directionSign, 0.12).rotation,
        }),
      }));
    },
    [fractalTypeRef, fractalViewsRef, isInteractingRef, patchFractalView, pushViewToHistory, setKeyboardDragResetNonce, startCameraTransition],
  );

  const { position, focusDist, rotation, slicer, renderConfig } = currentView;
  const slicerInvert = Boolean(renderConfig?.flags?.slicerInvert);
  const finiteWorld = isFiniteFractal(fractalType);
  const canSurface = focusDist < getMaxFocusDist(fractalType) * (1 - 1e-6);
  const isAtPrecisionLimit = focusDist <= getPrecisionMinFocusDist(fractalType, position) * 1.05;
  const apolHomeD = getHomeFocusDist(fractalType);
  const canOverview = useMemo(() => {
    if (isUiFaded) return canOverviewRef.current;
    const next = finiteWorld
      ? Boolean(computeOverviewTarget(fractalType, { position, focusDist, rotation }, slicer))
      : Math.abs(focusDist - apolHomeD) > 0.02 * apolHomeD ||
        (slicer.enabled &&
          slicer.axis !== 3 &&
          (() => {
            const fwd = getCameraBasis(rotation).forward;
            const ax = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
            const slicerSign = slicerInvert ? -1 : 1;
            return (ax === 0 ? fwd.x : ax === 1 ? fwd.y : fwd.z) * slicerSign <= 0.25;
          })());
    canOverviewRef.current = next;
    return next;
  }, [isUiFaded, finiteWorld, fractalType, position, focusDist, rotation, slicer, slicerInvert, apolHomeD]);

  return useMemo(
    () => ({
      navMode,
      setNavMode,
      navModeRef,
      flyHoldDir,
      isFlyHolding,
      bindLastActualMoveTimeRef,
      handleReticleCue,
      handleZoomInOneLevel,
      handleSurfaceOneLevel,
      handleSurfaceOneLevelClick,
      handleSurfaceToOverview,
      handleMoveStep,
      stopFlyHold,
      toggleNavMode,
      handleFlyPointerDown,
      handleFlyClick,
      handleRollStep,
      canSurface,
      canOverview,
      isAtPrecisionLimit,
    }),
    [
      navMode,
      flyHoldDir,
      isFlyHolding,
      bindLastActualMoveTimeRef,
      handleReticleCue,
      handleZoomInOneLevel,
      handleSurfaceOneLevel,
      handleSurfaceOneLevelClick,
      handleSurfaceToOverview,
      handleMoveStep,
      stopFlyHold,
      toggleNavMode,
      handleFlyPointerDown,
      handleFlyClick,
      handleRollStep,
      canSurface,
      canOverview,
      isAtPrecisionLimit,
    ],
  );
}
