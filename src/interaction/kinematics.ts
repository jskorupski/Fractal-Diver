/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  computeEyeIterFloat,
  evalFractalDE64,
  getMaxFocusDist,
} from '../fractals/cpu';
import {
  applyPrecisionZoomCushion,
  getPrecisionMinFocusDist,
} from '../math/precision';
import { applyClearanceCushion } from '../camera/clearance';
import { computeDiveTarget, computeRecenteredPullback } from '../camera/navigation';
import {
  resolveOrbitSession as defaultResolveOrbitSession,
  rotateCameraHorizonStabilized,
  slideOrbitStepWithinClearance,
} from '../camera/orbit';
import { probeRay64 as defaultProbeRay64 } from '../camera/raymarch';
import { resolveSlicerForCamera } from '../camera/slicer';
import {
  type CameraState64,
  type DiveTargetResult,
  INSPECT_FOCAL_LENGTH,
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type OrbitSessionResult,
  type Vec3Tuple,
  getCameraBasis,
  readCameraState,
  writeSyncedCamera,
} from '../camera/state';

export interface ViewportBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  hasRealRect: boolean;
}

export interface InteractionDeDeps {
  probeRay64?: typeof defaultProbeRay64;
  resolveOrbitSession?: typeof defaultResolveOrbitSession;
}

/**
 * Creates a stationary 360-degree look-in-place orbit session around the camera eye.
 */
export function createStaticLookSession(
  cam: CameraState64,
  isInside: boolean,
): OrbitSessionResult {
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

/**
 * Computes FOV/parallax-normalized angular drag sensitivity from the active orbit regime.
 */
export function computeOrbitSensitivity(
  session: OrbitSessionResult,
  viewport: ViewportBounds,
  inputKind: 'mouse' | 'touch',
  rotSensMultiplier: number,
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  const safeH = Math.max(
    240,
    Math.min(4096, Number.isFinite(viewport.height) ? viewport.height : 720),
  );
  const safeW = Math.max(
    240,
    Math.min(4096, Number.isFinite(viewport.width) ? viewport.width : 1280),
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
          Math.min(1.5, Math.abs(session.pivotDist / nearDepth - 1.0)),
        );
  const sLocal = gTarget / (fPx * leverage);
  const wMacro = Math.max(0.0, Math.min(1.0, session.macroWeight));
  return (sLocal + (sMacro - sLocal) * wMacro) * rotSensMultiplier;
}

/**
 * Maps viewport CSS coordinates to a unit fractal-space ray matching the WGSL shader's
 * UV projection, falling back to `lastPointerPos` or viewport center on synthetic events.
 */
export function projectScreenToRay(
  clientX: number | undefined,
  clientY: number | undefined,
  viewport: ViewportBounds,
  rotation: THREE.Quaternion,
  focalLength: number,
  lastPointerPos: { x: number; y: number } | null = null,
  isSyntheticEvent = false,
): THREE.Vector3 {
  const isMissing =
    clientX === undefined ||
    clientY === undefined ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY);
  const isSyntheticOrigin =
    clientX === 0 && clientY === 0 && (!viewport.hasRealRect || isSyntheticEvent);

  let px: number;
  let py: number;
  if (isMissing || isSyntheticOrigin) {
    const fallback = lastPointerPos ?? {
      x: viewport.left + viewport.width * 0.5,
      y: viewport.top + viewport.height * 0.5,
    };
    px = fallback.x;
    py = fallback.y;
  } else {
    px = clientX;
    py = clientY;
  }

  const u = (px - viewport.left) / viewport.width;
  const v = 1.0 - (py - viewport.top) / viewport.height;
  const aspect = viewport.width / viewport.height;
  const uvX = (u - 0.5) * aspect;
  const uvY = v - 0.5;
  const unitRot = rotation.clone().normalize();
  return new THREE.Vector3(uvX, uvY, focalLength).normalize().applyQuaternion(unitRot).normalize();
}

export interface PowersOfTenZoomInput {
  current: any;
  fractalType: number;
  rawDelta: number;
  pointerX: number | undefined;
  pointerY: number | undefined;
  isSyntheticEvent: boolean;
  viewport: ViewportBounds;
  focalLength: number;
  lastPointerPos: { x: number; y: number } | null;
  adaptiveIterations?: number;
  deps?: InteractionDeDeps;
}

/**
 * Pure Powers-of-Ten pointer zoom step (wheel or 2-finger pinch) preserving zero
 * geometry-avoidance camera pushback and exact CPU-GPU precision/slicer parity.
 */
export function stepPowersOfTenZoom({
  current,
  fractalType,
  rawDelta,
  pointerX,
  pointerY,
  isSyntheticEvent,
  viewport,
  focalLength,
  lastPointerPos,
  adaptiveIterations,
  deps,
}: PowersOfTenZoomInput): any {
  if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 1e-12) return current;

  const probeRay = deps?.probeRay64 ?? defaultProbeRay64;
  const cam = readCameraState(current);
  const basis = getCameraBasis(cam.rotation);
  const dRay = projectScreenToRay(
    pointerX,
    pointerY,
    viewport,
    cam.rotation,
    focalLength,
    lastPointerPos,
    isSyntheticEvent,
  );
  const dRayTuple: Vec3Tuple = [dRay.x, dRay.y, dRay.z];
  const forwardTuple: Vec3Tuple = [basis.forward.x, basis.forward.y, basis.forward.z];
  const rayDotForward =
    dRay.x * basis.forward.x + dRay.y * basis.forward.y + dRay.z * basis.forward.z;
  const cosRay = Math.max(0.5, rayDotForward);

  const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
  const params = current?.parameters ?? def.defaults.parameters;
  const rawSlicer = current?.slicer ?? def.defaults.slicer;
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const baseIterations =
    adaptiveIterations ?? def.perfProfile.quality.defaultSettledIterations;

  const D = cam.focusDist;
  const C = cam.position;
  const hit = probeRay(fractalType, C, dRayTuple, D, params, baseIterations, slicer, {
    maxSteps: 160,
    focalLength,
  });
  const eyeIter = computeEyeIterFloat(
    fractalType,
    D,
    baseIterations,
    params?.param1 ?? def.defaults.parameters.param1,
    focalLength,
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
      const centerHit = probeRay(
        fractalType,
        C,
        forwardTuple,
        D,
        params,
        baseIterations,
        slicer,
        { maxSteps: 160, focalLength },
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
          const crossDir = new THREE.Vector3(ox, oy, focalLength)
            .normalize()
            .applyQuaternion(unitRot)
            .normalize();
          const crossHit = probeRay(
            fractalType,
            C,
            [crossDir.x, crossDir.y, crossDir.z],
            D,
            params,
            baseIterations,
            slicer,
            { focalLength },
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
          Math.log(D / Math.max(1e-300, unclampedDNext)),
        );
        const scaleFraction = Math.max(
          0.0,
          Math.min(1.0, Math.log(D / precisionMinD) / denom),
        );
        actualDeltaLog = deltaLog * scaleFraction;
      }
    }

    const candIter = computeEyeIterFloat(
      fractalType,
      DNext,
      baseIterations,
      params?.param1 ?? def.defaults.parameters.param1,
      focalLength,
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
      candSlicer,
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
        slicer,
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
          focalLength,
        )
      : rawNextPos;

  return writeSyncedCamera(current, {
    position: nextPos,
    rotation: cam.rotation,
    focusDist: DNext,
  });
}

export interface DepthLockedPanInput {
  current: any;
  fractalType: number;
  dx: number;
  dy: number;
  pointerX: number | undefined;
  pointerY: number | undefined;
  viewport: ViewportBounds;
  focalLength: number;
  panDepth: number | null;
  lastPointerPos: { x: number; y: number } | null;
  adaptiveIterations?: number;
  deps?: InteractionDeDeps;
}

/**
 * Pure 1:1 depth-locked camera-plane pan with Lipschitz clearance cushioning.
 */
export function stepDepthLockedPan({
  current,
  fractalType,
  dx,
  dy,
  pointerX,
  pointerY,
  viewport,
  focalLength,
  panDepth,
  lastPointerPos,
  adaptiveIterations,
  deps,
}: DepthLockedPanInput): { view: any; panDepth: number | null } {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { view: current, panDepth };
  }
  const probeRay = deps?.probeRay64 ?? defaultProbeRay64;
  const cam = readCameraState(current);
  const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
  const params = current?.parameters ?? def.defaults.parameters;
  const rawSlicer = current?.slicer ?? def.defaults.slicer;
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const baseIterations =
    adaptiveIterations ?? def.perfProfile.quality.defaultSettledIterations;

  let nextPanDepth = panDepth;
  if (nextPanDepth === null) {
    const basis = getCameraBasis(cam.rotation);
    const dRay = projectScreenToRay(
      pointerX,
      pointerY,
      viewport,
      cam.rotation,
      focalLength,
      lastPointerPos,
      false,
    );
    const hit = probeRay(
      fractalType,
      cam.position,
      [dRay.x, dRay.y, dRay.z],
      cam.focusDist,
      params,
      baseIterations,
      slicer,
      { focalLength },
    );

    let zHit: number;
    if (hit.hit) {
      const dot =
        dRay.x * basis.forward.x + dRay.y * basis.forward.y + dRay.z * basis.forward.z;
      zHit = hit.dist * Math.max(0.1, dot);
    } else {
      const centerHit = probeRay(
        fractalType,
        cam.position,
        [basis.forward.x, basis.forward.y, basis.forward.z],
        cam.focusDist,
        params,
        baseIterations,
        slicer,
        { focalLength },
      );
      zHit = centerHit.hit ? centerHit.dist : cam.focusDist;
    }

    const worldScale = cam.focusDist / 5.0;
    const nearClip = (slicer.enabled ? 0.05 : 0.38) * worldScale;
    const minPanDepth = Math.max(nearClip, 0.15 * cam.focusDist);
    const maxPanDepth = 8.0 * cam.focusDist;
    nextPanDepth = Math.max(minPanDepth, Math.min(maxPanDepth, zHit));
  }

  const Hcss = Math.max(1, viewport.height);
  const stepPerPx = nextPanDepth / (focalLength * Hcss);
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
          focalLength,
        );

  return {
    view: writeSyncedCamera(current, {
      position: nextPos,
      rotation: cam.rotation,
      focusDist: cam.focusDist,
    }),
    panDepth: nextPanDepth,
  };
}

export interface ContextAwareOrbitInput {
  current: any;
  fractalType: number;
  dx: number;
  dy: number;
  inputKind: 'mouse' | 'touch';
  viewport: ViewportBounds;
  focalLength: number;
  preResolvedSession?: OrbitSessionResult | null;
  orbitSession: OrbitSessionResult | null;
  navMode: 'inspect' | 'fly';
  wasInside: boolean | null;
  forceStationaryLook?: boolean;
  sessionUpSign: 1 | -1;
  adaptiveIterations?: number;
  deps?: InteractionDeDeps;
}

/**
 * Pure 4-regime orbit step (`turntable` / `surface` / `cavity` / `look`) with
 * horizon-stabilized yaw and $C^1$ clearance wall-glide.
 */
export function stepContextAwareOrbit({
  current,
  fractalType,
  dx,
  dy,
  inputKind,
  viewport,
  focalLength,
  preResolvedSession,
  orbitSession,
  navMode,
  wasInside,
  forceStationaryLook = false,
  sessionUpSign,
  adaptiveIterations,
  deps,
}: ContextAwareOrbitInput): {
  view: any;
  session: OrbitSessionResult | null;
  didWallSlide: boolean;
} {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { view: current, session: orbitSession, didWallSlide: false };
  }
  const resolveOrbit = deps?.resolveOrbitSession ?? defaultResolveOrbitSession;
  const cam = readCameraState(current);
  const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
  const params = current?.parameters ?? def.defaults.parameters;
  const rawSlicer = current?.slicer ?? def.defaults.slicer;
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const baseIterations =
    adaptiveIterations ?? def.perfProfile.quality.defaultSettledIterations;

  let session = preResolvedSession ?? orbitSession;
  if (!session) {
    session =
      navMode === 'fly' || (forceStationaryLook && wasInside === true)
        ? createStaticLookSession(cam, Boolean(wasInside))
        : resolveOrbit(fractalType, cam, params, baseIterations, slicer, focalLength);
  }

  if (navMode === 'fly' || (session.isInside && forceStationaryLook)) {
    session = {
      ...session,
      mode: 'look',
      anchor: cam.position,
      pivotDist: 0,
      macroWeight: 0,
    };
  }

  const sensitivity = computeOrbitSensitivity(
    session,
    viewport,
    inputKind,
    def.perfProfile.quality.rotSensitivityMultiplier,
    focalLength,
  );
  const lookSign = session.mode === 'look' || session.pivotDist <= 1e-30 ? -1 : 1;
  const nextRot = rotateCameraHorizonStabilized(
    cam.rotation,
    dx * lookSign,
    dy * lookSign,
    sensitivity,
    sessionUpSign,
  );

  if (session.mode === 'look' || session.pivotDist <= 1e-30) {
    return {
      view: writeSyncedCamera(current, {
        position: cam.position,
        rotation: nextRot,
        focusDist: cam.focusDist,
      }),
      session,
      didWallSlide: false,
    };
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
      cam.position[2] - anchor[2],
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
    return { view: current, session, didWallSlide: false };
  }

  const nextPos =
    (session.mode === 'cavity' || session.mode === 'surface') &&
    !(slicer.enabled && slicer.axis === 3)
      ? slideOrbitStepWithinClearance(
          fractalType,
          cam.position,
          rawNextPos,
          cam.focusDist,
          session.eyeClearance,
          params,
          baseIterations,
          slicer,
          focalLength,
        )
      : rawNextPos;

  const didWallSlide =
    (session.mode === 'cavity' || session.mode === 'surface') &&
    Math.hypot(
      nextPos[0] - rawNextPos[0],
      nextPos[1] - rawNextPos[1],
      nextPos[2] - rawNextPos[2],
    ) >
      1e-9 * Math.max(MIN_FOCUS_DIST, cam.focusDist);

  let nextSession = session;
  if (didWallSlide && session.mode === 'surface') {
    const nextFwd = getCameraBasis(nextRot).forward;
    nextSession = {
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
  return {
    view: didWallSlide
      ? { ...synced, orbitWallSlideId: ((current?.orbitWallSlideId as number | undefined) ?? 0) + 1 }
      : synced,
    session: nextSession,
    didWallSlide,
  };
}

export interface DiveWithInteriorInput {
  viewObj: any;
  fractalType: number;
  clientX: number;
  clientY: number;
  viewport: ViewportBounds;
  focalLength: number;
  lastPointerPos: { x: number; y: number } | null;
  navMode: 'inspect' | 'fly';
  adaptiveIterations?: number;
  deps?: InteractionDeDeps;
}

/**
 * Computes a dive/phase target along screen coordinates and resolves the post-dive interior state.
 */
export function resolveDiveWithInterior({
  viewObj,
  fractalType,
  clientX,
  clientY,
  viewport,
  focalLength,
  lastPointerPos,
  navMode,
  adaptiveIterations,
  deps,
}: DiveWithInteriorInput): { dive: DiveTargetResult; isInside: boolean } | null {
  if (!viewObj) return null;
  const resolveOrbit = deps?.resolveOrbitSession ?? defaultResolveOrbitSession;
  const cam = readCameraState(viewObj);
  const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
  const params = viewObj?.parameters ?? def.defaults.parameters;
  const slicer = viewObj?.slicer ?? def.defaults.slicer;
  const baseIterations =
    adaptiveIterations ?? def.perfProfile.quality.defaultSettledIterations;
  const dRay = projectScreenToRay(
    clientX,
    clientY,
    viewport,
    cam.rotation,
    focalLength,
    lastPointerPos,
    false,
  );
  const dive = computeDiveTarget(
    fractalType,
    cam,
    dRay,
    params,
    baseIterations,
    slicer,
    navMode === 'fly',
    focalLength,
  );
  if (!dive) return null;
  const postOrbit = resolveOrbit(
    fractalType,
    dive.cam,
    params,
    baseIterations,
    slicer,
    focalLength,
  );
  return { dive, isInside: postOrbit.isInside };
}
