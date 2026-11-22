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
  cameraToLegacy,
  computeDiveTarget,
  computeEyeIterFloat,
  evalFractalDE64,
  getCameraBasis,
  legacyToCamera,
  probeRay64,
  resolveOrbitSession,
} from '../utils/cpuFractalDE';

export interface InteractionProps {
  fractalType: number;
  isInteracting: boolean;
  isInside?: boolean;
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
  onReticleCue?: (x: number, y: number, kind: 'dive' | 'phase') => void;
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

/**
 * useFractalInteraction Hook.
 * Manages mouse, wheel, and multi-touch navigation using a CPU float64 DE probe:
 * - **Powers-of-Ten Pointer Zoom**: Wheel or 2-finger pinch advances toward/away from the
 *   probed pointer ray down to `MIN_FOCUS_DIST = 5e-13` (1e13x zoom) with synchronized limit
 *   clamping, grazing-wall checks, slicer safety cushion, and 1.35x zoom-out recovery.
 * - **Depth-Locked Panning**: 2-finger drag, right-click + drag, or `Shift` + drag locks cursor
 *   depth at gesture start so fractal motion tracks CSS pixels 1:1 at every magnification.
 * - **3-Regime Context-Aware Orbiting**: Auto-selects macro sculpture turntable (`[0,0,0]` or
 *   slicer offset), cursor/center surface anchor, or gimbal-free eye-centered look-around when enclosed.
 */
export function useFractalInteraction({
  fractalType,
  isInteracting,
  isInside,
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
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const panDepthRef = useRef<number | null>(null);
  const orbitSessionRef = useRef<OrbitSessionResult | null>(null);
  const wasInsideRef = useRef<boolean | null>(typeof isInside === 'boolean' ? isInside : null);
  const gestureWaypointCommittedRef = useRef<boolean>(false);
  const maxTouchesInGestureRef = useRef<number>(0);
  const tapStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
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
  const adaptiveIterationsRef = useRef<number | undefined>(adaptiveIterations);
  adaptiveIterationsRef.current = adaptiveIterations;

  const currentViewRef = useRef<any>(currentView);
  const prevPropViewRef = useRef<any>(currentView);
  if (currentView !== prevPropViewRef.current) {
    prevPropViewRef.current = currentView;
    currentViewRef.current = currentView;
  }
  const onGestureWaypointRef = useRef(onGestureWaypoint);
  onGestureWaypointRef.current = onGestureWaypoint;
  const onBeforeDiveRef = useRef(onBeforeDive);
  onBeforeDiveRef.current = onBeforeDive;
  const onStartTransitionRef = useRef(onStartTransition);
  onStartTransitionRef.current = onStartTransition;
  const onReticleCueRef = useRef(onReticleCue);
  onReticleCueRef.current = onReticleCue;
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

  const refreshInteriorFromView = useCallback(
    (viewObj: any) => {
      if (!viewObj) return;
      const cam = readCameraState(viewObj);
      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = viewObj?.parameters ?? defaultConfig.parameters;
      const slicer = viewObj?.slicer ?? defaultConfig.slicer;
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations;
      const session = resolveOrbitSession(fractalType, cam, params, baseIterations, slicer);
      emitInteriorState(session.isInside);
    },
    [emitInteriorState, fractalType]
  );

  const applyFractalViewUpdate = useCallback(
    (updaterFn: (cur: any) => any) => {
      setFractalViews((prev: any) => {
        const current = prev[fractalType];
        const next = updaterFn(current);
        if (next && next !== current) {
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

  useEffect(() => {
    orbitSessionRef.current = null;
    panDepthRef.current = null;
    wasInsideRef.current = null;
    gestureWaypointCommittedRef.current = false;
    lastTapRef.current = null;
  }, [fractalType, cameraJumpId]);

  const getViewportBounds = useCallback(
    (fallbackTarget?: EventTarget | null): ViewportBounds => {
      const containerRect = containerRef?.current?.getBoundingClientRect?.();
      if (containerRect && containerRect.width > 0 && containerRect.height > 0) {
        return {
          left: containerRect.left,
          top: containerRect.top,
          width: containerRect.width,
          height: containerRect.height,
          hasRealRect: true,
        };
      }
      const targetRect = (fallbackTarget as HTMLElement | null)?.getBoundingClientRect?.();
      if (targetRect && targetRect.width > 0 && targetRect.height > 0) {
        return {
          left: targetRect.left,
          top: targetRect.top,
          width: targetRect.width,
          height: targetRect.height,
          hasRealRect: true,
        };
      }
      const width =
        typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
      const height =
        typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720;
      return {
        left: 0,
        top: 0,
        width,
        height,
        hasRealRect: false,
      };
    },
    [containerRef]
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
      const unitRot = rotation.clone().normalize();
      return new THREE.Vector3(uvX, uvY, 1.5).normalize().applyQuaternion(unitRot).normalize();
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

  /**
   * Computes a normalized orientation quaternion after applying drag deltas, flipping horizontal
   * yaw sign when the camera up-vector is inverted.
   */
  const calculateRotation = useCallback(
    (currentRotation: THREE.Quaternion, dx: number, dy: number, sensitivity: number) => {
      const unitRot = currentRotation.clone().normalize();
      const upVector = new THREE.Vector3(0, 1, 0).applyQuaternion(unitRot);
      const horizontalDirection = upVector.y < 0 ? -1 : 1;

      const deltaRotX = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        dy * sensitivity
      );
      const deltaRotY = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        dx * sensitivity * horizontalDirection
      );

      return unitRot.multiply(deltaRotX).premultiply(deltaRotY).normalize();
    },
    []
  );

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
      const slicer = current?.slicer ?? defaultConfig.slicer;
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations;

      const D = cam.focusDist;
      const C = cam.position;
      const hit = probeRay64(fractalType, C, dRayTuple, D, params, baseIterations, slicer);
      const eyeIter = computeEyeIterFloat(
        fractalType,
        D,
        baseIterations,
        params?.param1 ?? defaultConfig.parameters.param1
      );
      const rawDEAtEye = evalFractalDE64(fractalType, C, params, eyeIter, slicer);
      const dLocal = slicer.enabled ? Math.max(0.0, rawDEAtEye) : Math.abs(rawDEAtEye);

      if (rawDelta > 0) {
        let dTarget: number;
        let zTarget: number;
        if (hit.hit) {
          dTarget = hit.dist;
          zTarget = Math.max(MIN_FOCUS_DIST, dTarget * cosRay);
        } else if (hit.exhausted) {
          dTarget = Math.min(hit.dist * 0.5, D);
          zTarget = Math.max(MIN_FOCUS_DIST, dTarget * cosRay);
        } else {
          const centerHit = probeRay64(
            fractalType,
            C,
            forwardTuple,
            D,
            params,
            baseIterations,
            slicer
          );
          const zPlane = centerHit.hit ? centerHit.dist : D;
          dTarget = zPlane / cosRay;
          zTarget = zPlane;
        }
        dTarget = Math.max(0.1 * D, Math.min(8.0 * D, dTarget));
        zTarget = Math.max(MIN_FOCUS_DIST, Math.min(8.0 * D, zTarget));

        const deltaLog =
          slicer.enabled && dLocal < 0.08 * D
            ? rawDelta * Math.max(0.15, Math.min(1.0, dLocal / Math.max(1e-30, 0.08 * D)))
            : rawDelta;

        const alphaAdapt = hit.hit ? Math.min(0.45, 1.5 * deltaLog) : 0.0;
        const ratio = Math.max(0.2, Math.min(5.0, zTarget / Math.max(MIN_FOCUS_DIST, D)));
        const adaptLog = Math.min(0.5 * deltaLog, alphaAdapt * Math.log(ratio));
        const unclampedDNext = D * Math.exp(adaptLog - deltaLog);

        let DNext = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, unclampedDNext));
        let actualDeltaLog = deltaLog;
        if (unclampedDNext < MIN_FOCUS_DIST) {
          if (D <= MIN_FOCUS_DIST * (1 + 1e-12)) {
            actualDeltaLog = 0.0;
            DNext = MIN_FOCUS_DIST;
          } else {
            const denom = Math.max(
              1e-12,
              Math.log(D / Math.max(1e-300, unclampedDNext))
            );
            const scaleFraction = Math.max(
              0.0,
              Math.min(1.0, Math.log(D / MIN_FOCUS_DIST) / denom)
            );
            actualDeltaLog = deltaLog * scaleFraction;
          }
        }

        const candIter = computeEyeIterFloat(
          fractalType,
          DNext,
          baseIterations,
          params?.param1 ?? defaultConfig.parameters.param1
        );

        let stepDist = dTarget * (1.0 - Math.exp(-actualDeltaLog));
        let cx = C[0] + dRay.x * stepDist;
        let cy = C[1] + dRay.y * stepDist;
        let cz = C[2] + dRay.z * stepDist;

        const deCand = evalFractalDE64(
          fractalType,
          [cx, cy, cz],
          params,
          candIter,
          slicer
        );

        if (
          rawDEAtEye > 0 &&
          ((!hit.hit && Math.abs(deCand) < 0.05 * D && dLocal > 0.05 * D) ||
            (Math.abs(deCand) < 0.06 * DNext && dLocal > 0.06 * DNext))
        ) {
          stepDist = Math.min(stepDist, (!hit.hit ? 0.5 : 0.65) * dLocal);
          cx = C[0] + dRay.x * stepDist;
          cy = C[1] + dRay.y * stepDist;
          cz = C[2] + dRay.z * stepDist;
        }

        if (slicer.enabled) {
          const checkDE = evalFractalDE64(
            fractalType,
            [cx, cy, cz],
            params,
            candIter,
            slicer
          );
          if (checkDE <= 0.0) {
            stepDist = dLocal > 0.0 ? Math.min(stepDist, 0.5 * dLocal) : 0.0;
            cx = C[0] + dRay.x * stepDist;
            cy = C[1] + dRay.y * stepDist;
            cz = C[2] + dRay.z * stepDist;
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

      // Zoom Out (rawDelta < 0): 1.35x recovery boost + clamped pivot + synchronized MAX_FOCUS_DIST clamp
      const deltaLog = Math.max(-0.55, rawDelta * 1.35);
      const dPivot = hit.hit ? Math.max(0.2 * D, Math.min(4.0 * D, hit.dist)) : D;
      const unclampedDNext = D * Math.exp(-deltaLog);
      const DNext = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, unclampedDNext));

      let actualDeltaLog = deltaLog;
      if (unclampedDNext > MAX_FOCUS_DIST) {
        actualDeltaLog =
          D >= MAX_FOCUS_DIST * (1 - 1e-12) ? 0.0 : -Math.log(MAX_FOCUS_DIST / D);
      }

      const pullDist = dPivot * (Math.exp(-actualDeltaLog) - 1.0);
      const nextPos: Vec3Tuple = [
        C[0] - dRay.x * pullDist,
        C[1] - dRay.y * pullDist,
        C[2] - dRay.z * pullDist,
      ];
      if (
        !Number.isFinite(DNext) ||
        !Number.isFinite(nextPos[0]) ||
        !Number.isFinite(nextPos[1]) ||
        !Number.isFinite(nextPos[2])
      ) {
        return current;
      }

      return writeSyncedCamera(current, {
        position: nextPos,
        rotation: cam.rotation,
        focusDist: DNext,
      });
    },
    [fractalType, screenToRay]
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
      const slicer = current?.slicer ?? defaultConfig.slicer;
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations;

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
          slicer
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
            slicer
          );
          zHit = centerHit.hit ? centerHit.dist : cam.focusDist;
        }

        const worldScale = cam.focusDist / 5.0;
        const nearClip = (slicer.enabled ? 0.05 : 0.38) * worldScale;
        const minPanDepth = Math.max(nearClip, 0.15 * cam.focusDist);
        const maxPanDepth = 8.0 * cam.focusDist;
        panDepthRef.current = Math.max(minPanDepth, Math.min(maxPanDepth, zHit));
      }

      const rect = getViewportBounds(fallbackTarget);
      const Hcss = Math.max(1, rect.height);
      const stepPerPx = panDepthRef.current / (1.5 * Hcss);
      const { right, up } = getCameraBasis(cam.rotation);

      const candidatePos: Vec3Tuple = [
        cam.position[0] + right.x * (-dx * stepPerPx) + up.x * (dy * stepPerPx),
        cam.position[1] + right.y * (-dx * stepPerPx) + up.y * (dy * stepPerPx),
        cam.position[2] + right.z * (-dx * stepPerPx) + up.z * (dy * stepPerPx),
      ];
      const nextPos = applyClearanceCushion(
        fractalType,
        cam.position,
        candidatePos,
        cam.focusDist,
        params,
        baseIterations,
        slicer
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
      sensitivity: number,
      fallbackTarget?: EventTarget | null,
      preResolvedSession?: OrbitSessionResult | null
    ) => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return current;
      const safeSens = Number.isFinite(sensitivity) ? sensitivity : 0.003;
      const cam = readCameraState(current);
      const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
      const params = current?.parameters ?? defaultConfig.parameters;
      const slicer = current?.slicer ?? defaultConfig.slicer;
      const baseIterations =
        adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations;

      const session =
        preResolvedSession ??
        orbitSessionRef.current ??
        resolveOrbitSession(fractalType, cam, params, baseIterations, slicer);
      orbitSessionRef.current = session;

      if (session.mode === 'look') {
        const rect = getViewportBounds(fallbackTarget);
        const lookSens =
          (1.0 / (1.5 * Math.max(300, rect.height))) *
          defaultConfig.rotSensitivityMultiplier;
        const unitRot = cam.rotation.clone().normalize();
        const qYawLocal = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          -dx * lookSens
        );
        const qPitchLocal = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(1, 0, 0),
          -dy * lookSens
        );
        const nextRot = unitRot.multiply(qYawLocal).multiply(qPitchLocal).normalize();

        return writeSyncedCamera(current, {
          position: cam.position,
          rotation: nextRot,
          focusDist: cam.focusDist,
        });
      }

      const anchor = session.anchor;
      const nextRot = calculateRotation(cam.rotation, dx, dy, safeSens);
      const deltaQWorld = nextRot.clone().multiply(cam.rotation.clone().invert());
      const rel = new THREE.Vector3(
        cam.position[0] - anchor[0],
        cam.position[1] - anchor[1],
        cam.position[2] - anchor[2]
      ).applyQuaternion(deltaQWorld);

      const nextPos: Vec3Tuple = [
        anchor[0] + rel.x,
        anchor[1] + rel.y,
        anchor[2] + rel.z,
      ];
      if (
        !Number.isFinite(nextPos[0]) ||
        !Number.isFinite(nextPos[1]) ||
        !Number.isFinite(nextPos[2])
      ) {
        return current;
      }

      return writeSyncedCamera(current, {
        position: nextPos,
        rotation: nextRot,
        focusDist: cam.focusDist,
      });
    },
    [calculateRotation, fractalType, getViewportBounds]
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
          adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations;
        const dRay = screenToRay(clientX, clientY, cam.rotation, false, targetEl);
        const dive = computeDiveTarget(
          fractalType,
          cam,
          dRay,
          params,
          baseIterations,
          slicer
        );
        if (!dive) return null;
        const postOrbit = resolveOrbitSession(
          fractalType,
          dive.cam,
          params,
          baseIterations,
          slicer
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
        currentViewRef.current = next;
        return {
          ...prev,
          [fractalType]: next,
        };
      });
      if (pendingDiveFxRef.current) {
        const fx = pendingDiveFxRef.current;
        pendingDiveFxRef.current = null;
        onBeforeDiveRef.current?.(fx.preSnap);
        onStartTransitionRef.current?.();
        onReticleCueRef.current?.(fx.x, fx.y, fx.kind);
        emitInteriorState(fx.isInside);
        orbitSessionRef.current = null;
        panDepthRef.current = null;
        lastActualMoveTimeRef.current = performance.now();
      } else {
        queueMicrotask(() => {
          const fx = pendingDiveFxRef.current;
          if (!fx) return;
          pendingDiveFxRef.current = null;
          onBeforeDiveRef.current?.(fx.preSnap);
          onStartTransitionRef.current?.();
          onReticleCueRef.current?.(fx.x, fx.y, fx.kind);
          emitInteriorState(fx.isInside);
          orbitSessionRef.current = null;
          panDepthRef.current = null;
          lastActualMoveTimeRef.current = performance.now();
        });
      }
    },
    [emitInteriorState, fractalType, screenToRay, setFractalViews]
  );

  const beginTouchSession = useCallback(
    (e: ReactTouchEvent, isFromTouchEnd: boolean) => {
      const now = performance.now();
      lastTouchEventTimeRef.current = now;
      panDepthRef.current = null;
      orbitSessionRef.current = null;
      wasPanningRef.current = false;

      if (e.touches.length === 1) {
        if (!isFromTouchEnd) {
          gestureWaypointCommittedRef.current = false;
          maxTouchesInGestureRef.current = 1;
          tapStartRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
            time: now,
          };
        } else {
          maxTouchesInGestureRef.current = Math.max(maxTouchesInGestureRef.current, 2);
          tapStartRef.current = null;
        }
        startInteraction(1, true);
        const pos = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        lastTouchRef.current = pos;
        lastPointerPosRef.current = pos;
      } else if (e.touches.length === 2) {
        if (!isFromTouchEnd) {
          gestureWaypointCommittedRef.current = false;
        }
        maxTouchesInGestureRef.current = Math.max(maxTouchesInGestureRef.current, 2);
        tapStartRef.current = null;
        lastTapRef.current = null;
        startInteraction(2, true);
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
      } else if (e.touches.length > 2) {
        maxTouchesInGestureRef.current = e.touches.length;
        tapStartRef.current = null;
      }
    },
    [startInteraction]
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
        if (now - lastViewUpdateRef.current < 16) return;
        lastViewUpdateRef.current = now;

        const touch = e.touches[0];
        const dx = touch.clientX - lastTouchRef.current.x;
        const dy = touch.clientY - lastTouchRef.current.y;
        lastPointerPosRef.current = { x: touch.clientX, y: touch.clientY };

        if (dx !== 0 || dy !== 0) {
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
        }

        const targetEl = e.currentTarget;
        let preSession = orbitSessionRef.current;
        if (!preSession && currentViewRef.current) {
          const cur = currentViewRef.current;
          const cam = readCameraState(cur);
          const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
          preSession = resolveOrbitSession(
            fractalType,
            cam,
            cur?.parameters ?? defaultConfig.parameters,
            adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations,
            cur?.slicer ?? defaultConfig.slicer
          );
          orbitSessionRef.current = preSession;
          emitInteriorState(preSession.isInside);
        }

        applyFractalViewUpdate((current) => {
          const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
          const sensitivity = 0.011 * defaultConfig.rotSensitivityMultiplier;
          return applyContextAwareOrbit(
            current,
            dx,
            dy,
            sensitivity,
            targetEl,
            preSession
          );
        });

        lastTouchRef.current = { x: touch.clientX, y: touch.clientY };
      } else if (
        e.touches.length === 2 &&
        lastPinchDistRef.current !== null &&
        lastTouchRef.current
      ) {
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
          } else if (panDist > PAN_THRESHOLD && panDist > pinchDelta) {
            gestureModeRef.current = 2;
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
      fractalType,
      applyFractalViewUpdate,
      maybeCommitGestureWaypoint,
      emitInteriorState,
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
        if (wheelTimeoutRef.current) {
          clearTimeout(wheelTimeoutRef.current);
          wheelTimeoutRef.current = null;
        }
        const tapStart = tapStartRef.current;
        const wasSingleTouch = maxTouchesInGestureRef.current === 1;
        const wasMultiTouch =
          maxTouchesInGestureRef.current >= 2 || gestureModeRef.current !== 0;
        endInteraction();
        lastTouchRef.current = null;
        lastPinchDistRef.current = null;
        panDepthRef.current = null;
        orbitSessionRef.current = null;
        wasPanningRef.current = false;
        gestureModeRef.current = 0;
        gestureWaypointCommittedRef.current = false;
        tapStartRef.current = null;
        maxTouchesInGestureRef.current = 0;

        if (wasMultiTouch && currentViewRef.current) {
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
    [beginTouchSession, endInteraction, executeDiveAt, refreshInteriorFromView]
  );

  /**
   * Handles cancelled touch gestures without triggering dive or re-arming touches.
   */
  const handleTouchCancel = useCallback(() => {
    if (wheelTimeoutRef.current) {
      clearTimeout(wheelTimeoutRef.current);
      wheelTimeoutRef.current = null;
    }
    if (wheelFlushTimerRef.current) {
      clearTimeout(wheelFlushTimerRef.current);
      wheelFlushTimerRef.current = null;
    }
    pendingWheelDeltaRef.current = 0;
    pendingWheelMetaRef.current = null;
    endInteraction();
    lastTouchRef.current = null;
    lastPinchDistRef.current = null;
    panDepthRef.current = null;
    orbitSessionRef.current = null;
    wasPanningRef.current = false;
    gestureModeRef.current = 0;
    gestureWaypointCommittedRef.current = false;
    tapStartRef.current = null;
    lastTapRef.current = null;
    maxTouchesInGestureRef.current = 0;
  }, [endInteraction]);

  /**
   * Handles mouse up and mouse leave events.
   */
  const handleMouseUp = useCallback(() => {
    if (wheelTimeoutRef.current) {
      clearTimeout(wheelTimeoutRef.current);
      wheelTimeoutRef.current = null;
    }
    cleanupMouseGuardsRef.current?.();
    cleanupMouseGuardsRef.current = null;
    const wasPanning = wasPanningRef.current;
    isMouseDraggingRef.current = false;
    mouseDownPosRef.current = null;
    endInteraction();
    isRightClickPanRef.current = false;
    lastTouchRef.current = null;
    panDepthRef.current = null;
    orbitSessionRef.current = null;
    wasPanningRef.current = false;
    gestureWaypointCommittedRef.current = false;
    if (wasPanning && currentViewRef.current) {
      refreshInteriorFromView(currentViewRef.current);
    }
  }, [endInteraction, refreshInteriorFromView]);

  const handleMouseUpRef = useRef(handleMouseUp);
  handleMouseUpRef.current = handleMouseUp;

  /**
   * Handles mouse down events (left-click to orbit / Shift-pan, right-click to pan).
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
      startInteraction(1, true);
      const pos = { x: e.clientX, y: e.clientY };
      mouseDownPosRef.current = pos;
      mouseDragTravelRef.current = 0;
      lastTouchRef.current = pos;
      lastPointerPosRef.current = pos;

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
    [startInteraction]
  );

  /**
   * Handles mouse move events.
   */
  const handleMouseMove = useCallback(
    (e: ReactMouseEvent) => {
      if ((isInteracting || isMouseDraggingRef.current) && lastTouchRef.current && !('touches' in e)) {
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

        if (isPanning !== wasPanningRef.current) {
          panDepthRef.current = null;
          orbitSessionRef.current = null;
          wasPanningRef.current = isPanning;
        }

        if (dx !== 0 || dy !== 0) {
          const prevMoveTime = lastActualMoveTimeRef.current;
          lastActualMoveTimeRef.current = now;
          maybeCommitGestureWaypoint(prevMoveTime, now);
        }

        const targetEl = e.currentTarget;
        let preSession = orbitSessionRef.current;
        if (!isPanning && !preSession && currentViewRef.current) {
          const cur = currentViewRef.current;
          const cam = readCameraState(cur);
          const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];
          preSession = resolveOrbitSession(
            fractalType,
            cam,
            cur?.parameters ?? defaultConfig.parameters,
            adaptiveIterationsRef.current ?? defaultConfig.defaultInteractiveIterations,
            cur?.slicer ?? defaultConfig.slicer
          );
          orbitSessionRef.current = preSession;
          emitInteriorState(preSession.isInside);
        }

        applyFractalViewUpdate((current) => {
          const defaultConfig = FRACTAL_CONFIGS[fractalType.toString()];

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

          const sensitivity = 0.003 * defaultConfig.rotSensitivityMultiplier;
          return applyContextAwareOrbit(
            current,
            dx,
            dy,
            sensitivity,
            targetEl,
            preSession
          );
        });

        lastTouchRef.current = { x: e.clientX, y: e.clientY };
      }
    },
    [
      isInteracting,
      fractalType,
      applyFractalViewUpdate,
      handleMouseUp,
      maybeCommitGestureWaypoint,
      emitInteriorState,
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

      const now = performance.now();

      startInteraction(2, false);

      let deltaPx = Number.isFinite(e.deltaY) ? e.deltaY : 0;
      if (e.deltaMode === 1) {
        deltaPx *= 16;
      } else if (e.deltaMode === 2) {
        const viewportH =
          containerRef?.current?.clientHeight ||
          (typeof window !== 'undefined' ? window.innerHeight : 800) ||
          800;
        deltaPx *= viewportH;
      }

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
          endInteraction();
        } else {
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
      containerRef,
      startInteraction,
      endInteraction,
      setInteractionType,
      flushPendingWheelDelta,
      refreshInteriorFromView,
    ]
  );

  /**
   * Handles mouse double-click dives, skipping synthesized clicks, drags, or modifier chords.
   */
  const handleDoubleClick = useCallback(
    (e: ReactMouseEvent) => {
      if (performance.now() - lastTouchEventTimeRef.current < 500) {
        return;
      }
      if (e.button !== undefined && e.button !== 0) return;
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (mouseDragTravelRef.current >= 6) return;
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
