/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useRef, useCallback, TouchEvent as ReactTouchEvent, MouseEvent as ReactMouseEvent, useEffect } from 'react';
import * as THREE from 'three';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import {
  CameraState64,
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  OrbitSessionResult,
  Vec3Tuple,
  applyClearanceCushion,
  applyPrecisionZoomCushion,
  cameraToLegacy,
  computeDiveTarget,
  computeEyeIterFloat,
  computeRecenteredPullback,
  evalFractalDE64,
  getCameraBasis,
  getCameraFocalLength,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  legacyToCamera,
  probeRay64,
  resolveOrbitSession,
  resolveSlicerForCamera,
  rotateCameraHorizonStabilized,
  slideOrbitStepWithinClearance,
} from '../utils/cpuFractalDE';

export interface InteractionProps {
  fractalType: number;
  isInteracting: boolean;
  isInside?: boolean;
  navMode?: 'inspect' | 'fly';
  setIsInteracting: (interacting: boolean) => void;
  setInteractionType: (type: number) => void;
  updateCurrentView: (updates: any) => void;
  setFractalViews: React.Dispatch<React.SetStateAction<any>>;
  settleTimeRef: React.MutableRefObject<number>;
  setIsSettledQualityLocked: (locked: boolean) => void;
  containerRef?: React.RefObject<HTMLElement | null>;
  adaptiveIterations?: number;
  currentView?: any;
  cameraJumpId?: number;
  onGestureWaypoint?: (snapshotView: any) => void;
  onBeforeDive?: (snapshotView: any) => void;
  onStartTransition?: () => void;
  onReticleCue?: (x: number, y: number, kind: 'dive' | 'phase' | 'surface') => void;
  onSurfaceOneLevel?: (screenX: number, screenY: number) => void;
  onInteriorChange?: (isInside: boolean) => void;
}

interface ViewportBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  hasRealRect: boolean;
}

const PINCH_THRESHOLD = 15;
const PAN_THRESHOLD = 10;

function readCameraState(current: any): CameraState64 {
  if (
    current &&
    Array.isArray(current.position) &&
    current.position.length === 3 &&
    Number.isFinite(current.position[0]) &&
    Number.isFinite(current.position[1]) &&
    Number.isFinite(current.position[2]) &&
    typeof current.focusDist === 'number' &&
    Number.isFinite(current.focusDist) &&
    current.rotation
  ) {
    const r = current.rotation as THREE.Quaternion;
    const len = Math.hypot(r.x, r.y, r.z, r.w);
    const normRot =
      Number.isFinite(len) && len > 0
        ? new THREE.Quaternion(r.x / len, r.y / len, r.z / len, r.w / len)
        : new THREE.Quaternion(0, 0, 0, 1);
    const clampedFocusDist = Math.max(
      MIN_FOCUS_DIST,
      Math.min(MAX_FOCUS_DIST, current.focusDist)
    );
    const canonical: CameraState64 = {
      position: [current.position[0], current.position[1], current.position[2]],
      rotation: normRot,
      focusDist: clampedFocusDist,
    };

    // Detect external legacy mutations (e.g., resetView/setView overwriting zoom/offset
    // without updating position/focusDist) and re-derive canonical state seamlessly.
    if (typeof current.zoom === 'number' && Number.isFinite(current.zoom) && current.offset) {
      const expected = cameraToLegacy(canonical);
      const zoomRelErr =
        Math.abs(current.zoom - expected.zoom) / Math.max(1e-30, expected.zoom);
      const offsetScale = Math.max(
        1.0,
        clampedFocusDist,
        expected.offset.length()
      );
      const offsetErr = expected.offset.distanceTo(current.offset) / offsetScale;
      if (zoomRelErr > 1e-12 || offsetErr > 1e-12) {
        return legacyToCamera({
          zoom: current.zoom,
          offset: current.offset,
          rotation: normRot,
        });
      }
    }

    return canonical;
  }
  const safeZoom =
    typeof current?.zoom === 'number' && Number.isFinite(current.zoom) && current.zoom > 0
      ? current.zoom
      : 1.0;
  const rawOff = current?.offset;
  const safeOffset =
    rawOff &&
    Number.isFinite(rawOff.x) &&
    Number.isFinite(rawOff.y) &&
    Number.isFinite(rawOff.z)
      ? rawOff
      : new THREE.Vector3(0, 0, 0);
  return legacyToCamera({
    zoom: safeZoom,
    offset: safeOffset,
    rotation: current?.rotation ?? new THREE.Quaternion(),
  });
}

function writeSyncedCamera(current: any, nextCam: CameraState64) {
  const legacy = cameraToLegacy(nextCam);
  return {
    ...current,
    position: nextCam.position,
    focusDist: nextCam.focusDist,
    rotation: legacy.rotation,
    zoom: legacy.zoom,
    offset: legacy.offset,
  };
}

function createStaticLookSession(cam: CameraState64, isInside: boolean): OrbitSessionResult {
  return {
    mode: 'look',
    anchor: cam.position,
    isInside,
    pivotDist: 0,
    refDepth: cam.focusDist,
    nearDepth: cam.focusDist,
    eyeClearance: cam.focusDist,
    macroWeight: 0,
  };
}

function computeOrbitSensitivity(
  session: OrbitSessionResult,
  viewport: ViewportBounds,
  inputKind: 'mouse' | 'touch',
  rotSensMultiplier: number,
  focalLength = 1.5
): number {
  const safeH = Math.max(
    240,
    Math.min(4096, Number.isFinite(viewport.height) ? viewport.height : 720)
  );
  const safeW = Math.max(
    240,
    Math.min(4096, Number.isFinite(viewport.width) ? viewport.width : 1280)
  );
  const fPx = focalLength * safeH;
  const isTouch = inputKind === 'touch';
  const sMacro = isTouch
    ? Math.max(0.0045, Math.min(0.0095, 3.2 / Math.min(safeW, safeH)))
    : Math.max(0.0020, Math.min(0.0040, 3.4 / fPx));
  const gTarget = isTouch ? 1.85 : 1.45;
  const refDepth = Math.max(1e-30, session.refDepth);
  const nearDepth = Math.max(1e-30, session.nearDepth);
  const leverage =
    session.mode === 'look' || session.pivotDist <= 1e-30
      ? 1.0
      : Math.max(
          0.48,
          Math.abs(1.0 - session.pivotDist / refDepth),
          Math.min(1.5, Math.abs(session.pivotDist / nearDepth - 1.0))
        );
  const sLocal = gTarget / (fPx * leverage);
  const wMacro = Math.max(0.0, Math.min(1.0, session.macroWeight));
  return (sLocal + (sMacro - sLocal) * wMacro) * rotSensMultiplier;
}

/**
 * useFractalInteraction Hook.
 * Manages mouse, wheel, and multi-touch navigation using a CPU float64 DE probe:
 * - **Powers-of-Ten Pointer Zoom**: Wheel or 2-finger pinch advances toward/away from the
 *   probed pointer ray down to `MIN_FOCUS_DIST = 5e-13` (1e13x zoom) with synchronized limit
 *   clamping, grazing-wall checks, slicer safety cushion, and 1.35x zoom-out recovery.
 * - **Depth-Locked Panning**: 2-finger drag, right-click + drag, or `Shift` + drag locks cursor
 *   depth at gesture start so fractal motion tracks CSS pixels 1:1 at every magnification.
 * - **Unified Context-Aware Orbiting**: Auto-selects macro sculpture turntable (`[0,0,0]` or
 *   slicer offset), hole-safe surface anchor, clearance-bounded cavity orbit, or stationary
 *   crevice/Alt-drag 360° look-in-place with FOV/parallax-normalized sensitivity and horizon-stabilized yaw.
 */
export function useFractalInteraction({
  fractalType,
  isInteracting,
  isInside,
  navMode = 'inspect',
  setIsInteracting,
  setInteractionType,
  updateCurrentView: _updateCurrentView,
  setFractalViews,
  settleTimeRef,
  setIsSettledQualityLocked,
  containerRef,
  adaptiveIterations,
  currentView,
  cameraJumpId,
  onGestureWaypoint,
  onBeforeDive,
  onStartTransition,
  onReticleCue,
  onSurfaceOneLevel,
  onInteriorChange,
}: InteractionProps) {
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);
  const lastPinchDistRef = useRef<number | null>(null);
  const gestureModeRef = useRef<number>(0); // 0: none, 1: zoom, 2: pan
  const isRightClickPanRef = useRef<boolean>(false);
  const pinchStartDistRef = useRef<number>(0);
  const panStartMidpointRef = useRef<{ x: number; y: number } | null>(null);
  const lastViewUpdateRef = useRef<number>(-Infinity);
  const lastActualMoveTimeRef = useRef<number>(-Infinity);
  const wheelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingWheelDeltaRef = useRef<number>(0);
  const pendingWheelMetaRef = useRef<{
    clientX?: number;
    clientY?: number;
    isSynthetic: boolean;
    targetEl: EventTarget | null;
  } | null>(null);
  const isMouseDraggingRef = useRef<boolean>(false);
  const mouseDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const mouseDragTravelRef = useRef<number>(0);
  const cleanupMouseGuardsRef = useRef<(() => void) | null>(null);
  const cleanupTouchGuardsRef = useRef<(() => void) | null>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const panDepthRef = useRef<number | null>(null);
  const orbitSessionRef = useRef<OrbitSessionResult | null>(null);
  const isInsidePropRef = useRef<boolean | undefined>(isInside);
  isInsidePropRef.current = isInside;
  const wasInsideRef = useRef<boolean | null>(typeof isInside === 'boolean' ? isInside : null);
  const gestureWaypointCommittedRef = useRef<boolean>(false);
  const gestureHadMotionRef = useRef<boolean>(false);
  const maxTouchesInGestureRef = useRef<number>(0);
  const tapStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const twoFingerTapRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    midX: number;
    midY: number;
    dist: number;
    time: number;
    moved: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastTouchEventTimeRef = useRef<number>(-Infinity);
  const pendingDiveFxRef = useRef<{
    preSnap: any;
    x: number;
    y: number;
    kind: 'dive' | 'phase';
    isInside: boolean;
  } | null>(null);
  const wasPanningRef = useRef<boolean>(false);
  const wasAltOrbitRef = useRef<boolean>(false);
  const wasOrbitingRef = useRef<boolean>(false);
  const gestureChangedPosOrFocusRef = useRef<boolean>(false);
  const isWheelActiveRef = useRef<boolean>(false);
  const cachedViewportBoundsRef = useRef<{ key: EventTarget | null; bounds: ViewportBounds } | null>(null);
  const isInteractingRef = useRef<boolean>(isInteracting);
  isInteractingRef.current = isInteracting;
  const sessionUpSignRef = useRef<1 | -1>(1);
  const adaptiveIterationsRef = useRef<number | undefined>(adaptiveIterations);
  adaptiveIterationsRef.current = adaptiveIterations;
  const navModeRef = useRef<'inspect' | 'fly'>(navMode);
  navModeRef.current = navMode;

  const ownViewsRef = useRef<WeakSet<object>>(new WeakSet());
  const currentViewRef = useRef<any>(currentView);
  const prevPropViewRef = useRef<any>(currentView);
  if (currentView !== prevPropViewRef.current) {
    const prevProp = prevPropViewRef.current;
    const isExternalChange =
      Boolean(currentView && typeof currentView === 'object') &&
      !ownViewsRef.current.has(currentView);
    prevPropViewRef.current = currentView;
    if (isExternalChange || prevProp === currentViewRef.current) {
      currentViewRef.current = currentView;
    }
    if (isExternalChange) {
      orbitSessionRef.current = null;
      panDepthRef.current = null;
    }
  }
  const onGestureWaypointRef = useRef(onGestureWaypoint);
  onGestureWaypointRef.current = onGestureWaypoint;
  const onBeforeDiveRef = useRef(onBeforeDive);
  onBeforeDiveRef.current = onBeforeDive;
  const onStartTransitionRef = useRef(onStartTransition);
  onStartTransitionRef.current = onStartTransition;
  const onReticleCueRef = useRef(onReticleCue);
  onReticleCueRef.current = onReticleCue;
  const onSurfaceOneLevelRef = useRef(onSurfaceOneLevel);
  onSurfaceOneLevelRef.current = onSurfaceOneLevel;
  const onInteriorChangeRef = useRef(onInteriorChange);
  onInteriorChangeRef.current = onInteriorChange;

  useEffect(() => {
    if (typeof isInside === 'boolean') {
      wasInsideRef.current = isInside;
    }
  }, [isInside]);

  const emitInteriorState = useCallback((nextInside: boolean) => {
    if (wasInsideRef.current !== nextInside) {
      wasInsideRef.current = nextInside;
      onInteriorChangeRef.current?.(nextInside);
    }
  }, []);

  const applyFractalViewUpdate = useCallback(
    (updaterFn: (cur: any) => any) => {
      setFractalViews((prev: any) => {
        const current = prev[fractalType];
        const next = updaterFn(current);
        if (next && next !== current) {
          if (typeof next === 'object') {
            ownViewsRef.current.add(next);
          }
          const curPos = current?.position;
          const nextPos = next.position;
          if (
            !curPos ||
            !nextPos ||
            nextPos[0] !== curPos[0] ||
            nextPos[1] !== curPos[1] ||
            nextPos[2] !== curPos[2] ||
            next.focusDist !== current?.focusDist
          ) {
            gestureChangedPosOrFocusRef.current = true;
          }
          currentViewRef.current = next;
          return {
            ...prev,
            [fractalType]: next,
          };
        }
        return prev;
      });
    },
    [fractalType, setFractalViews]
  );

  const maybeCommitGestureWaypoint = useCallback((prevMoveTime: number, now: number) => {
    if (!gestureWaypointCommittedRef.current && now - prevMoveTime > 600) {
      gestureWaypointCommittedRef.current = true;
      const snap = currentViewRef.current;
      if (snap) {
        onGestureWaypointRef.current?.(snap);
      }
    }
  }, []);

  const clearPendingWheelFlush = useCallback(() => {
    if (wheelFlushTimerRef.current) {
      clearTimeout(wheelFlushTimerRef.current);
      wheelFlushTimerRef.current = null;
    }
    pendingWheelDeltaRef.current = 0;
    pendingWheelMetaRef.current = null;
  }, []);

  useEffect(() => {
    orbitSessionRef.current = null;
    panDepthRef.current = null;
    wasInsideRef.current = typeof isInsidePropRef.current === 'boolean' ? isInsidePropRef.current : null;
    wasOrbitingRef.current = false;
    gestureChangedPosOrFocusRef.current = false;
    gestureWaypointCommittedRef.current = false;
    gestureHadMotionRef.current = false;
    twoFingerTapRef.current = null;
    lastTapRef.current = null;
    clearPendingWheelFlush();
  }, [fractalType, cameraJumpId, navMode, clearPendingWheelFlush]);

  useEffect(() => {
    const invalidateBounds = () => {
      cachedViewportBoundsRef.current = null;
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', invalidateBounds);
    }
    const el = containerRef?.current;
    let ro: ResizeObserver | null = null;
    if (
      typeof ResizeObserver !== 'undefined' &&
      typeof Element !== 'undefined' &&
      el instanceof Element
    ) {
      ro = new ResizeObserver(invalidateBounds);
      ro.observe(el);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', invalidateBounds);
      }
      ro?.disconnect();
    };
  }, [containerRef]);

  const getViewportBounds = useCallback(
    (fallbackTarget?: EventTarget | null): ViewportBounds => {
      const containerEl = containerRef?.current ?? null;
      const cacheKey: EventTarget | null = containerEl ?? fallbackTarget ?? null;
      const cached = cachedViewportBoundsRef.current;
      if (cached && cached.key === cacheKey) return cached.bounds;

      const cRect = containerEl?.getBoundingClientRect?.();
      const targetR =
        cRect && cRect.width > 0 && cRect.height > 0
          ? cRect
          : (fallbackTarget as HTMLElement | null)?.getBoundingClientRect?.();
      const bounds: ViewportBounds =
        targetR && targetR.width > 0 && targetR.height > 0
          ? { left: targetR.left, top: targetR.top, width: targetR.width, height: targetR.height, hasRealRect: true }
          : {
              left: 0,
              top: 0,
              width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280,
              height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720,
              hasRealRect: false,
            };

      if (isMouseDraggingRef.current || lastTouchRef.current !== null || isWheelActiveRef.current) {
        cachedViewportBoundsRef.current = { key: cacheKey, bounds };
      }
      return bounds;
    },
    [containerRef]
  );

  const getActiveFocalLength = useCallback(
    (fallbackTarget?: EventTarget | null): number => {
      const rect = getViewportBounds(fallbackTarget);
      return getCameraFocalLength(navModeRef.current, rect.width, rect.height);
    },
    [getViewportBounds]
  );

  const refreshInteriorFromView = useCallback(
    (viewObj: any) => {
      if (!viewObj) return;
      const cam = readCameraState(viewObj);
      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = viewObj?.parameters ?? defaultConfig.parameters;
      const slicer = viewObj?.slicer ?? defaultConfig.slicer;
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultSettledIterations;
      const session = resolveOrbitSession(
        fractalType,
        cam,
        params,
        baseIterations,
        slicer,
        getActiveFocalLength()
      );
      emitInteriorState(session.isInside);
    },
    [emitInteriorState, fractalType, getActiveFocalLength]
  );

  const resolveDragOrbitSession = useCallback(
    (isAltOrbit: boolean): OrbitSessionResult | null => {
      let preSession = orbitSessionRef.current;
      if (preSession || !currentViewRef.current) return preSession;
      const cur = currentViewRef.current;
      const cam = readCameraState(cur);
      if (navModeRef.current === 'fly' || (isAltOrbit && wasInsideRef.current === true)) {
        preSession = createStaticLookSession(cam, Boolean(wasInsideRef.current));
        orbitSessionRef.current = preSession;
        return preSession;
      }
      const cfg = FRACTAL_CONFIGS[fractalType.toString()];
      preSession = resolveOrbitSession(
        fractalType,
        cam,
        cur?.parameters ?? cfg.parameters,
        adaptiveIterationsRef.current ?? cfg.defaultSettledIterations,
        cur?.slicer ?? cfg.slicer,
        getActiveFocalLength()
      );
      orbitSessionRef.current = preSession;
      emitInteriorState(preSession.isInside);
      return preSession;
    },
    [emitInteriorState, fractalType, getActiveFocalLength]
  );

  /**
   * Maps viewport CSS coordinates to a unit fractal-space ray matching the WGSL shader's
   * UV projection, falling back to `lastPointerPosRef` or viewport center on synthetic events.
   */
  const screenToRay = useCallback(
    (
      clientX: number | undefined,
      clientY: number | undefined,
      rotation: THREE.Quaternion,
      isSyntheticEvent = false,
      fallbackTarget?: EventTarget | null
    ): THREE.Vector3 => {
      const rect = getViewportBounds(fallbackTarget);
      const isMissing =
        clientX === undefined ||
        clientY === undefined ||
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY);
      const isSyntheticOrigin =
        clientX === 0 && clientY === 0 && (!rect.hasRealRect || isSyntheticEvent);

      let px: number;
      let py: number;
      if (isMissing || isSyntheticOrigin) {
        const fallback = lastPointerPosRef.current ?? {
          x: rect.left + rect.width * 0.5,
          y: rect.top + rect.height * 0.5,
        };
        px = fallback.x;
        py = fallback.y;
      } else {
        px = clientX;
        py = clientY;
      }

      const u = (px - rect.left) / rect.width;
      const v = 1.0 - (py - rect.top) / rect.height;
      const aspect = rect.width / rect.height;
      const uvX = (u - 0.5) * aspect;
      const uvY = v - 0.5;
      const focal = getCameraFocalLength(navModeRef.current, rect.width, rect.height);
      const unitRot = rotation.clone().normalize();
      return new THREE.Vector3(uvX, uvY, focal).normalize().applyQuaternion(unitRot).normalize();
    },
    [getViewportBounds]
  );

  /**
   * Initializes interaction state for any input method.
   */
  const startInteraction = useCallback(
    (type: number, resetThrottle = false) => {
      setIsInteracting(true);
      setInteractionType(type);
      settleTimeRef.current = 0;

      if (resetThrottle) {
        gestureModeRef.current = 0;
        lastViewUpdateRef.current = -Infinity;
      }
      setIsSettledQualityLocked(false);
    },
    [setIsInteracting, setInteractionType, settleTimeRef, setIsSettledQualityLocked]
  );

  /**
   * Finalizes interaction state.
   */
  const endInteraction = useCallback(() => {
    setIsInteracting(false);
    setInteractionType(0);
  }, [setIsInteracting, setInteractionType]);

  const resetGestureEndState = useCallback(() => {
    if (wheelTimeoutRef.current) {
      clearTimeout(wheelTimeoutRef.current);
      wheelTimeoutRef.current = null;
    }
    clearPendingWheelFlush();
    endInteraction();
    lastTouchRef.current = null;
    lastPinchDistRef.current = null;
    panDepthRef.current = null;
    orbitSessionRef.current = null;
    wasPanningRef.current = false;
    wasAltOrbitRef.current = false;
    wasOrbitingRef.current = false;
    gestureChangedPosOrFocusRef.current = false;
    isWheelActiveRef.current = false;
    cachedViewportBoundsRef.current = null;
    gestureWaypointCommittedRef.current = false;
  }, [clearPendingWheelFlush, endInteraction]);

  const applyPowersOfTenZoom = useCallback(
    (
      current: any,
      rawDelta: number,
      pointerX: number | undefined,
      pointerY: number | undefined,
      isSyntheticEvent: boolean,
      fallbackTarget?: EventTarget | null
    ) => {
      if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1e-12) return current;

      const cam = readCameraState(current);
      const basis = getCameraBasis(cam.rotation);
      const dRay = screenToRay(pointerX, pointerY, cam.rotation, isSyntheticEvent, fallbackTarget);
      const dRayTuple: Vec3Tuple = [dRay.x, dRay.y, dRay.z];
      const forwardTuple: Vec3Tuple = [basis.forward.x, basis.forward.y, basis.forward.z];
      const rayDotForward =
        dRay.x * basis.forward.x + dRay.y * basis.forward.y + dRay.z * basis.forward.z;
      const cosRay = Math.max(0.5, rayDotForward);

      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = current?.parameters ?? defaultConfig.parameters;
      const rawSlicer = current?.slicer ?? defaultConfig.slicer;
      const slicer = resolveSlicerForCamera(rawSlicer, cam);
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultSettledIterations;

      const D = cam.focusDist;
      const C = cam.position;
      const zoomFocal = getActiveFocalLength(fallbackTarget);
      const hit = probeRay64(fractalType, C, dRayTuple, D, params, baseIterations, slicer, {
        maxSteps: 160,
        focalLength: zoomFocal,
      });
      const eyeIter = computeEyeIterFloat(
        fractalType,
        D,
        baseIterations,
        params?.param1 ?? defaultConfig.parameters.param1,
        zoomFocal
      );
      const rawDEAtEye = evalFractalDE64(fractalType, C, params, eyeIter, slicer);
      const dLocal = slicer.enabled ? Math.max(0.0, rawDEAtEye) : Math.abs(rawDEAtEye);

      if (rawDelta > 0) {
        let dTarget: number;
        let zTarget: number;
        let moveDir = dRay;
        let hasForwardHit = hit.hit || hit.exhausted;
        if (hit.hit || hit.exhausted) {
          dTarget = hit.dist;
          zTarget = Math.max(MIN_FOCUS_DIST, dTarget * cosRay);
        } else {
          const centerHit = probeRay64(
            fractalType,
            C,
            forwardTuple,
            D,
            params,
            baseIterations,
            slicer,
            { maxSteps: 160, focalLength: zoomFocal }
          );
          if (centerHit.hit || centerHit.exhausted) {
            moveDir = basis.forward;
            hasForwardHit = true;
            dTarget = centerHit.dist;
            zTarget = Math.max(MIN_FOCUS_DIST, dTarget);
          } else {
            let bestCrossDist = Infinity;
            const unitRot = cam.rotation.clone().normalize();
            for (const [ox, oy] of [
              [0.24, 0],
              [-0.24, 0],
              [0, 0.24],
              [0, -0.24],
            ] as const) {
              const crossDir = new THREE.Vector3(ox, oy, zoomFocal)
                .normalize()
                .applyQuaternion(unitRot)
                .normalize();
              const crossHit = probeRay64(
                fractalType,
                C,
                [crossDir.x, crossDir.y, crossDir.z],
                D,
                params,
                baseIterations,
                slicer,
                { focalLength: zoomFocal }
              );
              if (crossHit.hit && crossHit.dist < bestCrossDist) {
                bestCrossDist = crossHit.dist;
              }
            }
            moveDir = basis.forward;
            if (bestCrossDist < Infinity) {
              hasForwardHit = true;
              dTarget = bestCrossDist;
              zTarget = Math.max(MIN_FOCUS_DIST, bestCrossDist * 0.9);
            } else {
              dTarget = D;
              zTarget = D;
            }
          }
        }
        dTarget = Math.max(0.1 * D, Math.min(8.0 * D, dTarget));
        zTarget = Math.max(MIN_FOCUS_DIST, Math.min(8.0 * D, zTarget));

        const precisionMinD = getPrecisionMinFocusDist(fractalType, C);
        if (D <= precisionMinD * (1 + 1e-6)) {
          return current;
        }
        const rawInwardLog =
          slicer.enabled && dLocal < 0.08 * D
            ? rawDelta * Math.max(0.15, Math.min(1.0, dLocal / Math.max(1e-30, 0.08 * D)))
            : rawDelta;
        const deltaLog = applyPrecisionZoomCushion(D, rawInwardLog, precisionMinD);
        if (deltaLog <= 1e-12) {
          return current;
        }

        const alphaAdapt = hit.hit ? Math.min(0.45, 1.5 * deltaLog) : 0.0;
        const ratio = Math.max(0.2, Math.min(5.0, zTarget / Math.max(MIN_FOCUS_DIST, D)));
        const adaptLog = Math.min(0.5 * deltaLog, alphaAdapt * Math.log(ratio));
        const unclampedDNext = D * Math.exp(adaptLog - deltaLog);

        let DNext = Math.max(precisionMinD, Math.min(MAX_FOCUS_DIST, unclampedDNext));
        let actualDeltaLog = deltaLog;
        if (unclampedDNext < precisionMinD) {
          if (D <= precisionMinD * (1 + 1e-12)) {
            actualDeltaLog = 0.0;
            DNext = precisionMinD;
          } else {
            const denom = Math.max(
              1e-12,
              Math.log(D / Math.max(1e-300, unclampedDNext))
            );
            const scaleFraction = Math.max(
              0.0,
              Math.min(1.0, Math.log(D / precisionMinD) / denom)
            );
            actualDeltaLog = deltaLog * scaleFraction;
          }
        }

        const candIter = computeEyeIterFloat(
          fractalType,
          DNext,
          baseIterations,
          params?.param1 ?? defaultConfig.parameters.param1,
          zoomFocal
        );

        let stepDist = dTarget * (1.0 - Math.exp(-actualDeltaLog));
        let cx = C[0] + moveDir.x * stepDist;
        let cy = C[1] + moveDir.y * stepDist;
        let cz = C[2] + moveDir.z * stepDist;

        const candSlicer = resolveSlicerForCamera(rawSlicer, {
          position: [cx, cy, cz],
          rotation: cam.rotation,
          focusDist: DNext,
        });
        const deCand = evalFractalDE64(
          fractalType,
          [cx, cy, cz],
          params,
          candIter,
          candSlicer
        );

        if (!hasForwardHit) {
          const candClear = slicer.enabled ? Math.max(0.0, deCand) : Math.abs(deCand);
          if (candClear >= dLocal * 0.98 && candClear > 0.25 * DNext) {
            return current;
          }
        }

        if (
          rawDEAtEye > 0 &&
          !(slicer.enabled && slicer.axis === 3) &&
          ((!hit.hit && Math.abs(deCand) < 0.05 * D && dLocal > 0.05 * D) ||
            (Math.abs(deCand) < 0.06 * DNext && dLocal > 0.06 * DNext))
        ) {
          stepDist = Math.min(stepDist, (!hit.hit ? 0.5 : 0.65) * dLocal);
          cx = C[0] + moveDir.x * stepDist;
          cy = C[1] + moveDir.y * stepDist;
          cz = C[2] + moveDir.z * stepDist;
        }

        if (slicer.enabled && slicer.axis !== 3) {
          const checkDE = evalFractalDE64(
            fractalType,
            [cx, cy, cz],
            params,
            candIter,
            slicer
          );
          if (checkDE <= 0.0) {
            stepDist = dLocal > 0.0 ? Math.min(stepDist, 0.5 * dLocal) : 0.0;
            cx = C[0] + moveDir.x * stepDist;
            cy = C[1] + moveDir.y * stepDist;
            cz = C[2] + moveDir.z * stepDist;
            if (
              stepDist === 0.0 ||
              evalFractalDE64(fractalType, [cx, cy, cz], params, candIter, slicer) <= 0.0
            ) {
              cx = C[0];
              cy = C[1];
              cz = C[2];
              DNext = D;
            }
          }
        }

        return writeSyncedCamera(current, {
          position: [cx, cy, cz],
          rotation: cam.rotation,
          focusDist: DNext,
        });
      }

      // Zoom Out (rawDelta < 0): 1.35x recovery boost + clamped pivot + synchronized getMaxFocusDist clamp
      const deltaLog = Math.max(-0.55, rawDelta * 1.35);
      const dPivot = hit.hit ? Math.max(0.2 * D, Math.min(4.0 * D, hit.dist)) : D;
      const maxOutD = Math.max(D, getMaxFocusDist(fractalType));
      const unclampedDNext = D * Math.exp(-deltaLog);
      const DNext = Math.max(MIN_FOCUS_DIST, Math.min(maxOutD, unclampedDNext));

      let actualDeltaLog = deltaLog;
      if (unclampedDNext > maxOutD) {
        actualDeltaLog =
          D >= maxOutD * (1 - 1e-12) ? 0.0 : -Math.log(maxOutD / D);
      }

      const pullDist = dPivot * (Math.exp(-actualDeltaLog) - 1.0);
      const rawNextPos: Vec3Tuple = [
        C[0] - dRay.x * pullDist,
        C[1] - dRay.y * pullDist,
        C[2] - dRay.z * pullDist,
      ];
      if (
        !Number.isFinite(DNext) ||
        !Number.isFinite(rawNextPos[0]) ||
        !Number.isFinite(rawNextPos[1]) ||
        !Number.isFinite(rawNextPos[2])
      ) {
        return current;
      }

      const nextPos =
        DNext > D
          ? computeRecenteredPullback(
              fractalType,
              rawNextPos,
              D,
              DNext,
              cam.rotation,
              params,
              baseIterations,
              rawSlicer,
              zoomFocal
            )
          : rawNextPos;

      return writeSyncedCamera(current, {
        position: nextPos,
        rotation: cam.rotation,
        focusDist: DNext,
      });
    },
    [fractalType, getActiveFocalLength, screenToRay]
  );

  const applyDepthLockedPan = useCallback(
    (
      current: any,
      dx: number,
      dy: number,
      pointerX: number | undefined,
      pointerY: number | undefined,
      fallbackTarget?: EventTarget | null
    ) => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return current;
      const cam = readCameraState(current);
      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = current?.parameters ?? defaultConfig.parameters;
      const rawSlicer = current?.slicer ?? defaultConfig.slicer;
      const slicer = resolveSlicerForCamera(rawSlicer, cam);
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultSettledIterations;
      const rect = getViewportBounds(fallbackTarget);
      const panFocal = getCameraFocalLength(navModeRef.current, rect.width, rect.height);

      if (panDepthRef.current === null) {
        const basis = getCameraBasis(cam.rotation);
        const dRay = screenToRay(pointerX, pointerY, cam.rotation, false, fallbackTarget);
        const hit = probeRay64(
          fractalType,
          cam.position,
          [dRay.x, dRay.y, dRay.z],
          cam.focusDist,
          params,
          baseIterations,
          slicer,
          { focalLength: panFocal }
        );

        let zHit: number;
        if (hit.hit) {
          const dot =
            dRay.x * basis.forward.x + dRay.y * basis.forward.y + dRay.z * basis.forward.z;
          zHit = hit.dist * Math.max(0.1, dot);
        } else {
          const centerHit = probeRay64(
            fractalType,
            cam.position,
            [basis.forward.x, basis.forward.y, basis.forward.z],
            cam.focusDist,
            params,
            baseIterations,
            slicer,
            { focalLength: panFocal }
          );
          zHit = centerHit.hit ? centerHit.dist : cam.focusDist;
        }

        const worldScale = cam.focusDist / 5.0;
        const nearClip = (slicer.enabled ? 0.05 : 0.38) * worldScale;
        const minPanDepth = Math.max(nearClip, 0.15 * cam.focusDist);
        const maxPanDepth = 8.0 * cam.focusDist;
        panDepthRef.current = Math.max(minPanDepth, Math.min(maxPanDepth, zHit));
      }

      const Hcss = Math.max(1, rect.height);
      const stepPerPx = panDepthRef.current / (panFocal * Hcss);
      const { right, up } = getCameraBasis(cam.rotation);

      const candidatePos: Vec3Tuple = [
        cam.position[0] + right.x * (-dx * stepPerPx) + up.x * (dy * stepPerPx),
        cam.position[1] + right.y * (-dx * stepPerPx) + up.y * (dy * stepPerPx),
        cam.position[2] + right.z * (-dx * stepPerPx) + up.z * (dy * stepPerPx),
      ];
      const nextPos =
        slicer.enabled && slicer.axis === 3
          ? candidatePos
          : applyClearanceCushion(
              fractalType,
              cam.position,
              candidatePos,
              cam.focusDist,
              params,
              baseIterations,
              slicer,
              panFocal
            );

      return writeSyncedCamera(current, {
        position: nextPos,
        rotation: cam.rotation,
        focusDist: cam.focusDist,
      });
    },
    [fractalType, getViewportBounds, screenToRay]
  );

  const applyContextAwareOrbit = useCallback(
    (
      current: any,
      dx: number,
      dy: number,
      inputKind: 'mouse' | 'touch',
      fallbackTarget?: EventTarget | null,
      preResolvedSession?: OrbitSessionResult | null,
      forceStationaryLook = false
    ) => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return current;
      const cam = readCameraState(current);
      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = current?.parameters ?? defaultConfig.parameters;
      const rawSlicer = current?.slicer ?? defaultConfig.slicer;
      const slicer = resolveSlicerForCamera(rawSlicer, cam);
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultSettledIterations;

      const viewport = getViewportBounds(fallbackTarget);
      const lookFocal = getCameraFocalLength(navModeRef.current, viewport.width, viewport.height);

      let session = preResolvedSession ?? orbitSessionRef.current;
      if (!session) {
        session =
          navModeRef.current === 'fly' || (forceStationaryLook && wasInsideRef.current === true)
            ? createStaticLookSession(cam, Boolean(wasInsideRef.current))
            : resolveOrbitSession(fractalType, cam, params, baseIterations, slicer, lookFocal);
      }

      if (navModeRef.current === 'fly' || (session.isInside && forceStationaryLook)) {
        session = {
          ...session,
          mode: 'look',
          anchor: cam.position,
          pivotDist: 0,
          macroWeight: 0,
        };
      }

      orbitSessionRef.current = session;

      const sensitivity = computeOrbitSensitivity(
        session,
        viewport,
        inputKind,
        defaultConfig.rotSensitivityMultiplier,
        lookFocal
      );
      const lookSign = session.mode === 'look' || session.pivotDist <= 1e-30 ? -1 : 1;
      const nextRot = rotateCameraHorizonStabilized(
        cam.rotation,
        dx * lookSign,
        dy * lookSign,
        sensitivity,
        sessionUpSignRef.current
      );

      if (session.mode === 'look' || session.pivotDist <= 1e-30) {
        return writeSyncedCamera(current, {
          position: cam.position,
          rotation: nextRot,
          focusDist: cam.focusDist,
        });
      }

      let rawNextPos: Vec3Tuple;
      if (session.mode === 'cavity') {
        const prevFwd = getCameraBasis(cam.rotation).forward;
        const nextFwd = getCameraBasis(nextRot).forward;
        rawNextPos = [
          cam.position[0] + session.pivotDist * (prevFwd.x - nextFwd.x),
          cam.position[1] + session.pivotDist * (prevFwd.y - nextFwd.y),
          cam.position[2] + session.pivotDist * (prevFwd.z - nextFwd.z),
        ];
      } else {
        const anchor = session.anchor;
        const deltaQWorld = nextRot.clone().multiply(cam.rotation.clone().invert());
        const rel = new THREE.Vector3(
          cam.position[0] - anchor[0],
          cam.position[1] - anchor[1],
          cam.position[2] - anchor[2]
        ).applyQuaternion(deltaQWorld);

        rawNextPos = [
          anchor[0] + rel.x,
          anchor[1] + rel.y,
          anchor[2] + rel.z,
        ];
      }

      if (
        !Number.isFinite(rawNextPos[0]) ||
        !Number.isFinite(rawNextPos[1]) ||
        !Number.isFinite(rawNextPos[2])
      ) {
        return current;
      }

      const nextPos =
        (session.mode === 'cavity' || session.mode === 'surface') && !(slicer.enabled && slicer.axis === 3)
          ? slideOrbitStepWithinClearance(
              fractalType,
              cam.position,
              rawNextPos,
              cam.focusDist,
              session.eyeClearance,
              params,
              baseIterations,
              slicer,
              lookFocal
            )
          : rawNextPos;

      const didWallSlide =
        (session.mode === 'cavity' || session.mode === 'surface') &&
        Math.hypot(
          nextPos[0] - rawNextPos[0],
          nextPos[1] - rawNextPos[1],
          nextPos[2] - rawNextPos[2]
        ) >
          1e-9 * Math.max(MIN_FOCUS_DIST, cam.focusDist);

      if (didWallSlide && session.mode === 'surface') {
        const nextFwd = getCameraBasis(nextRot).forward;
        orbitSessionRef.current = {
          ...session,
          anchor: [
            nextPos[0] + nextFwd.x * session.pivotDist,
            nextPos[1] + nextFwd.y * session.pivotDist,
            nextPos[2] + nextFwd.z * session.pivotDist,
          ],
        };
      }

      const synced = writeSyncedCamera(current, {
        position: nextPos,
        rotation: nextRot,
        focusDist: cam.focusDist,
      });
      return didWallSlide
        ? { ...synced, orbitWallSlideId: ((current?.orbitWallSlideId as number | undefined) ?? 0) + 1 }
        : synced;
    },
    [fractalType, getViewportBounds]
  );

  const executeDiveAt = useCallback(
    (clientX: number, clientY: number, targetEl?: EventTarget | null) => {
      const executeOnView = (viewObj: any) => {
        if (!viewObj) return null;
        const cam = readCameraState(viewObj);
        const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
        const params = viewObj?.parameters ?? defaultConfig.parameters;
        const slicer = viewObj?.slicer ?? defaultConfig.slicer;
        const baseIterations =
          adaptiveIterationsRef.current ?? defaultConfig.defaultSettledIterations;
        const diveFocal = getActiveFocalLength(targetEl);
        const dRay = screenToRay(clientX, clientY, cam.rotation, false, targetEl);
        const dive = computeDiveTarget(
          fractalType,
          cam,
          dRay,
          params,
          baseIterations,
          slicer,
          navModeRef.current === 'fly',
          diveFocal
        );
        if (!dive) return null;
        const postOrbit = resolveOrbitSession(
          fractalType,
          dive.cam,
          params,
          baseIterations,
          slicer,
          diveFocal
        );
        return { dive, isInside: postOrbit.isInside };
      };

      const curSnap = currentViewRef.current;
      if (curSnap) {
        const computed = executeOnView(curSnap);
        if (!computed) return;
        onBeforeDiveRef.current?.(curSnap);
        onStartTransitionRef.current?.();
        onReticleCueRef.current?.(clientX, clientY, computed.dive.kind);
        emitInteriorState(computed.isInside);
        orbitSessionRef.current = null;
        panDepthRef.current = null;
        lastActualMoveTimeRef.current = performance.now();
        setFractalViews((prev: any) => {
          const next = writeSyncedCamera(prev[fractalType], computed.dive.cam);
          if (next && typeof next === 'object') {
            ownViewsRef.current.add(next);
          }
          currentViewRef.current = next;
          return {
            ...prev,
            [fractalType]: next,
          };
        });
        return;
      }

      // Fallback when hook is invoked standalone without `currentView` prop
      let handled = false;
      setFractalViews((prev: any) => {
        const viewObj = prev[fractalType];
        const computed = executeOnView(viewObj);
        if (!computed) return prev;
        if (!handled) {
          handled = true;
          pendingDiveFxRef.current = {
            preSnap: viewObj,
            x: clientX,
            y: clientY,
            kind: computed.dive.kind,
            isInside: computed.isInside,
          };
        }
        const next = writeSyncedCamera(viewObj, computed.dive.cam);
        if (next && typeof next === 'object') {
          ownViewsRef.current.add(next);
        }
        currentViewRef.current = next;
        return {
          ...prev,
          [fractalType]: next,
        };
      });
      const flushPendingDiveFx = () => {
        const fx = pendingDiveFxRef.current;
        if (!fx) return false;
        pendingDiveFxRef.current = null;
        onBeforeDiveRef.current?.(fx.preSnap);
        onStartTransitionRef.current?.();
        onReticleCueRef.current?.(fx.x, fx.y, fx.kind);
        emitInteriorState(fx.isInside);
        orbitSessionRef.current = null;
        panDepthRef.current = null;
        lastActualMoveTimeRef.current = performance.now();
        return true;
      };
      if (!flushPendingDiveFx()) {
        queueMicrotask(flushPendingDiveFx);
      }
    },
    [emitInteriorState, fractalType, screenToRay, setFractalViews]
  );

  const handleTouchCancelRef = useRef<() => void>(() => {});

  const attachTouchGuards = useCallback(() => {
    if (cleanupTouchGuardsRef.current) return;
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onWindowBlur = () => handleTouchCancelRef.current();
      const onVisibilityChange = () => {
        if (document.hidden) handleTouchCancelRef.current();
      };
      window.addEventListener('blur', onWindowBlur);
      document.addEventListener('visibilitychange', onVisibilityChange);
      cleanupTouchGuardsRef.current = () => {
        window.removeEventListener('blur', onWindowBlur);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }
  }, []);

  const beginTouchSession = useCallback(
    (e: ReactTouchEvent, isFromTouchEnd: boolean) => {
      const now = performance.now();
      const prevGestureMode = gestureModeRef.current;
      const isFreshGesture =
        !isFromTouchEnd && lastTouchRef.current === null && maxTouchesInGestureRef.current === 0;
      if (isFreshGesture) {
        gestureHadMotionRef.current = false;
        gestureChangedPosOrFocusRef.current = false;
        cachedViewportBoundsRef.current = null;
      }
      lastTouchEventTimeRef.current = now;
      panDepthRef.current = null;
      orbitSessionRef.current = null;
      wasPanningRef.current = false;
      wasOrbitingRef.current = false;

      if (e.touches.length >= 1) {
        attachTouchGuards();
      }

      if (e.touches.length === 1) {
        if (currentViewRef.current) {
          const cam = readCameraState(currentViewRef.current);
          sessionUpSignRef.current = getCameraBasis(cam.rotation).up.y < 0 ? -1 : 1;
        } else {
          sessionUpSignRef.current = 1;
        }
        if (!isFromTouchEnd) {
          gestureWaypointCommittedRef.current = false;
          maxTouchesInGestureRef.current = 1;
          twoFingerTapRef.current = null;
          tapStartRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
            time: now,
          };
        } else {
          maxTouchesInGestureRef.current = Math.max(maxTouchesInGestureRef.current, 2);
          tapStartRef.current = null;
          if (prevGestureMode !== 0 || gestureHadMotionRef.current) {
            twoFingerTapRef.current = null;
          }
        }
        const pos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        lastTouchRef.current = pos;
        lastPointerPosRef.current = pos;
        getViewportBounds(e.currentTarget);
        startInteraction(1, true);
      } else if (e.touches.length === 2) {
        if (!isFromTouchEnd) {
          gestureWaypointCommittedRef.current = false;
        }
        maxTouchesInGestureRef.current = Math.max(maxTouchesInGestureRef.current, 2);
        tapStartRef.current = null;
        lastTapRef.current = null;
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        lastPinchDistRef.current = Math.max(1e-3, dist);
        pinchStartDistRef.current = dist;

        const avgX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const avgY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const mid = { x: avgX, y: avgY };
        lastTouchRef.current = mid;
        panStartMidpointRef.current = mid;
        lastPointerPosRef.current = mid;
        getViewportBounds(e.currentTarget);
        startInteraction(2, true);
        if (
          !isFromTouchEnd &&
          !gestureHadMotionRef.current &&
          maxTouchesInGestureRef.current === 2
        ) {
          twoFingerTapRef.current = {
            x0: e.touches[0].clientX,
            y0: e.touches[0].clientY,
            x1: e.touches[1].clientX,
            y1: e.touches[1].clientY,
            midX: avgX,
            midY: avgY,
            dist: Math.max(1, dist),
            time: now,
            moved: false,
          };
        } else {
          twoFingerTapRef.current = null;
        }
      } else if (e.touches.length > 2) {
        maxTouchesInGestureRef.current = e.touches.length;
        gestureHadMotionRef.current = true;
        tapStartRef.current = null;
        twoFingerTapRef.current = null;
      }
    },
    [attachTouchGuards, getViewportBounds, startInteraction]
  );

  /**
   * Handles touch start events.
   */
  const handleTouchStart = useCallback(
    (e: ReactTouchEvent) => {
      beginTouchSession(e, false);
    },
    [beginTouchSession]
  );

  /**
   * Handles touch move events.
   */
  const handleTouchMove = useCallback(
    (e: ReactTouchEvent) => {
      const now = performance.now();
      lastTouchEventTimeRef.current = now;

      if (e.touches.length === 1 && lastTouchRef.current) {
        if (twoFingerTapRef.current && !twoFingerTapRef.current.moved) {
          const t = twoFingerTapRef.current;
          const minShift = Math.min(
            Math.hypot(e.touches[0].clientX - t.x0, e.touches[0].clientY - t.y0),
            Math.hypot(e.touches[0].clientX - t.x1, e.touches[0].clientY - t.y1)
          );
          if (minShift > 14) {
            t.moved = true;
            gestureHadMotionRef.current = true;
          } else if (now - t.time <= 320) {
            // Suppress 1-finger orbit jitter while a staggered 2-finger tap is still completing
            return;
          }
        }
        if (now - lastViewUpdateRef.current < 16) return;
        lastViewUpdateRef.current = now;

        const touch = e.touches[0];
        const dx = touch.clientX - lastTouchRef.current.x;
        const dy = touch.clientY - lastTouchRef.current.y;
        lastPointerPosRef.current = { x: touch.clientX, y: touch.clientY };

        if (dx !== 0 || dy !== 0) {
          if (
            !tapStartRef.current ||
            Math.hypot(touch.clientX - tapStartRef.current.x, touch.clientY - tapStartRef.current.y) >
              8
          ) {
            gestureHadMotionRef.current = true;
          }
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
        }

        const preSession = resolveDragOrbitSession(false);
        const targetEl = e.currentTarget;
        wasOrbitingRef.current = true;
        applyFractalViewUpdate((current) =>
          applyContextAwareOrbit(
            current,
            dx,
            dy,
            'touch',
            targetEl,
            preSession
          )
        );

        lastTouchRef.current = { x: touch.clientX, y: touch.clientY };
      } else if (
        e.touches.length === 2 &&
        lastPinchDistRef.current !== null &&
        lastTouchRef.current
      ) {
        if (twoFingerTapRef.current && !twoFingerTapRef.current.moved) {
          const t = twoFingerTapRef.current;
          const d0 = Math.hypot(e.touches[0].clientX - t.x0, e.touches[0].clientY - t.y0);
          const d1 = Math.hypot(e.touches[1].clientX - t.x1, e.touches[1].clientY - t.y1);
          const curDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          if (d0 > 14 || d1 > 14 || Math.abs(curDist - t.dist) / t.dist > 0.06) {
            t.moved = true;
            gestureHadMotionRef.current = true;
          }
        }
        if (now - lastViewUpdateRef.current < 16) return;
        lastViewUpdateRef.current = now;

        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);

        const avgX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const avgY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        lastPointerPosRef.current = { x: avgX, y: avgY };

        const deltaZoom = Math.max(1e-3, dist) / Math.max(1e-3, lastPinchDistRef.current);
        const deltaX = avgX - lastTouchRef.current.x;
        const deltaY = avgY - lastTouchRef.current.y;

        if (gestureModeRef.current === 0) {
          const pinchDelta = Math.abs(dist - pinchStartDistRef.current);
          const panDeltaX = avgX - (panStartMidpointRef.current?.x ?? avgX);
          const panDeltaY = avgY - (panStartMidpointRef.current?.y ?? avgY);
          const panDist = Math.hypot(panDeltaX, panDeltaY);

          if (pinchDelta > PINCH_THRESHOLD && pinchDelta > panDist) {
            gestureModeRef.current = 1;
            gestureHadMotionRef.current = true;
            twoFingerTapRef.current = null;
          } else if (panDist > PAN_THRESHOLD && panDist > pinchDelta) {
            gestureModeRef.current = 2;
            gestureHadMotionRef.current = true;
            twoFingerTapRef.current = null;
            panDepthRef.current = null;
          }
        }

        if (gestureModeRef.current === 1) {
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
          const rawDelta = Math.max(
            -0.45,
            Math.min(0.45, Math.log(Math.max(0.01, deltaZoom)))
          );
          const targetEl = e.currentTarget;
          applyFractalViewUpdate((current) =>
            applyPowersOfTenZoom(current, rawDelta, avgX, avgY, false, targetEl)
          );
        } else if (gestureModeRef.current === 2) {
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
          const targetEl = e.currentTarget;
          applyFractalViewUpdate((current) =>
            applyDepthLockedPan(current, deltaX, deltaY, avgX, avgY, targetEl)
          );
        }

        if (gestureModeRef.current !== 0) {
          lastPinchDistRef.current = Math.max(1e-3, dist);
          lastTouchRef.current = { x: avgX, y: avgY };
        }
      }
    },
    [
      applyFractalViewUpdate,
      maybeCommitGestureWaypoint,
      resolveDragOrbitSession,
      applyContextAwareOrbit,
      applyPowersOfTenZoom,
      applyDepthLockedPan,
    ]
  );

  /**
   * Handles touch end events, detecting crisp single-finger double-taps to dive.
   */
  const handleTouchEnd = useCallback(
    (e: ReactTouchEvent) => {
      const now = performance.now();
      lastTouchEventTimeRef.current = now;
      if (e.touches.length === 0) {
        cleanupTouchGuardsRef.current?.();
        cleanupTouchGuardsRef.current = null;
        const tapStart = tapStartRef.current;
        const twoTap = twoFingerTapRef.current;
        const wasSingleTouch = maxTouchesInGestureRef.current === 1;
        const wasPureTwoTouch = maxTouchesInGestureRef.current === 2;
        const gestureMode = gestureModeRef.current;
        const wasMultiTouch =
          maxTouchesInGestureRef.current >= 2 || gestureMode !== 0;
        const shouldRefreshInterior =
          gestureChangedPosOrFocusRef.current &&
          (wasMultiTouch || wasOrbitingRef.current || wasPanningRef.current);
        resetGestureEndState();
        gestureModeRef.current = 0;
        gestureHadMotionRef.current = false;
        tapStartRef.current = null;
        twoFingerTapRef.current = null;
        maxTouchesInGestureRef.current = 0;

        if (
          wasPureTwoTouch &&
          gestureMode === 0 &&
          twoTap &&
          !twoTap.moved &&
          now - twoTap.time <= 320
        ) {
          lastTapRef.current = null;
          onSurfaceOneLevelRef.current?.(twoTap.midX, twoTap.midY);
          return;
        }

        if (shouldRefreshInterior && currentViewRef.current) {
          refreshInteriorFromView(currentViewRef.current);
        }

        if (wasSingleTouch && tapStart && now - tapStart.time < 220) {
          const changedTouch = e.changedTouches?.[0];
          const endX = changedTouch?.clientX ?? lastPointerPosRef.current?.x ?? tapStart.x;
          const endY = changedTouch?.clientY ?? lastPointerPosRef.current?.y ?? tapStart.y;
          const travel = Math.hypot(endX - tapStart.x, endY - tapStart.y);
          if (travel < 8) {
            const prevTap = lastTapRef.current;
            if (
              prevTap &&
              now - prevTap.time < 300 &&
              Math.hypot(endX - prevTap.x, endY - prevTap.y) < 24
            ) {
              lastTapRef.current = null;
              executeDiveAt(endX, endY, e.currentTarget);
            } else {
              lastTapRef.current = { x: endX, y: endY, time: now };
            }
            return;
          }
        }
        lastTapRef.current = null;
      } else {
        beginTouchSession(e, true);
      }
    },
    [beginTouchSession, executeDiveAt, refreshInteriorFromView, resetGestureEndState]
  );

  /**
   * Handles cancelled touch gestures without triggering dive or re-arming touches.
   */
  const handleTouchCancel = useCallback(() => {
    cleanupTouchGuardsRef.current?.();
    cleanupTouchGuardsRef.current = null;
    resetGestureEndState();
    gestureModeRef.current = 0;
    gestureHadMotionRef.current = false;
    tapStartRef.current = null;
    twoFingerTapRef.current = null;
    lastTapRef.current = null;
    maxTouchesInGestureRef.current = 0;
  }, [resetGestureEndState]);

  handleTouchCancelRef.current = handleTouchCancel;

  /**
   * Handles mouse up and mouse leave events.
   */
  const handleMouseUp = useCallback(() => {
    cleanupMouseGuardsRef.current?.();
    cleanupMouseGuardsRef.current = null;
    const shouldRefreshInterior =
      gestureChangedPosOrFocusRef.current &&
      (wasPanningRef.current || wasAltOrbitRef.current || wasOrbitingRef.current);
    isMouseDraggingRef.current = false;
    mouseDownPosRef.current = null;
    isRightClickPanRef.current = false;
    resetGestureEndState();
    if (shouldRefreshInterior && currentViewRef.current) {
      refreshInteriorFromView(currentViewRef.current);
    }
  }, [refreshInteriorFromView, resetGestureEndState]);

  const handleMouseUpRef = useRef(handleMouseUp);
  handleMouseUpRef.current = handleMouseUp;

  /**
   * Handles mouse down events (left-click to orbit / Shift-pan, right-click to pan, Alt-drag look-in-place).
   */
  const handleMouseDown = useCallback(
    (e: ReactMouseEvent) => {
      if (e.button !== undefined && e.button !== 0 && e.button !== 2) return;
      const isRightPan = e.button === 2;
      isRightClickPanRef.current = isRightPan;
      isMouseDraggingRef.current = true;
      panDepthRef.current = null;
      orbitSessionRef.current = null;
      gestureWaypointCommittedRef.current = false;
      wasPanningRef.current = isRightPan || Boolean(e.shiftKey);
      wasAltOrbitRef.current = Boolean(e.altKey) && !isRightPan && !e.shiftKey;
      wasOrbitingRef.current = false;
      gestureChangedPosOrFocusRef.current = false;
      cachedViewportBoundsRef.current = null;
      if (currentViewRef.current) {
        const cam = readCameraState(currentViewRef.current);
        sessionUpSignRef.current = getCameraBasis(cam.rotation).up.y < 0 ? -1 : 1;
      } else {
        sessionUpSignRef.current = 1;
      }
      const pos = { x: e.clientX, y: e.clientY };
      mouseDownPosRef.current = pos;
      mouseDragTravelRef.current = 0;
      lastTouchRef.current = pos;
      lastPointerPosRef.current = pos;
      getViewportBounds(e.currentTarget);
      startInteraction(1, true);

      cleanupMouseGuardsRef.current?.();
      if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        const onWindowMouseUp = () => handleMouseUpRef.current();
        const onWindowBlur = () => handleMouseUpRef.current();
        const onVisibilityChange = () => {
          if (document.hidden) handleMouseUpRef.current();
        };
        window.addEventListener('mouseup', onWindowMouseUp);
        window.addEventListener('blur', onWindowBlur);
        document.addEventListener('visibilitychange', onVisibilityChange);
        cleanupMouseGuardsRef.current = () => {
          window.removeEventListener('mouseup', onWindowMouseUp);
          window.removeEventListener('blur', onWindowBlur);
          document.removeEventListener('visibilitychange', onVisibilityChange);
        };
      }
    },
    [getViewportBounds, startInteraction]
  );

  /**
   * Handles mouse move events.
   */
  const handleMouseMove = useCallback(
    (e: ReactMouseEvent) => {
      if ((isInteractingRef.current || isMouseDraggingRef.current) && lastTouchRef.current && !('touches' in e)) {
        if (e.isTrusted && typeof e.buttons === 'number' && e.buttons === 0) {
          handleMouseUp();
          return;
        }
        if (mouseDownPosRef.current) {
          mouseDragTravelRef.current = Math.max(
            mouseDragTravelRef.current,
            Math.hypot(
              e.clientX - mouseDownPosRef.current.x,
              e.clientY - mouseDownPosRef.current.y
            )
          );
        }

        const now = performance.now();

        if (now - lastViewUpdateRef.current < 16) return;
        lastViewUpdateRef.current = now;

        const dx = e.clientX - lastTouchRef.current.x;
        const dy = e.clientY - lastTouchRef.current.y;
        const startPos = lastTouchRef.current;
        lastPointerPosRef.current = { x: e.clientX, y: e.clientY };

        const isPanning =
          Boolean(e.shiftKey) ||
          isRightClickPanRef.current ||
          (e.buttons !== undefined && (e.buttons & 2) !== 0);
        const isAltOrbit = Boolean(e.altKey) && !isPanning;

        if (isPanning !== wasPanningRef.current) {
          panDepthRef.current = null;
          orbitSessionRef.current = null;
          wasPanningRef.current = isPanning;
        }
        if (isAltOrbit !== wasAltOrbitRef.current) {
          orbitSessionRef.current = null;
          wasAltOrbitRef.current = isAltOrbit;
        }

        if (dx !== 0 || dy !== 0) {
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
        }

        const targetEl = e.currentTarget;
        const preSession = isPanning ? null : resolveDragOrbitSession(isAltOrbit);

        if (!isPanning) {
          wasOrbitingRef.current = true;
        }
        applyFractalViewUpdate((current) => {
          if (isPanning) {
            return applyDepthLockedPan(
              current,
              dx,
              dy,
              startPos.x,
              startPos.y,
              targetEl
            );
          }

          return applyContextAwareOrbit(
            current,
            dx,
            dy,
            'mouse',
            targetEl,
            preSession,
            isAltOrbit
          );
        });

        lastTouchRef.current = { x: e.clientX, y: e.clientY };
      }
    },
    [
      applyFractalViewUpdate,
      handleMouseUp,
      maybeCommitGestureWaypoint,
      resolveDragOrbitSession,
      applyDepthLockedPan,
      applyContextAwareOrbit,
    ]
  );

  const flushPendingWheelDelta = useCallback(() => {
    const rawPending = pendingWheelDeltaRef.current;
    const meta = pendingWheelMetaRef.current;
    pendingWheelDeltaRef.current = 0;
    pendingWheelMetaRef.current = null;
    if (!meta || !Number.isFinite(rawPending) || Math.abs(rawPending) < 1e-12) return;
    const rawDelta = Math.max(-0.45, Math.min(0.45, rawPending));
    const now = performance.now();
    lastViewUpdateRef.current = now;
    const prevMoveTime = lastActualMoveTimeRef.current;
    lastActualMoveTimeRef.current = now;
    maybeCommitGestureWaypoint(prevMoveTime, now);
    applyFractalViewUpdate((current) =>
      applyPowersOfTenZoom(
        current,
        rawDelta,
        meta.clientX,
        meta.clientY,
        meta.isSynthetic,
        meta.targetEl
      )
    );
  }, [applyFractalViewUpdate, applyPowersOfTenZoom, maybeCommitGestureWaypoint]);

  /**
   * Handles mouse wheel zoom events toward the current cursor ray.
   */
  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();

      let deltaPx = Number.isFinite(e.deltaY) ? e.deltaY : 0;
      if (e.deltaMode === 1) {
        deltaPx *= 16;
      } else if (e.deltaMode === 2) {
        deltaPx *= getViewportBounds(e.currentTarget).height || 800;
      }

      if (!Number.isFinite(deltaPx) || Math.abs(deltaPx) < 1e-9) {
        return;
      }

      const now = performance.now();
      isWheelActiveRef.current = true;
      getViewportBounds(e.currentTarget);

      startInteraction(2, false);

      const rawIncrement = -deltaPx * 0.001;
      if (Number.isFinite(rawIncrement)) {
        pendingWheelDeltaRef.current += rawIncrement;
      }

      const isSyntheticEvent = e.isTrusted === false;
      const clientX = (e as unknown as { clientX?: number }).clientX;
      const clientY = (e as unknown as { clientY?: number }).clientY;
      const targetEl = e.currentTarget;

      const hasExplicitPointer =
        typeof clientX === 'number' &&
        typeof clientY === 'number' &&
        Number.isFinite(clientX) &&
        Number.isFinite(clientY) &&
        !(clientX === 0 && clientY === 0 && isSyntheticEvent);

      if (hasExplicitPointer) {
        lastPointerPosRef.current = { x: clientX, y: clientY };
      }

      pendingWheelMetaRef.current = {
        clientX,
        clientY,
        isSynthetic: isSyntheticEvent,
        targetEl,
      };

      if (wheelTimeoutRef.current) {
        clearTimeout(wheelTimeoutRef.current);
      }

      wheelTimeoutRef.current = setTimeout(() => {
        wheelTimeoutRef.current = null;
        if (wheelFlushTimerRef.current) {
          clearTimeout(wheelFlushTimerRef.current);
          wheelFlushTimerRef.current = null;
        }
        flushPendingWheelDelta();
        lastViewUpdateRef.current = -Infinity;
        gestureWaypointCommittedRef.current = false;
        if (currentViewRef.current) {
          refreshInteriorFromView(currentViewRef.current);
        }
        if (!lastTouchRef.current) {
          isWheelActiveRef.current = false;
          cachedViewportBoundsRef.current = null;
          endInteraction();
        } else {
          isWheelActiveRef.current = false;
          setInteractionType(1);
        }
      }, 200);

      // Re-anchor orbit/pan depth if zooming mid-drag
      panDepthRef.current = null;
      orbitSessionRef.current = null;

      if (now - lastViewUpdateRef.current < 16) {
        if (wheelFlushTimerRef.current === null && Math.abs(pendingWheelDeltaRef.current) >= 1e-12) {
          wheelFlushTimerRef.current = setTimeout(() => {
            wheelFlushTimerRef.current = null;
            flushPendingWheelDelta();
          }, 16);
        }
        return;
      }

      if (wheelFlushTimerRef.current) {
        clearTimeout(wheelFlushTimerRef.current);
        wheelFlushTimerRef.current = null;
      }
      flushPendingWheelDelta();
    },
    [
      getViewportBounds,
      startInteraction,
      endInteraction,
      setInteractionType,
      flushPendingWheelDelta,
      refreshInteriorFromView,
    ]
  );

  /**
   * Handles mouse double-click dives (`Alt+Double-Click` to surface one level,
   * `Shift+Double-Click` to step inside behind the clicked region).
   */
  const handleDoubleClick = useCallback(
    (e: ReactMouseEvent) => {
      if (performance.now() - lastTouchEventTimeRef.current < 500) {
        return;
      }
      if (e.button !== undefined && e.button !== 0) return;
      if (mouseDragTravelRef.current >= 6) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
        onSurfaceOneLevelRef.current?.(e.clientX, e.clientY);
        return;
      }
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
      executeDiveAt(e.clientX, e.clientY, e.currentTarget);
    },
    [executeDiveAt]
  );

  useEffect(() => {
    return () => {
      if (wheelTimeoutRef.current) {
        clearTimeout(wheelTimeoutRef.current);
        wheelTimeoutRef.current = null;
      }
      if (wheelFlushTimerRef.current) {
        clearTimeout(wheelFlushTimerRef.current);
        wheelFlushTimerRef.current = null;
      }
      cleanupMouseGuardsRef.current?.();
      cleanupMouseGuardsRef.current = null;
      cleanupTouchGuardsRef.current?.();
      cleanupTouchGuardsRef.current = null;
    };
  }, []);

  return {
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleWheel,
    handleDoubleClick,
    screenToRay,
    lastActualMoveTimeRef,
  };
}
