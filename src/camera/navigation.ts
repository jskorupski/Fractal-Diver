/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  computeCpuIterAtLocal,
  computeEyeIterFloat,
  evalFractalDE64,
  getFractalBoundRadius,
  getHomeFocusDist,
  getMaxFocusDist,
  isFiniteFractal,
} from '../fractals/cpu';
import { getPrecisionMinFocusDist, getUlpFloor } from '../math/precision';
import { type InteriorCandidate, scanInteriorCavitiesAlongRay } from './cavity';
import {
  applyClearanceCushion,
  evalCameraClearance64,
  evalClearance64,
  evalSignedDEAtLocal,
  nudgeAlongClearance,
} from './clearance';
import { resolveOrbitSession } from './orbit';
import { probeRay64 } from './raymarch';
import {
  getMacroOrigin,
  getViewPeelDepthMultiplier,
  resolveSlicerForCamera,
} from './slicer';
import {
  type CameraState64,
  DEFAULT_SLICER,
  type DiveTargetResult,
  type FitEscapeResult,
  type FlyStepOptions,
  type FlyStepResult,
  type FractalProbeParams,
  INSPECT_FOCAL_LENGTH,
  MIN_FOCUS_DIST,
  type SlicerProbeConfig,
  type StepInsideOptions,
  type StepInsideResult,
  type Vec3Like,
  type Vec3Tuple,
  clampFocusDist,
  getCameraBasis,
  getCameraForward,
  normalizeQuaternion,
  toFiniteVec3Tuple,
  toVec3Tuple,
} from './state';

/**
 * Computes a double-click / double-tap dive or thin-membrane phase-through target
 * along pointer ray `dRay` without changing camera orientation (zero holonomy roll drift).
 */
export function computeDiveTarget(
  type: number,
  cam: CameraState64,
  dRay: Vec3Like,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  allowPhase = true,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): DiveTargetResult | null {
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const [rawDx, rawDy, rawDz] = toVec3Tuple(dRay);
  const dirLen = Math.hypot(rawDx, rawDy, rawDz);
  if (!Number.isFinite(dirLen) || dirLen === 0) return null;
  const rx = rawDx / dirLen;
  const ry = rawDy / dirLen;
  const rz = rawDz / dirLen;

  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = [cam.position[0], cam.position[1], cam.position[2]];
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  const ulpFloor = getUlpFloor(C);
  const worldScale = D / 5.0;
  const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
  const isTF72 = def?.capabilities.deepZoomRegime === 'TF72';

  const hit = probeRay64(type, C, [rx, ry, rz], D, params, baseIterations, slicer, {
    maxSteps: 288,
    focalLength,
  });

  // Open sky vs portal tunnel dive when close to geometry (and destination stays near structure)
  if (!hit.hit && !hit.exhausted) {
    const cClear = evalClearance64(type, C, D, params, baseIterations, slicer, 0.40, focalLength);
    if (cClear < 0.85 * D) {
      const DNext = clampFocusDist(D * 0.65);
      const step = 0.65 * D;
      const candPos: Vec3Tuple = [C[0] + rx * step, C[1] + ry * step, C[2] + rz * step];
      const candClear = evalCameraClearance64(
        type,
        candPos,
        unitRot,
        DNext,
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      );
      if (DNext < D * 0.99 && candClear > 0.04 * DNext && candClear < 0.85 * DNext) {
        return {
          cam: { position: candPos, rotation: unitRot, focusDist: DNext },
          kind: 'dive',
        };
      }
    }
    return null;
  }

  const hitDist = hit.dist;
  const pHit: Vec3Tuple = [C[0] + rx * hitDist, C[1] + ry * hitDist, C[2] + rz * hitDist];

  const allowPhaseThrough =
    allowPhase &&
    hitDist < 0.55 * D &&
    !slicer.enabled &&
    ulpFloor <= 0.03 * D &&
    !(isTF72 && D < 2e-12);

  if (allowPhaseThrough) {
    const p1 = params?.param1 ?? def?.defaults.parameters.param1 ?? 1.0;
    const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
    const startSigned = evalFractalDE64(type, C, params, eyeIter, slicer);

    let crossedWall = hit.hit;
    let bestClear = -1;
    let bestPos: Vec3Tuple | null = null;
    let prevClear = 0;
    let prevPosSample: Vec3Tuple | null = null;
    let prevWasValid = false;

    for (let k = 1; k <= 14; k++) {
      const tk = hitDist + k * 0.06 * D;
      const samplePos: Vec3Tuple = [C[0] + rx * tk, C[1] + ry * tk, C[2] + rz * tk];
      const tLocal = Math.max(0.25, tk / Math.max(1e-30, worldScale));
      const iterK = computeCpuIterAtLocal(type, D, baseIterations, p1, tLocal, focalLength);
      const signedK = evalFractalDE64(type, samplePos, params, iterK, slicer);
      const clearK = Math.abs(signedK);

      if (clearK < 0.02 * D || signedK * startSigned < 0) {
        crossedWall = true;
      }

      const validPostWall = crossedWall && clearK > 0.035 * D;
      if (prevWasValid && prevPosSample !== null && clearK < prevClear) {
        bestPos = prevPosSample;
        bestClear = prevClear;
        break;
      }
      if (validPostWall && clearK > bestClear) {
        bestClear = clearK;
        bestPos = samplePos;
      }
      prevWasValid = validPostWall;
      prevClear = clearK;
      prevPosSample = samplePos;
    }

    if (bestPos !== null && bestClear > 0.035 * D) {
      const targetClear = 0.10 * D;
      const refinedPos = nudgeAlongClearance(
        type,
        bestPos,
        D,
        params,
        baseIterations,
        slicer,
        (curC, gNorm) =>
          Math.min(targetClear - curC, (0.5 * (targetClear - curC)) / Math.max(1.0, gNorm)),
        targetClear,
        focalLength,
      );
      const DNext = clampFocusDist(D * 0.72);
      return {
        cam: { position: refinedPos, rotation: unitRot, focusDist: DNext },
        kind: 'phase',
      };
    }

    // Extended deep cavity scan behind thick shells (bounded to 3*D at deep zoom so we never teleport to macro)
    const homeD = getHomeFocusDist(type);
    const deepStart = hitDist + 0.84 * D;
    const deepSpan =
      D >= 0.08 * homeD ? Math.min(0.6 * homeD, Math.max(3.0 * D, 0.30 * homeD)) : 3.0 * D;
    const deepEnd = hitDist + deepSpan;
    if (deepEnd > deepStart) {
      const deepCand = scanInteriorCavitiesAlongRay(
        type,
        C,
        [rx, ry, rz],
        unitRot,
        D,
        deepStart,
        deepEnd,
        params,
        baseIterations,
        slicer,
        deepStart,
        focalLength,
      );
      if (deepCand) {
        return {
          cam: deepCand.cam,
          kind: 'phase',
          isInside: true,
        };
      }
    }

    // Solid-wall fallback when no interior cavity exists behind the surface
    const precisionMinD = getPrecisionMinFocusDist(type, pHit);
    const effectiveDiveMinD = Math.min(D, precisionMinD);
    const standoff = clampFocusDist(Math.max(effectiveDiveMinD, Math.min(D * 0.65, hitDist * 0.62)));
    const fallbackPos: Vec3Tuple = [
      pHit[0] - forward.x * standoff,
      pHit[1] - forward.y * standoff,
      pHit[2] - forward.z * standoff,
    ];
    if (
      standoff < D * 0.98 &&
      evalClearance64(type, fallbackPos, standoff, params, baseIterations, slicer, 0.40, focalLength) >=
        0.02 * standoff
    ) {
      return {
        cam: { position: fallbackPos, rotation: unitRot, focusDist: standoff },
        kind: 'dive',
      };
    }
    return null;
  }

  // Normal radial feature dive
  const precisionMinD = getPrecisionMinFocusDist(type, pHit);
  if (D <= precisionMinD * (1 + 1e-6)) {
    return null;
  }
  // Keep View Peel (`axis === 3`, non-inverted) cut plane pinned in world space during dive
  if (slicer.enabled && slicer.axis === 3 && !slicer.invert) {
    const DNext = clampFocusDist(Math.max(precisionMinD, D * 0.32));
    if (DNext >= D * 0.99) {
      return null;
    }
    const peelMult = getViewPeelDepthMultiplier(slicer.offset);
    const peelDelta = peelMult * (D - DNext);
    const rayFwd = rx * forward.x + ry * forward.y + rz * forward.z;
    const moveDirs: readonly Vec3Tuple[] =
      rayFwd > 0.25
        ? [
            [rx / rayFwd, ry / rayFwd, rz / rayFwd],
            [forward.x, forward.y, forward.z],
          ]
        : [[forward.x, forward.y, forward.z]];
    for (const [mx, my, mz] of moveDirs) {
      const pos: Vec3Tuple = [
        C[0] + mx * peelDelta,
        C[1] + my * peelDelta,
        C[2] + mz * peelDelta,
      ];
      if (
        evalCameraClearance64(
          type,
          pos,
          unitRot,
          DNext,
          params,
          baseIterations,
          rawSlicer,
          focalLength,
        ) >=
        0.02 * DNext
      ) {
        return { cam: { position: pos, rotation: unitRot, focusDist: DNext }, kind: 'dive' };
      }
    }
    return null;
  }
  const DNext = clampFocusDist(Math.max(precisionMinD, Math.min(D * 0.32, hitDist * 0.38)));
  for (const [dx, dy, dz] of [
    [forward.x, forward.y, forward.z],
    [rx, ry, rz],
  ] as const) {
    const pos: Vec3Tuple = [pHit[0] - dx * DNext, pHit[1] - dy * DNext, pHit[2] - dz * DNext];
    if (
      evalCameraClearance64(
        type,
        pos,
        unitRot,
        DNext,
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      ) >=
      0.02 * DNext
    ) {
      return { cam: { position: pos, rotation: unitRot, focusDist: DNext }, kind: 'dive' };
    }
  }
  return null;
}

/**
 * Finds the nearest enclosed, unclipped interior chamber along `dRay` (or its tight fan):
 * - When `slicer.enabled`: Slicer-as-Doorway enters behind the visible cross-section and
 *   flags `disableSlicer: true` so walls re-enclose cleanly.
 * - When already enclosed: hops forward into the next deeper chamber along gaze.
 * - When outside unsliced: punctures the outer crust into the first valid cavity.
 */
export function computeStepInsideTarget(
  type: number,
  cam: CameraState64,
  dRay: Vec3Like,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  options: StepInsideOptions = {},
): StepInsideResult | null {
  const [rawDx, rawDy, rawDz] = toVec3Tuple(dRay);
  const dirLen = Math.hypot(rawDx, rawDy, rawDz);
  if (!Number.isFinite(dirLen) || dirLen === 0) return null;
  const rx = rawDx / dirLen;
  const ry = rawDy / dirLen;
  const rz = rawDz / dirLen;

  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = [cam.position[0], cam.position[1], cam.position[2]];
  const unitRot = normalizeQuaternion(cam.rotation);
  const ulpFloor = getUlpFloor(C);
  const isTF72 =
    isValidFractalId(type) && getFractalDefinition(type).capabilities.deepZoomRegime === 'TF72';
  if (ulpFloor > 0.03 * D || (isTF72 && D < 2e-12)) {
    return null;
  }

  const focalLength = options.focalLength ?? cam.focalLength ?? INSPECT_FOCAL_LENGTH;
  const homeD = getHomeFocusDist(type);
  const unsliced: SlicerProbeConfig = { ...slicer, enabled: false };
  const curSession = resolveOrbitSession(
    type,
    cam,
    params,
    baseIterations,
    slicer,
    focalLength,
    { isInsideOnly: true },
  );

  const { right, up } = getCameraBasis(unitRot);
  const candidateRays: Vec3Tuple[] = [[rx, ry, rz]];
  for (const [ox, oy] of [
    [0.14, 0],
    [-0.14, 0],
    [0, 0.14],
    [0, -0.14],
  ] as const) {
    const vx = rx + right.x * ox + up.x * oy;
    const vy = ry + right.y * ox + up.y * oy;
    const vz = rz + right.z * ox + up.z * oy;
    const vLen = Math.hypot(vx, vy, vz);
    if (Number.isFinite(vLen) && vLen > 1e-12) {
      candidateRays.push([vx / vLen, vy / vLen, vz / vLen]);
    }
  }
  if (options.allowOriginFallback && isFiniteFractal(type) && !curSession.isInside) {
    const cLen = Math.hypot(C[0], C[1], C[2]);
    if (cLen > 1e-12) {
      candidateRays.push([-C[0] / cLen, -C[1] / cLen, -C[2] / cLen]);
    }
  }

  const substantialRayClear = Math.min(0.035 * homeD, 0.06 * D, 0.12);
  let bestFallback: InteriorCandidate | null = null;

  for (const r of candidateRays) {
    let tStart: number;
    let tEnd: number;
    let minAdvanceDist = 0;

    if (slicer.enabled) {
      // Case 1: Slicer-as-Doorway (supports both World X/Y/Z and camera-aligned View Peel)
      const resolvedSlicer = resolveSlicerForCamera(slicer, cam);
      const hitSliced = probeRay64(
        type,
        C,
        r,
        D,
        params,
        baseIterations,
        resolvedSlicer,
        { focalLength },
      );
      if (slicer.axis === 3 && resolvedSlicer.viewPlane) {
        const vp = resolvedSlicer.viewPlane;
        const dirFwd =
          r[0] * vp.forward[0] + r[1] * vp.forward[1] + r[2] * vp.forward[2];
        const tPlane = !slicer.invert && dirFwd > 1e-6 ? vp.depth / dirFwd : -1;
        if (tPlane > 0 && (!hitSliced.hit || tPlane <= hitSliced.dist)) {
          tStart = Math.max(0.05 * D, tPlane);
        } else if (hitSliced.hit) {
          tStart = hitSliced.dist + Math.min(0.02 * D, 0.015 * homeD);
        } else {
          tStart = 0.15 * D;
        }
      } else {
        const ax = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
        const planeCoord = Math.max(-2.0, Math.min(2.0, slicer.offset));
        const tPlane = Math.abs(r[ax]) > 1e-6 ? (planeCoord - C[ax]) / r[ax] : -1;
        if (tPlane > 0 && (!hitSliced.hit || tPlane <= hitSliced.dist)) {
          tStart = Math.max(0.05 * D, tPlane);
        } else if (hitSliced.hit) {
          tStart = hitSliced.dist + Math.min(0.02 * D, 0.015 * homeD);
        } else {
          tStart = 0.15 * D;
        }
      }
      tEnd = tStart + Math.min(1.25 * homeD, Math.max(3.5 * D, 0.55 * homeD));
      minAdvanceDist = tStart;
    } else if (curSession.isInside) {
      // Case 2: Room-to-Room Hop
      const curClear = evalClearance64(
        type,
        C,
        D,
        params,
        baseIterations,
        unsliced,
        0.40,
        focalLength,
      );
      const minAdvance = Math.max(0.25 * D, curClear * 1.4);
      const hitAhead = probeRay64(type, C, r, D, params, baseIterations, unsliced, {
        startLocal: 0.05,
        nearClipLocal: 0.05,
        focalLength,
      });
      if (hitAhead.hit) {
        tStart = Math.max(minAdvance, hitAhead.dist + Math.max(0.04 * D, 0.04 * hitAhead.dist));
        tEnd = tStart + Math.min(0.8 * homeD, Math.max(3.5 * D, 0.35 * homeD));
      } else {
        tStart = Math.max(0.65 * D, minAdvance);
        tEnd = tStart + Math.min(0.8 * homeD, Math.max(4.0 * D, 0.45 * homeD));
      }
      minAdvanceDist = Math.max(minAdvance, tStart);
    } else {
      // Case 3: Outside unsliced -> enter interior behind outer crust
      const hit = probeRay64(type, C, r, D, params, baseIterations, unsliced, { focalLength });
      if (hit.hit) {
        tStart = hit.dist + Math.max(ulpFloor * 8, Math.min(0.04 * D, 0.02 * homeD));
        tEnd = tStart + Math.min(1.2 * homeD, Math.max(3.0 * D, 0.55 * homeD));
      } else if (isFiniteFractal(type)) {
        const tOrigin = -(C[0] * r[0] + C[1] * r[1] + C[2] * r[2]);
        if (tOrigin <= 0) continue;
        tStart = Math.max(0.1 * D, tOrigin - 0.35 * homeD);
        tEnd = tOrigin + 0.35 * homeD;
      } else {
        tStart = 0.15 * D;
        tEnd = tStart + Math.max(3.0 * D, 1.5 * homeD);
      }
      minAdvanceDist = tStart;
    }

    const found = scanInteriorCavitiesAlongRay(
      type,
      C,
      r,
      unitRot,
      D,
      tStart,
      tEnd,
      params,
      baseIterations,
      unsliced,
      minAdvanceDist,
      focalLength,
    );
    if (!found) continue;

    if (!slicer.enabled && curSession.isInside) {
      const advDist = Math.hypot(
        found.cam.position[0] - C[0],
        found.cam.position[1] - C[1],
        found.cam.position[2] - C[2],
      );
      if (advDist <= 0.25 * D) continue;
    }

    const wellFramed = found.forwardHits >= 3 || (found.centerHit && found.forwardHits >= 2);
    if (wellFramed && found.clear >= substantialRayClear) {
      return {
        cam: found.cam,
        kind: 'phase',
        disableSlicer: slicer.enabled,
      };
    }

    if (
      !bestFallback ||
      (found.clear > bestFallback.clear && found.forwardHits >= bestFallback.forwardHits) ||
      (found.clear >= substantialRayClear && bestFallback.clear < substantialRayClear)
    ) {
      bestFallback = found;
    }
  }

  if (bestFallback) {
    return {
      cam: bestFallback.cam,
      kind: 'phase',
      disableSlicer: slicer.enabled,
    };
  }

  return null;
}

function computeVisualFlightScale(
  D: number,
  homeD: number,
  fwdOpen: number,
  travelOpen: number,
): number {
  if (D >= homeD) return D;
  let visualSpan = D;
  if (fwdOpen > 0 && travelOpen > 0) {
    visualSpan = Math.min(fwdOpen, travelOpen);
  } else if (travelOpen > 0) {
    visualSpan = travelOpen;
  } else if (fwdOpen > 0) {
    visualSpan = fwdOpen;
  }
  if (visualSpan <= D) return D;
  const maxScale = Math.min(homeD, D * 8.0);
  return Math.min(maxScale, D + (visualSpan - D) * 0.65);
}

/**
 * Unblocked free-flight translation along camera `forward` scaled to visible cavity depth
 * and `focusDist`, allowing desktop `W`/`S` and `ArrowUp`/`ArrowDown` users to fly smoothly
 * through walls while adapting `focusDist` cleanly to avoid near-clipping inside smaller cavities.
 */
export function computeFlyStep(
  type: number,
  cam: CameraState64,
  directionSign: 1 | -1,
  stepFraction: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: FlyStepOptions,
): FlyStepResult | null {
  if (!Number.isFinite(stepFraction) || stepFraction <= 0) {
    return null;
  }
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  const ulpFloor = getUlpFloor(C);
  const maxOut = getMaxFocusDist(type);
  const homeD = getHomeFocusDist(type);
  const isWorldSlice = Boolean(slicer.enabled && slicer.axis !== 3);
  const isViewPeel = Boolean(slicer.enabled && slicer.axis === 3);
  const skipInsideResolve = Boolean(options?.skipInsideResolve);
  const focalLength = options?.focalLength ?? cam.focalLength ?? INSPECT_FOCAL_LENGTH;

  const rawCurDE = evalSignedDEAtLocal(
    type,
    C,
    D,
    params,
    baseIterations,
    slicer,
    0.40,
    focalLength,
  );
  const curClear = slicer.enabled ? rawCurDE : Math.abs(rawCurDE);
  const curInside =
    options?.curInsideHint !== undefined
      ? options.curInsideHint
      : skipInsideResolve || !(directionSign > 0 && !isViewPeel)
        ? !slicer.enabled && rawCurDE < 0
        : resolveOrbitSession(
            type,
            { position: C, rotation: unitRot, focusDist: D },
            params,
            baseIterations,
            rawSlicer,
            focalLength,
            { isInsideOnly: true },
          ).isInside;

  let hitFwd: ReturnType<typeof probeRay64> | null = null;
  let hitTravel: ReturnType<typeof probeRay64> | null = null;
  if (!isViewPeel && (directionSign > 0 || D < homeD)) {
    hitFwd = probeRay64(
      type,
      C,
      [forward.x, forward.y, forward.z],
      D,
      params,
      baseIterations,
      slicer,
      { maxSteps: 144, focalLength },
    );
  }
  if (!isViewPeel) {
    hitTravel =
      directionSign > 0
        ? hitFwd
        : probeRay64(
            type,
            C,
            [-forward.x, -forward.y, -forward.z],
            D,
            params,
            baseIterations,
            slicer,
            { maxSteps: 144, focalLength },
          );
  }

  const fwdOpen = hitFwd && (hitFwd.hit || hitFwd.exhausted) ? hitFwd.dist : 0;
  const travelOpen = hitTravel && (hitTravel.hit || hitTravel.exhausted) ? hitTravel.dist : 0;
  const flightScale = isViewPeel ? D : computeVisualFlightScale(D, homeD, fwdOpen, travelOpen);
  const baseStep = Math.max(ulpFloor * 16, D * (isViewPeel ? stepFraction * 0.30 : stepFraction));
  let stepDist = Math.max(
    ulpFloor * 16,
    flightScale * (isViewPeel ? stepFraction * 0.30 : stepFraction),
  );

  if (!isViewPeel && hitTravel && (hitTravel.hit || hitTravel.exhausted)) {
    if (hitTravel.dist > 0.3 * D) {
      const approachCap = Math.max(Math.min(baseStep, 0.08 * D), hitTravel.dist * 0.45);
      stepDist = Math.min(stepDist, approachCap);
    } else if (directionSign > 0 && (curInside || curClear < 0.25 * D)) {
      stepDist = Math.min(stepDist, baseStep);
    }
  }

  let nextPos: Vec3Tuple = [
    C[0] + forward.x * (directionSign * stepDist),
    C[1] + forward.y * (directionSign * stepDist),
    C[2] + forward.z * (directionSign * stepDist),
  ];

  if (
    !Number.isFinite(nextPos[0]) ||
    !Number.isFinite(nextPos[1]) ||
    !Number.isFinite(nextPos[2])
  ) {
    return null;
  }

  if (isFiniteFractal(type)) {
    const prevR = Math.hypot(C[0], C[1], C[2]);
    const nextR = Math.hypot(nextPos[0], nextPos[1], nextPos[2]);
    if (nextR > maxOut * 1.15 && nextR > prevR) {
      return null;
    }
  }

  // On world X/Y/Z slices, pass cleanly through thin ribs into open cavities behind them
  // instead of landing in solid rock where the sliced raymarcher does not render hollow shells.
  if (isWorldSlice && directionSign > 0) {
    const slicedClear = evalClearance64(
      type,
      nextPos,
      D,
      params,
      baseIterations,
      slicer,
      0.40,
      focalLength,
    );
    if (slicedClear <= 0.008 * D) {
      let pocketPos: Vec3Tuple | null = null;
      for (let k = 1; k <= 10; k++) {
        const probeStep = stepDist + (0.04 + 0.06 * k) * D;
        const cand: Vec3Tuple = [
          C[0] + forward.x * probeStep,
          C[1] + forward.y * probeStep,
          C[2] + forward.z * probeStep,
        ];
        if (
          evalClearance64(type, cand, D, params, baseIterations, slicer, 0.40, focalLength) >
          0.025 * D
        ) {
          pocketPos = cand;
          break;
        }
      }
      if (pocketPos) {
        nextPos = pocketPos;
      } else {
        const safeAdvance = curClear > 0.015 * D ? Math.min(stepDist, curClear * 0.45) : 0;
        if (safeAdvance <= ulpFloor * 4) return null;
        nextPos = [
          C[0] + forward.x * safeAdvance,
          C[1] + forward.y * safeAdvance,
          C[2] + forward.z * safeAdvance,
        ];
      }
    }
  }

  const nextSlicer = resolveSlicerForCamera(rawSlicer, {
    position: nextPos,
    rotation: unitRot,
    focusDist: D,
  });
  const rawCandDE = evalSignedDEAtLocal(
    type,
    nextPos,
    D,
    params,
    baseIterations,
    nextSlicer,
    0.40,
    focalLength,
  );
  const candClear = nextSlicer.enabled ? rawCandDE : Math.abs(rawCandDE);
  let DNext = D;
  const resolvePost = (focusD: number): boolean => {
    if (!skipInsideResolve) {
      return resolveOrbitSession(
        type,
        { position: nextPos, rotation: unitRot, focusDist: focusD },
        params,
        baseIterations,
        rawSlicer,
        focalLength,
        { isInsideOnly: true },
      ).isInside;
    }
    if (nextSlicer.enabled) return false;
    if (rawCandDE < -1e-5 * focusD) return true;
    const inBound =
      !isFiniteFractal(type) ||
      Math.hypot(nextPos[0], nextPos[1], nextPos[2]) < getFractalBoundRadius(type);
    return Boolean(curInside && inBound);
  };
  let postInside = resolvePost(DNext);

  const precisionMinD = Math.min(D, getPrecisionMinFocusDist(type, nextPos));
  const openFloor = Math.max(ulpFloor * 16, Math.min(0.03 * D, 0.0015 * homeD));
  const roomFloorD =
    D > 0.004 * homeD ? 0.004 * homeD : Math.max(precisionMinD, openFloor * 5.0);
  const nearClipThreat = 0.076 * D > 0.55 * candClear;
  const enteringTightPocket =
    directionSign > 0 &&
    postInside &&
    D > candClear * 5.2 &&
    travelOpen > 0 &&
    travelOpen < 0.85 * D;
  const backingIntoWall =
    directionSign < 0 && postInside && nearClipThreat && candClear < curClear;

  if (
    !isViewPeel &&
    candClear >= openFloor &&
    ((directionSign > 0 && (nearClipThreat || enteringTightPocket)) || backingIntoWall)
  ) {
    const shrinkFactor = Math.exp(-Math.min(0.33, stepFraction * 1.8));
    const adaptedD = clampFocusDist(
      Math.max(roomFloorD, D * shrinkFactor, Math.min(D, candClear * 5.0)),
    );
    if (adaptedD < D) {
      DNext = adaptedD;
      postInside = resolvePost(DNext);
    }
  } else if (!isViewPeel && D < homeD) {
    if (candClear > 0.28 * D) {
      const actualAdv =
        ((nextPos[0] - C[0]) * forward.x +
          (nextPos[1] - C[1]) * forward.y +
          (nextPos[2] - C[2]) * forward.z) *
        directionSign;
      const remainingTravel =
        hitTravel && !hitTravel.hit && !hitTravel.exhausted
          ? candClear * 2.5
          : travelOpen > actualAdv + 0.01 * D
            ? travelOpen - actualAdv
            : (() => {
                const nextTravel = probeRay64(
                  type,
                  nextPos,
                  [
                    forward.x * directionSign,
                    forward.y * directionSign,
                    forward.z * directionSign,
                  ],
                  D,
                  params,
                  baseIterations,
                  nextSlicer,
                  { maxSteps: 144, focalLength },
                );
                return nextTravel.hit || nextTravel.exhausted
                  ? nextTravel.dist
                  : candClear * 2.5;
              })();
      const visualOpen =
        fwdOpen > 0 ? Math.min(Math.max(remainingTravel, candClear), fwdOpen) : remainingTravel;
      const safeClearCap = candClear * 3.8;
      const targetOpenD = Math.min(
        homeD,
        safeClearCap,
        Math.max(safeClearCap * 0.65, visualOpen * 0.55),
      );
      if (targetOpenD > D * 1.01) {
        const growAlpha = Math.min(0.32, stepFraction * 1.1);
        const grownD = clampFocusDist(
          Math.min(homeD, D * Math.exp(growAlpha * Math.min(2.0, Math.log(targetOpenD / D)))),
        );
        if (grownD > D) {
          DNext = grownD;
          postInside = resolvePost(DNext);
        }
      }
    } else if (
      directionSign < 0 &&
      !postInside &&
      isFiniteFractal(type) &&
      Math.hypot(nextPos[0], nextPos[1], nextPos[2]) > D * 1.2
    ) {
      const grownD = clampFocusDist(Math.min(maxOut, D * 1.12));
      if (grownD !== D) {
        DNext = grownD;
        postInside = resolvePost(DNext);
      }
    }
  }

  return {
    cam: { position: nextPos, rotation: unitRot, focusDist: DNext },
    isInside: postInside,
  };
}

/**
 * Rotates camera orientation cleanly around its local view (+Z) axis (`Q` / `E` barrel roll)
 * while keeping position and focal scale untouched.
 */
export function computeRollStep(
  cam: CameraState64,
  directionSign: 1 | -1,
  angleRad = 0.12,
): CameraState64 {
  const unitRot = normalizeQuaternion(cam.rotation);
  const qRoll = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    directionSign * angleRad,
  );
  const nextRot = unitRot.multiply(qRoll).normalize();
  return {
    position: [cam.position[0], cam.position[1], cam.position[2]],
    rotation: nextRot,
    focusDist: clampFocusDist(cam.focusDist),
  };
}

/**
 * Step-size-independent progressive recentering during macro zoom-out / Surface pulls on finite
 * fractals, converging the look-center toward `[0,0,0]` across `[0.10 * homeD, 1.05 * homeD]`
 * and beyond while guarding camera clearance with `evalClearance64`.
 */
export function computeRecenteredPullback(
  type: number,
  rawPos: Vec3Tuple,
  prevFocusDist: number,
  nextFocusDist: number,
  rotation: THREE.Quaternion,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  if (
    !isFiniteFractal(type) ||
    !Number.isFinite(prevFocusDist) ||
    !Number.isFinite(nextFocusDist) ||
    prevFocusDist <= 0 ||
    nextFocusDist <= prevFocusDist
  ) {
    return rawPos;
  }

  const homeFocusDist = getHomeFocusDist(type);
  if (nextFocusDist <= 0.10 * homeFocusDist) {
    return rawPos;
  }

  const unitRot = normalizeQuaternion(rotation);
  const [fx, fy, fz] = getCameraForward(unitRot);
  const macroOrigin = getMacroOrigin(slicer);
  const lx = rawPos[0] + fx * nextFocusDist - macroOrigin[0];
  const ly = rawPos[1] + fy * nextFocusDist - macroOrigin[1];
  const lz = rawPos[2] + fz * nextFocusDist - macroOrigin[2];

  const logStart = Math.log(0.10 * homeFocusDist);
  const logEnd = Math.log(1.05 * homeFocusDist);
  const denom = Math.max(1e-6, logEnd - logStart);
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const t0 = clamp01((Math.log(Math.max(MIN_FOCUS_DIST, prevFocusDist)) - logStart) / denom);
  const t1 = clamp01((Math.log(Math.max(MIN_FOCUS_DIST, nextFocusDist)) - logStart) / denom);
  const extra =
    nextFocusDist > 1.05 * homeFocusDist
      ? Math.log(nextFocusDist / Math.max(prevFocusDist, 1.05 * homeFocusDist))
      : 0.0;
  const alpha = 1.0 - Math.exp(-4.5 * Math.max(0, t1 - t0) - 2.5 * Math.max(0, extra));
  if (!Number.isFinite(alpha) || alpha <= 1e-12) {
    return rawPos;
  }

  const keep = 1.0 - alpha;
  const candPos: Vec3Tuple = [
    macroOrigin[0] + lx * keep - fx * nextFocusDist,
    macroOrigin[1] + ly * keep - fy * nextFocusDist,
    macroOrigin[2] + lz * keep - fz * nextFocusDist,
  ];
  if (
    !Number.isFinite(candPos[0]) ||
    !Number.isFinite(candPos[1]) ||
    !Number.isFinite(candPos[2])
  ) {
    return rawPos;
  }

  const candClear = evalCameraClearance64(
    type,
    candPos,
    unitRot,
    nextFocusDist,
    params,
    baseIterations,
    slicer,
    focalLength,
  );
  const rawClear = evalCameraClearance64(
    type,
    rawPos,
    unitRot,
    nextFocusDist,
    params,
    baseIterations,
    slicer,
    focalLength,
  );
  return candClear >= 0.015 * nextFocusDist || candClear >= rawClear ? candPos : rawPos;
}

/**
 * Inverse of radial Dive: steps `focusDist` outward (~3.2x deeper -> shallower) while keeping
 * view angle (`unitRot`) zero-roll and smoothly recentering finite fractals back toward home.
 */
export function computeSurfaceTarget(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): CameraState64 | null {
  const D = clampFocusDist(cam.focusDist);
  const maxOutD = getMaxFocusDist(type);
  if (D >= maxOutD * (1 - 1e-6)) {
    return null;
  }

  const unitRot = normalizeQuaternion(cam.rotation);
  const [fx, fy, fz] = getCameraForward(unitRot);
  const homeD = getHomeFocusDist(type);
  const finite = isFiniteFractal(type);
  const C = cam.position;
  const macroOrigin = getMacroOrigin(slicer);
  const tryCentered = (targetD: number): CameraState64 | null => {
    const pos: Vec3Tuple = [
      macroOrigin[0] - fx * targetD,
      macroOrigin[1] - fy * targetD,
      macroOrigin[2] - fz * targetD,
    ];
    return evalCameraClearance64(
      type,
      pos,
      unitRot,
      targetD,
      params,
      baseIterations,
      slicer,
      focalLength,
    ) >=
      0.015 * targetD
      ? { position: pos, rotation: unitRot, focusDist: targetD }
      : null;
  };
  const stepPullback = (DNext: number): CameraState64 => {
    const rawPos: Vec3Tuple = [
      C[0] - fx * (DNext - D),
      C[1] - fy * (DNext - D),
      C[2] - fz * (DNext - D),
    ];
    const nextPos = computeRecenteredPullback(
      type,
      rawPos,
      D,
      DNext,
      unitRot,
      params,
      baseIterations,
      slicer,
      focalLength,
    );
    return { position: nextPos, rotation: unitRot, focusDist: DNext };
  };

  if (D < homeD * 0.98) {
    const stepD = D * 3.2;
    const DNext = Math.min(maxOutD, stepD >= homeD * 0.85 ? homeD : clampFocusDist(stepD));
    if (DNext === homeD && finite) {
      const centered = tryCentered(homeD);
      if (centered) return centered;
    }
    return stepPullback(DNext);
  }

  const lookOffsetMag = Math.hypot(
    C[0] + fx * D - macroOrigin[0],
    C[1] + fy * D - macroOrigin[1],
    C[2] + fz * D - macroOrigin[2],
  );
  if (finite && D <= homeD * 1.15 && lookOffsetMag > 0.15 * D) {
    const centered = tryCentered(Math.min(maxOutD, Math.max(homeD, D)));
    if (centered) return centered;
  }

  return stepPullback(Math.min(maxOutD, clampFocusDist(D * 2.0)));
}

function computePinnedViewPeelZoom(
  type: number,
  C: Vec3Tuple,
  unitRot: THREE.Quaternion,
  forward: THREE.Vector3,
  D: number,
  minD: number,
  offset: number,
  curClear: number,
  divisors: readonly number[],
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig,
  focalLength: number,
): CameraState64 | null {
  const peelMult = getViewPeelDepthMultiplier(offset);
  const peelBefore = peelMult * D;
  for (const div of divisors) {
    const DNext = clampFocusDist(Math.max(minD, D / div));
    if (DNext >= D * 0.99) continue;
    const step = Math.max(0, peelBefore - peelMult * DNext);
    const nextPos: Vec3Tuple = [
      C[0] + forward.x * step,
      C[1] + forward.y * step,
      C[2] + forward.z * step,
    ];
    const nextClear = evalCameraClearance64(
      type,
      nextPos,
      unitRot,
      DNext,
      params,
      baseIterations,
      rawSlicer,
      focalLength,
    );
    const minClear = Math.max(1e-4 * DNext, Math.min(0.004 * DNext, curClear * 0.4));
    if (nextClear >= minClear) {
      return { position: nextPos, rotation: unitRot, focusDist: DNext };
    }
  }
  return null;
}

/**
 * Symmetric inverse of `computeSurfaceTarget`: steps camera inward by a consistent visual
 * magnification (~3.2x closer to center geometry) along camera gaze while respecting wall
 * standoff and precision limits (never pierces walls or toggles the slicer).
 */
export function computeZoomInTarget(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): CameraState64 | null {
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { right, up, forward } = getCameraBasis(unitRot);
  const fwdTuple: Vec3Tuple = [forward.x, forward.y, forward.z];

  const eyeMinD = getPrecisionMinFocusDist(type, C);
  if (D <= eyeMinD * (1 + 1e-6)) {
    return null;
  }

  const curClear = evalClearance64(
    type,
    C,
    D,
    params,
    baseIterations,
    slicer,
    0.40,
    focalLength,
  );

  // Use a generous step budget for discrete single-ray zoom steps so conservative DEs
  // (Julia Set, Mandelbulb, Mandelbox, Apollonian) resolve real surface depth instead of
  // exhausting short and causing focusDist to decouple from visual distance.
  const hit = probeRay64(type, C, fwdTuple, D, params, baseIterations, slicer, {
    maxSteps: 288,
    focalLength,
  });

  if (hit.hit || hit.exhausted) {
    // When a ray still exhausts after 288 steps, hit.dist is verified open travel distance
    // toward the surface (never halve/cap it at D, which causes a runaway slowdown spiral).
    const targetDist = hit.dist;
    const pHit: Vec3Tuple = [
      C[0] + forward.x * targetDist,
      C[1] + forward.y * targetDist,
      C[2] + forward.z * targetDist,
    ];
    const pMinD = getPrecisionMinFocusDist(type, pHit);
    if (D <= pMinD * (1 + 1e-6)) {
      return null;
    }

    const divisors = [3.2, 2.2, 1.6, 1.25] as const;
    // Keep View Peel (`axis === 3`, non-inverted) cut plane pinned in world space while zooming in
    if (slicer.enabled && slicer.axis === 3 && !slicer.invert) {
      return computePinnedViewPeelZoom(
        type,
        C,
        unitRot,
        forward,
        D,
        pMinD,
        slicer.offset,
        curClear,
        divisors,
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      );
    }
    for (const div of divisors) {
      const lCand = Math.max(pMinD, targetDist / div);
      const step = Math.max(0, targetDist - lCand);
      // Keep focusDist synced to the post-step surface distance when closer than D,
      // while ensuring focusDist never increases if the gaze just opened onto a deeper wall.
      const DNext = clampFocusDist(Math.max(pMinD, Math.min(lCand, D * 0.92)));
      if (DNext >= D * 0.99 && step <= 1e-15 * Math.max(1.0, targetDist)) continue;

      const nextPos: Vec3Tuple = [
        C[0] + forward.x * step,
        C[1] + forward.y * step,
        C[2] + forward.z * step,
      ];

      const nextClear = evalCameraClearance64(
        type,
        nextPos,
        unitRot,
        DNext,
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      );
      // Since probeRay64 already verified open space along [C, pHit], guard only against
      // landing directly on a side wall while allowing conservative DEs (e.g., tight Julia
      // folds where DE underestimates Euclidean distance by 3x-8x) to zoom smoothly.
      const minClear = Math.max(
        1e-4 * DNext,
        Math.min(0.004 * Math.min(lCand, DNext), curClear * 0.4),
      );
      if (nextClear >= minClear) {
        return { position: nextPos, rotation: unitRot, focusDist: DNext };
      }
    }
    return null;
  }

  // Center ray missed (e.g., Menger/Sierpinski central tunnel or Julia spiral gap):
  // probe a tight 4-ray cross around screen center to lock onto surrounding corridor geometry.
  let bestCrossDist = Infinity;
  const crossOffset = 0.16;
  const cosCross = focalLength / Math.hypot(crossOffset, focalLength);
  for (const [ox, oy] of [
    [crossOffset, 0],
    [-crossOffset, 0],
    [0, crossOffset],
    [0, -crossOffset],
  ] as const) {
    const dirX = forward.x * focalLength + right.x * ox + up.x * oy;
    const dirY = forward.y * focalLength + right.y * ox + up.y * oy;
    const dirZ = forward.z * focalLength + right.z * ox + up.z * oy;
    const crossHit = probeRay64(type, C, [dirX, dirY, dirZ], D, params, baseIterations, slicer, {
      maxSteps: 160,
      focalLength,
    });
    if (crossHit.hit || crossHit.exhausted) {
      const projDist = crossHit.dist * cosCross;
      if (projDist < bestCrossDist) {
        bestCrossDist = projDist;
      }
    }
  }

  if (bestCrossDist < Infinity) {
    const crossDivisors = [2.8, 2.0, 1.5, 1.25] as const;
    if (slicer.enabled && slicer.axis === 3 && !slicer.invert) {
      return computePinnedViewPeelZoom(
        type,
        C,
        unitRot,
        forward,
        D,
        eyeMinD,
        slicer.offset,
        curClear,
        crossDivisors,
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      );
    }
    for (const div of crossDivisors) {
      const lCand = Math.max(eyeMinD, bestCrossDist / div);
      const step = Math.max(0, bestCrossDist - lCand);
      const DNext = clampFocusDist(Math.max(eyeMinD, Math.min(lCand, D * 0.92)));
      if (DNext >= D * 0.99 && step <= 1e-15 * Math.max(1.0, bestCrossDist)) continue;
      const candPos: Vec3Tuple = [
        C[0] + forward.x * step,
        C[1] + forward.y * step,
        C[2] + forward.z * step,
      ];
      if (
        evalCameraClearance64(
          type,
          candPos,
          unitRot,
          DNext,
          params,
          baseIterations,
          rawSlicer,
          focalLength,
        ) >=
        0.015 * DNext
      ) {
        return { position: candPos, rotation: unitRot, focusDist: DNext };
      }
    }
  }

  // Open sightline (e.g., looking past a rim): glide forward only when approaching nearby geometry
  if (curClear < 1.6 * D) {
    if (slicer.enabled && slicer.axis === 3 && !slicer.invert) {
      return computePinnedViewPeelZoom(
        type,
        C,
        unitRot,
        forward,
        D,
        eyeMinD,
        slicer.offset,
        curClear,
        [2.2],
        params,
        baseIterations,
        rawSlicer,
        focalLength,
      );
    }
    const DNext = clampFocusDist(Math.max(eyeMinD, D / 2.2));
    if (DNext >= D * 0.99) return null;
    const step = Math.min(0.55 * D, Math.max(0.10 * D, curClear * 0.65));
    const candPos: Vec3Tuple = [
      C[0] + forward.x * step,
      C[1] + forward.y * step,
      C[2] + forward.z * step,
    ];
    const candClear = evalCameraClearance64(
      type,
      candPos,
      unitRot,
      DNext,
      params,
      baseIterations,
      rawSlicer,
      focalLength,
    );
    if (candClear >= 0.02 * DNext && (candClear < curClear * 0.98 || candClear <= 0.25 * DNext)) {
      return { position: candPos, rotation: unitRot, focusDist: DNext };
    }
  }

  return null;
}

/**
 * Lateral strafe translation along camera `right` (`A`/`D` & `ArrowLeft`/`ArrowRight`),
 * completing `W`/`S` free-flight with visual-depth pacing and clearance-cushioned wall glide.
 */
export function computeStrafeStep(
  type: number,
  cam: CameraState64,
  directionSign: 1 | -1,
  stepFraction: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: FlyStepOptions,
): FlyStepResult | null {
  if (!Number.isFinite(stepFraction) || stepFraction <= 0) return null;
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { right, forward } = getCameraBasis(unitRot);
  const focalLength = options?.focalLength ?? cam.focalLength ?? INSPECT_FOCAL_LENGTH;
  const homeD = getHomeFocusDist(type);
  const isViewPeel = Boolean(slicer.enabled && slicer.axis === 3);
  const ulpFloor = getUlpFloor(C);
  const baseStep = Math.max(
    ulpFloor * 16,
    D * (isViewPeel ? stepFraction * 0.30 : stepFraction),
  );
  let stepDist = baseStep;
  if (!isViewPeel && D < homeD) {
    const hitFwd = probeRay64(
      type,
      C,
      [forward.x, forward.y, forward.z],
      D,
      params,
      baseIterations,
      slicer,
      { maxSteps: 120, focalLength },
    );
    const hitSide = probeRay64(
      type,
      C,
      [right.x * directionSign, right.y * directionSign, right.z * directionSign],
      D,
      params,
      baseIterations,
      slicer,
      { maxSteps: 96, focalLength },
    );
    const fwdOpen = hitFwd.hit || hitFwd.exhausted ? hitFwd.dist : 0;
    const sideOpen = hitSide.hit || hitSide.exhausted ? hitSide.dist : 0;
    const flightScale = computeVisualFlightScale(D, homeD, fwdOpen, sideOpen);
    stepDist = Math.max(ulpFloor * 16, flightScale * stepFraction);
    if ((hitSide.hit || hitSide.exhausted) && hitSide.dist > 0.3 * D) {
      stepDist = Math.min(stepDist, Math.max(baseStep, hitSide.dist * 0.45));
    }
  }
  const rawPos: Vec3Tuple = [
    C[0] + right.x * (directionSign * stepDist),
    C[1] + right.y * (directionSign * stepDist),
    C[2] + right.z * (directionSign * stepDist),
  ];
  if (!Number.isFinite(rawPos[0]) || !Number.isFinite(rawPos[1]) || !Number.isFinite(rawPos[2])) {
    return null;
  }
  if (isFiniteFractal(type)) {
    const maxOut = getMaxFocusDist(type);
    const prevR = Math.hypot(C[0], C[1], C[2]);
    const nextR = Math.hypot(rawPos[0], rawPos[1], rawPos[2]);
    if (nextR > maxOut * 1.15 && nextR > prevR) return null;
  }
  const nextPos =
    slicer.enabled && slicer.axis === 3
      ? rawPos
      : applyClearanceCushion(type, C, rawPos, D, params, baseIterations, slicer, focalLength);
  const isInside = options?.skipInsideResolve
    ? (() => {
        const nextSlicer = resolveSlicerForCamera(rawSlicer, {
          position: nextPos,
          rotation: unitRot,
          focusDist: D,
        });
        if (nextSlicer.enabled) return false;
        if (options.curInsideHint !== undefined) return options.curInsideHint;
        return (
          evalSignedDEAtLocal(
            type,
            nextPos,
            D,
            params,
            baseIterations,
            nextSlicer,
            0.40,
            focalLength,
          ) <
          -1e-5 * D
        );
      })()
    : resolveOrbitSession(
        type,
        { position: nextPos, rotation: unitRot, focusDist: D },
        params,
        baseIterations,
        rawSlicer,
        focalLength,
        { isInsideOnly: true },
      ).isInside;
  return {
    cam: { position: nextPos, rotation: unitRot, focusDist: D },
    isInside,
  };
}

/**
 * Symmetric exit from an interior cavity (`Exit` / `Shift+I` / `O`) or Apollonian infinite lattice:
 * - Finite fractals (`0..4`): pulls cleanly out along `-forward` to the nearest unenclosed exterior
 *   vantage preserving viewing angle and sculpt parameters, falling back to centered home framing.
 * - Infinite Apollonian (`5`): restores the unobstructed default `Z = 0` cross-section cut view so
 *   users can always escape claustrophobic lattice pockets in one action (reversible via Undo).
 */
export function computeExitInteriorTarget(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): FitEscapeResult | null {
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  const homeD = getHomeFocusDist(type);

  if (!isFiniteFractal(type)) {
    const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
    const defaultSlicer: SlicerProbeConfig = def
      ? { ...def.defaults.slicer }
      : { enabled: true, axis: 2, offset: 0 };
    const defaultRot = def?.defaults.rotationTuple ?? ([0.5, 0.5, 0.5] as const);
    const useRot =
      forward.z > 0.25
        ? unitRot
        : new THREE.Quaternion()
            .setFromEuler(new THREE.Euler(defaultRot[0], defaultRot[1], defaultRot[2]))
            .normalize();
    const useFwd = getCameraBasis(useRot).forward;
    const macroOrigin = getMacroOrigin(defaultSlicer);
    const escapePos: Vec3Tuple = [
      macroOrigin[0] - useFwd.x * homeD,
      macroOrigin[1] - useFwd.y * homeD,
      macroOrigin[2] - useFwd.z * homeD,
    ];
    return {
      cam: { position: escapePos, rotation: useRot, focusDist: homeD },
      restoreSlicer: defaultSlicer,
    };
  }

  const macroOrigin = getMacroOrigin(slicer);
  const tryDists = [
    clampFocusDist(Math.min(homeD, D * 2.8)),
    clampFocusDist(Math.min(homeD, D * 6.5)),
    homeD,
  ];
  for (const candD of tryDists) {
    const rawPos: Vec3Tuple = [
      C[0] - forward.x * Math.max(0.25 * candD, candD - D),
      C[1] - forward.y * Math.max(0.25 * candD, candD - D),
      C[2] - forward.z * Math.max(0.25 * candD, candD - D),
    ];
    const candPos = computeRecenteredPullback(
      type,
      rawPos,
      D,
      candD,
      unitRot,
      params,
      baseIterations,
      slicer,
      focalLength,
    );
    const clear = evalClearance64(
      type,
      candPos,
      candD,
      params,
      baseIterations,
      slicer,
      0.40,
      focalLength,
    );
    const sess = resolveOrbitSession(
      type,
      { position: candPos, rotation: unitRot, focusDist: candD },
      params,
      baseIterations,
      slicer,
      focalLength,
      { isInsideOnly: true },
    );
    if (!sess.isInside && clear >= 0.02 * candD) {
      return { cam: { position: candPos, rotation: unitRot, focusDist: candD } };
    }
  }

  const homePos: Vec3Tuple = [
    macroOrigin[0] - forward.x * homeD,
    macroOrigin[1] - forward.y * homeD,
    macroOrigin[2] - forward.z * homeD,
  ];
  return { cam: { position: homePos, rotation: unitRot, focusDist: homeD } };
}

function buildUprightLookQuaternion(targetFwd: THREE.Vector3): THREE.Quaternion {
  const fwd = targetFwd.clone().normalize();
  const worldUp =
    Math.abs(fwd.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3().crossVectors(worldUp, fwd).normalize();
  const up = new THREE.Vector3().crossVectors(fwd, right).normalize();
  return new THREE.Quaternion()
    .setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd))
    .normalize();
}

/**
 * Pure-camera non-destructive `Fit` (`F` / `0`) framing escape hatch — NEVER toggles or mutates Slicer:
 * - Finite fractals (`0..4`): centers & frames the whole sculpture at `homeD` preserving angle, sculpt, and Slicer.
 * - Infinite Apollonian (`5`):
 *   - World `X/Y/Z` sliced: frames cleanly at `homeD` on the open side of the active cut plane.
 *   - `View` Peel or unsliced full lattice: returns cleanly to `homeD` at an open unobstructed pocket.
 */
export function computeFitEscapeTarget(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): FitEscapeResult | null {
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  const homeD = getHomeFocusDist(type);

  if (isFiniteFractal(type)) {
    const overview = computeOverviewTarget(type, cam, slicer);
    return overview ? { cam: overview } : null;
  }

  // Infinite Apollonian with active world X/Y/Z slice: frame open side of the user's active cut plane
  if (slicer.enabled && slicer.axis !== 3) {
    const ax = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
    const slicerSign = slicer.invert ? -1 : 1;
    const dotAxis = (ax === 0 ? forward.x : ax === 1 ? forward.y : forward.z) * slicerSign;
    const overview = computeOverviewTarget(type, cam, slicer);
    if (overview && dotAxis > 0.25) {
      const clear = evalClearance64(
        type,
        overview.position,
        overview.focusDist,
        params,
        baseIterations,
        slicer,
        0.40,
        focalLength,
      );
      if (clear >= 0.02 * overview.focusDist) {
        return { cam: overview };
      }
    }
    const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
    const defaultRot = def?.defaults.rotationTuple ?? ([0.5, 0.5, 0.5] as const);
    let useRot = unitRot;
    if (dotAxis <= 0.25) {
      if (ax === 2) {
        const defaultRotQuat = new THREE.Quaternion()
          .setFromEuler(new THREE.Euler(defaultRot[0], defaultRot[1], defaultRot[2]))
          .normalize();
        if (slicer.invert) {
          const defFwd = getCameraBasis(defaultRotQuat).forward;
          const invTarget = new THREE.Vector3(defFwd.x, defFwd.y, -defFwd.z).normalize();
          useRot = buildUprightLookQuaternion(invTarget);
        } else {
          useRot = defaultRotQuat;
        }
      } else {
        const targetDir = new THREE.Vector3(
          ax === 0 ? slicerSign : 0,
          ax === 1 ? slicerSign : 0,
          0,
        ).normalize();
        useRot = new THREE.Quaternion()
          .setFromUnitVectors(new THREE.Vector3(0, 0, 1), targetDir)
          .normalize();
      }
    }
    const useFwd = getCameraBasis(useRot).forward;
    const macroOrigin = getMacroOrigin(slicer);
    const framedPos: Vec3Tuple = [
      macroOrigin[0] - useFwd.x * homeD,
      macroOrigin[1] - useFwd.y * homeD,
      macroOrigin[2] - useFwd.z * homeD,
    ];
    if (Math.abs(D - homeD) <= 0.02 * homeD && dotAxis > 0.25) {
      const curClear = evalClearance64(
        type,
        C,
        D,
        params,
        baseIterations,
        slicer,
        0.40,
        focalLength,
      );
      if (curClear >= 0.02 * D) {
        return null;
      }
    }
    return { cam: { position: framedPos, rotation: useRot, focusDist: homeD } };
  }

  // Infinite Apollonian with View Peel (`axis === 3`): return cleanly to homeD keeping angle & View Peel;
  // inverted View Peel keeps solid near the camera so fall through to open-pocket search if blocked.
  if (slicer.enabled && slicer.axis === 3) {
    const overview = computeOverviewTarget(type, cam, slicer);
    if (!slicer.invert) {
      return overview ? { cam: overview } : null;
    }
    if (overview) {
      const ovClear = evalCameraClearance64(
        type,
        overview.position,
        overview.rotation,
        overview.focusDist,
        params,
        baseIterations,
        slicer,
        focalLength,
      );
      if (ovClear >= 0.04 * homeD) {
        return { cam: overview };
      }
    }
  }

  // Infinite Apollonian unsliced (or inverted View Peel) full lattice: return to homeD at an open unobstructed pocket without touching Slicer
  const curClear = evalCameraClearance64(
    type,
    C,
    unitRot,
    homeD,
    params,
    baseIterations,
    slicer,
    focalLength,
  );
  if (Math.abs(D - homeD) <= 0.02 * homeD && curClear >= 0.04 * homeD) {
    return null;
  }
  const pullbackPos: Vec3Tuple = [
    C[0] - forward.x * (homeD - D),
    C[1] - forward.y * (homeD - D),
    C[2] - forward.z * (homeD - D),
  ];
  const off = 0.25 * homeD;
  const candidates: Vec3Tuple[] = [
    pullbackPos,
    C,
    [C[0] + off, C[1], C[2]],
    [C[0] - off, C[1], C[2]],
    [C[0], C[1] + off, C[2]],
    [C[0], C[1] - off, C[2]],
    [C[0], C[1], C[2] + off],
    [C[0], C[1], C[2] - off],
    [C[0] + off, C[1] + off, C[2] + off],
    [C[0] - off, C[1] - off, C[2] - off],
    [C[0] + off, C[1] - off, C[2] + off],
    [C[0] - off, C[1] + off, C[2] - off],
    [C[0] + off, C[1] + off, C[2] - off],
    [C[0] - off, C[1] - off, C[2] + off],
    [C[0] + off, C[1] - off, C[2] - off],
    [C[0] - off, C[1] + off, C[2] + off],
  ];
  let bestPos = pullbackPos;
  let bestClear = -1;
  for (const cand of candidates) {
    const clear = evalCameraClearance64(
      type,
      cand,
      unitRot,
      homeD,
      params,
      baseIterations,
      slicer,
      focalLength,
    );
    if (clear >= 0.04 * homeD) {
      return { cam: { position: cand, rotation: unitRot, focusDist: homeD } };
    }
    if (clear > bestClear) {
      bestClear = clear;
      bestPos = cand;
    }
  }
  return { cam: { position: bestPos, rotation: unitRot, focusDist: homeD } };
}

/**
 * Surfaces directly to home magnification (`homeD`), preserving the current viewing angle (`unitRot`)
 * and centering finite fractals cleanly on `[0, 0, 0]` (or active slicer origin). Returns `null` when already at overview.
 */
export function computeOverviewTarget(
  type: number,
  cam: CameraState64,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
): CameraState64 | null {
  const D = clampFocusDist(cam.focusDist);
  const unitRot = normalizeQuaternion(cam.rotation);
  const [fx, fy, fz] = getCameraForward(unitRot);
  const homeD = getHomeFocusDist(type);
  const finite = isFiniteFractal(type);
  const macroOrigin = getMacroOrigin(slicer);

  const lx = cam.position[0] + fx * D;
  const ly = cam.position[1] + fy * D;
  const lz = cam.position[2] + fz * D;
  const lookDist = Math.hypot(
    lx - macroOrigin[0],
    ly - macroOrigin[1],
    lz - macroOrigin[2],
  );

  if (Math.abs(D - homeD) <= 0.02 * homeD && (!finite || lookDist <= 0.05 * homeD)) {
    return null;
  }

  if (finite) {
    return {
      position: [
        macroOrigin[0] - fx * homeD,
        macroOrigin[1] - fy * homeD,
        macroOrigin[2] - fz * homeD,
      ],
      rotation: unitRot,
      focusDist: homeD,
    };
  }

  return {
    position: [
      lx - fx * homeD,
      ly - fy * homeD,
      lz - fz * homeD,
    ],
    rotation: unitRot,
    focusDist: homeD,
  };
}
