/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  computeEyeIterFloat,
  evalFractalDE64,
  getHomeFocusDist,
} from '../fractals/cpu';
import { getUlpFloor, medianNumber, smoothstep01 } from '../math/precision';
import { computeClearanceGradient } from './clearance';
import { probeRay64 } from './raymarch';
import { getMacroOrigin, resolveSlicerForCamera } from './slicer';
import {
  CROSS_RAY_OFFSETS,
  type CameraState64,
  DEFAULT_SLICER,
  type FractalProbeParams,
  INSPECT_FOCAL_LENGTH,
  type OrbitSessionResult,
  type ProbeRayOptions,
  type SlicerProbeConfig,
  type Vec3Tuple,
  clampFocusDist,
  getCameraBasis,
  normalizeQuaternion,
} from './state';

export const DIAG_BASIS_SIGNS: readonly [number, number][] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

export function makeCardinalBasisDirs(
  right: THREE.Vector3,
  up: THREE.Vector3,
): readonly Vec3Tuple[] {
  return [
    [right.x, right.y, right.z],
    [-right.x, -right.y, -right.z],
    [up.x, up.y, up.z],
    [-up.x, -up.y, -up.z],
  ];
}

const FRAMING_INNER_OFFSETS: readonly [number, number][] = [
  [0.14, 0],
  [-0.14, 0],
  [0, 0.14],
  [0, -0.14],
];

const FRAMING_OUTER_OFFSETS: readonly [number, number][] = [
  [0.22, 0.18],
  [-0.22, 0.18],
  [0.22, -0.18],
  [-0.22, -0.18],
];

/**
 * Computes a horizon-stabilized, singularity-free camera orientation update for drag orbiting.
 * Uses world-Y yaw when upright and not looking near zenith (zero holonomy roll), and
 * smoothly blends toward camera-local up-axis yaw when rolled ~90 deg or looking straight up/down.
 */
export function rotateCameraHorizonStabilized(
  currentRotation: THREE.Quaternion,
  dx: number,
  dy: number,
  sensitivity: number,
  upSign: 1 | -1,
): THREE.Quaternion {
  const unitRot = normalizeQuaternion(currentRotation);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(sensitivity)) {
    return unitRot;
  }
  const { up, forward } = getCameraBasis(unitRot);
  const wUpright = smoothstep01((upSign * up.y - 0.20) / 0.30);
  const wZenith = 1.0 - smoothstep01((Math.abs(forward.y) - 0.82) / 0.14);
  const wWorld = wUpright * wZenith;

  const rawAxisX = (1.0 - wWorld) * up.x;
  const rawAxisY = wWorld * upSign + (1.0 - wWorld) * up.y;
  const rawAxisZ = (1.0 - wWorld) * up.z;
  const rawLen = Math.hypot(rawAxisX, rawAxisY, rawAxisZ);
  const yawAxis =
    rawLen > 1e-6
      ? new THREE.Vector3(rawAxisX / rawLen, rawAxisY / rawLen, rawAxisZ / rawLen)
      : up.clone();

  const deltaRotX = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    dy * sensitivity,
  );
  const deltaRotY = new THREE.Quaternion().setFromAxisAngle(yawAxis, dx * sensitivity);
  return unitRot.multiply(deltaRotX).premultiply(deltaRotY).normalize();
}

/**
 * Slides an orbital camera displacement smoothly along cavity or hole walls with a $C^1$ soft
 * wall-glide cushion and hard near-clip safety bisection so continuous 360-degree interior
 * drags never clip into geometry or snap back.
 */
export function slideOrbitStepWithinClearance(
  type: number,
  prevPos: Vec3Tuple,
  candidatePos: Vec3Tuple,
  focusDist: number,
  startClearance: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  const D = clampFocusDist(focusDist);
  const dCx = candidatePos[0] - prevPos[0];
  const dCy = candidatePos[1] - prevPos[1];
  const dCz = candidatePos[2] - prevPos[2];
  const stepLen = Math.hypot(dCx, dCy, dCz);
  if (!Number.isFinite(stepLen) || stepLen <= 1e-30) {
    return candidatePos;
  }

  const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
  const isTF72 = def?.capabilities.deepZoomRegime === 'TF72';
  const ulpFloor = getUlpFloor(candidatePos);
  if (ulpFloor > 0.03 * D || (isTF72 && D < 2e-12)) {
    return candidatePos;
  }

  const p1 = params?.param1 ?? def?.defaults.parameters.param1 ?? 1.0;
  const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
  const rawPrev = evalFractalDE64(type, prevPos, params, eyeIter, slicer);
  if (!Number.isFinite(rawPrev)) {
    return candidatePos;
  }
  const slicerEnabled = Boolean(slicer?.enabled);
  const isHollowShell = def?.capabilities.shellType === 'hollow-signed';
  const isHollowNeg = !slicerEnabled && isHollowShell && rawPrev < 0;
  const cCur = slicerEnabled ? rawPrev : Math.abs(rawPrev);
  const hardCap = (slicerEnabled ? 0.04 : isHollowNeg ? 0.042 : 0.105) * D;
  const softCap = (slicerEnabled ? 0.065 : isHollowNeg ? 0.065 : 0.145) * D;
  const minSoftStep = (slicerEnabled ? 0.012 : isHollowNeg ? 0.012 : 0.02) * D;
  const slackFloor = Math.min(cCur, (slicerEnabled ? 0.015 : isHollowNeg ? 0.032 : 0.082) * D);
  const rHard =
    cCur <= 0
      ? cCur
      : cCur <= hardCap
        ? Math.min(hardCap, Math.max(slackFloor, cCur - 0.003 * D))
        : hardCap;
  const cRef =
    Number.isFinite(startClearance) && startClearance > 0
      ? startClearance
      : Math.max(0, cCur);
  const rSoft = Math.min(
    softCap,
    Math.max(rHard + minSoftStep, Math.min(0.90 * cRef, rHard + minSoftStep * 1.5)),
  );

  const subSamples = Math.max(
    1,
    Math.min(8, Math.ceil(stepLen / Math.max(0.5 * Math.max(0, cCur), 0.04 * D))),
  );
  let fastSafe = true;
  for (let k = 1; k <= subSamples; k++) {
    const tk = k / subSamples;
    const pk: Vec3Tuple = [
      prevPos[0] + dCx * tk,
      prevPos[1] + dCy * tk,
      prevPos[2] + dCz * tk,
    ];
    const rawK = evalFractalDE64(type, pk, params, eyeIter, slicer);
    const clearK = slicerEnabled ? rawK : Math.abs(rawK);
    if (!Number.isFinite(clearK) || clearK < rSoft || (!slicerEnabled && rawPrev * rawK < 0)) {
      fastSafe = false;
      break;
    }
  }
  if (fastSafe) {
    return candidatePos;
  }

  const h = Math.max(ulpFloor, 0.015 * D);
  const [gx, gy, gz] = computeClearanceGradient(
    type,
    prevPos,
    D,
    params,
    baseIterations,
    slicer,
    h,
    0.40,
    focalLength,
  );
  const gNorm = Math.hypot(gx, gy, gz);
  let slideStep: Vec3Tuple = [dCx, dCy, dCz];
  let stepModified = false;
  if (Number.isFinite(gNorm) && gNorm > 1e-20) {
    const nx = gx / gNorm;
    const ny = gy / gNorm;
    const nz = gz / gNorm;
    const vn = dCx * nx + dCy * ny + dCz * nz;
    if (vn < 0) {
      const w = smoothstep01((cCur - rHard) / Math.max(1e-30, rSoft - rHard));
      const removeFrac = 1.0 - w;
      const biasPush = cCur <= hardCap ? stepLen * 0.05 : 0.0;
      slideStep = [
        dCx - removeFrac * vn * nx + biasPush * nx,
        dCy - removeFrac * vn * ny + biasPush * ny,
        dCz - removeFrac * vn * nz + biasPush * nz,
      ];
      stepModified = true;
    }
  }

  const slideLen = Math.hypot(slideStep[0], slideStep[1], slideStep[2]);
  if (!Number.isFinite(slideLen) || slideLen <= 1e-30) {
    return prevPos;
  }

  const isStepSafe = (t: number): boolean => {
    if (t <= 0) return true;
    const segSub = Math.max(
      1,
      Math.min(8, Math.ceil((t * slideLen) / Math.max(0.5 * Math.max(0, cCur), 0.04 * D))),
    );
    for (let k = 1; k <= segSub; k++) {
      const tk = (t * k) / segSub;
      const pk: Vec3Tuple = [
        prevPos[0] + slideStep[0] * tk,
        prevPos[1] + slideStep[1] * tk,
        prevPos[2] + slideStep[2] * tk,
      ];
      const rawK = evalFractalDE64(type, pk, params, eyeIter, slicer);
      const clearK = slicerEnabled ? rawK : Math.abs(rawK);
      if (!Number.isFinite(clearK) || clearK < rHard || (!slicerEnabled && rawPrev * rawK < 0)) {
        return false;
      }
    }
    return true;
  };

  if (isStepSafe(1.0)) {
    return stepModified
      ? [prevPos[0] + slideStep[0], prevPos[1] + slideStep[1], prevPos[2] + slideStep[2]]
      : candidatePos;
  }

  let lo = 0.0;
  let hi = 1.0;
  for (let i = 0; i < 5; i++) {
    const mid = 0.5 * (lo + hi);
    if (isStepSafe(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (lo <= 0) {
    return prevPos;
  }
  return [
    prevPos[0] + slideStep[0] * lo,
    prevPos[1] + slideStep[1] * lo,
    prevPos[2] + slideStep[2] * lo,
  ];
}

/**
 * Resolves a context-aware orbit session (macro turntable, hole-safe surface anchor,
 * clearance-bounded interior cavity orbit, or tight-crevice nodal look-around) from a
 * compact CPU geometry probe at drag start.
 */
export function resolveOrbitSession(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH,
): OrbitSessionResult {
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = [cam.position[0], cam.position[1], cam.position[2]];
  const unitRot = normalizeQuaternion(cam.rotation);
  const { right, up, forward } = getCameraBasis(unitRot);
  const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
  const p1 = params?.param1 ?? def?.defaults.parameters.param1 ?? 1.0;

  const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
  const rawDEAtEye = evalFractalDE64(type, C, params, eyeIter, slicer);
  const c0 = slicer.enabled ? Math.max(0.0, rawDEAtEye) : Math.abs(rawDEAtEye);
  const isHollowShell = def?.capabilities.shellType === 'hollow-signed';
  const insideHollowShell = !slicer.enabled && isHollowShell && rawDEAtEye < -1e-5 * D;

  const forwardTuple: Vec3Tuple = [forward.x, forward.y, forward.z];
  const centerHit = probeRay64(type, C, forwardTuple, D, params, baseIterations, slicer, {
    focalLength,
  });

  const homeD = getHomeFocusDist(type);
  const finite = def ? def.capabilities.finite : true;
  const boundR = def ? def.capabilities.boundRadius : Infinity;
  const inVolume = finite ? Math.hypot(C[0], C[1], C[2]) < boundR : !slicer.enabled;
  const volCap = finite ? 0.95 * boundR : 0.85 * homeD;
  const maxProbe = inVolume ? Math.max(2.2 * D, Math.min(volCap, 160.0 * D)) : 2.2 * D;
  const distLimit = Math.max(1.9 * D, maxProbe * 0.92);

  const enclosureOpts: ProbeRayOptions = {
    startLocal: 0.005,
    nearClipLocal: 0.0,
    maxDistWorld: maxProbe,
    maxSteps: 56,
    focalLength,
  };
  const backHit = probeRay64(
    type,
    C,
    [-forward.x, -forward.y, -forward.z],
    D,
    params,
    baseIterations,
    slicer,
    enclosureOpts,
  );

  const surroundHits: number[] = [];
  if (backHit.hit) {
    surroundHits.push(backHit.dist);
  }

  const diagHits: number[] = [];
  let diagHitsUnder09D = 0;
  let diagHitsUnder065D = 0;
  let diagHitsUnderLimit = 0;
  let hasPosX = false;
  let hasNegX = false;
  let hasPosY = false;
  let hasNegY = false;
  for (const [sx, sy] of DIAG_BASIS_SIGNS) {
    const dir: Vec3Tuple = [
      (right.x * sx + up.x * sy) * Math.SQRT1_2,
      (right.y * sx + up.y * sy) * Math.SQRT1_2,
      (right.z * sx + up.z * sy) * Math.SQRT1_2,
    ];
    const dh = probeRay64(type, C, dir, D, params, baseIterations, slicer, enclosureOpts);
    if (dh.hit) {
      diagHits.push(dh.dist);
      surroundHits.push(dh.dist);
      if (dh.dist <= 0.9 * D) diagHitsUnder09D++;
      if (dh.dist <= 0.65 * D) diagHitsUnder065D++;
      if (dh.dist <= distLimit) diagHitsUnderLimit++;
      if (sx > 0) hasPosX = true;
      else hasNegX = true;
      if (sy > 0) hasPosY = true;
      else hasNegY = true;
    }
  }

  const medianDiagDist = medianNumber(diagHits);

  let enclosed =
    insideHollowShell ||
    (backHit.hit && backHit.dist <= 0.6 * D && diagHitsUnder09D >= 2) ||
    (backHit.hit && backHit.dist <= distLimit && diagHitsUnderLimit >= 2) ||
    (diagHitsUnder065D >= 3 && (!centerHit.hit || centerHit.dist > 1.35 * medianDiagDist));

  if (!enclosed && diagHits.length >= 2) {
    const ringMax = Math.max(1.6 * D, maxProbe * 0.82);
    const ringHits = diagHits.filter((d) => d <= ringMax);
    const cardOpts: ProbeRayOptions = {
      startLocal: 0.005,
      nearClipLocal: 0.0,
      maxDistWorld: ringMax,
      maxSteps: 48,
      focalLength,
    };
    const cardDirs = makeCardinalBasisDirs(right, up);
    for (let ci = 0; ci < cardDirs.length; ci++) {
      const ch = probeRay64(type, C, cardDirs[ci], D, params, baseIterations, slicer, cardOpts);
      if (ch.hit) {
        ringHits.push(ch.dist);
        surroundHits.push(ch.dist);
        if (ci === 0) hasPosX = true;
        else if (ci === 1) hasNegX = true;
        else if (ci === 2) hasPosY = true;
        else hasNegY = true;
      }
    }
    if (ringHits.length >= 4) {
      const medianRingDist = medianNumber(ringHits);
      const fullRingCoverage = hasPosX && hasNegX && hasPosY && hasNegY;
      if (
        (backHit.hit && backHit.dist <= distLimit) ||
        (fullRingCoverage && (!centerHit.hit || centerHit.dist > 1.2 * medianRingDist))
      ) {
        enclosed = true;
      }
    }
  }

  // Orientation-invariant 8-octant enclosure fallback for open-windowed interior atriums
  // on finite architectural fractals (supportsOctantEnclosure); signed hollow shells
  // already resolve enclosure via rawDEAtEye < 0 so exterior valleys stay surface.
  if (!enclosed && inVolume && !slicer.enabled && def?.capabilities.supportsOctantEnclosure) {
    const octOpts: ProbeRayOptions = {
      startLocal: 0.005,
      nearClipLocal: 0.0,
      maxDistWorld: distLimit,
      maxSteps: 48,
      focalLength,
    };
    const invSqrt3 = 1.0 / Math.sqrt(3.0);
    const octDirs: readonly Vec3Tuple[] = [
      [invSqrt3, invSqrt3, invSqrt3],
      [-invSqrt3, -invSqrt3, -invSqrt3],
      [invSqrt3, invSqrt3, -invSqrt3],
      [-invSqrt3, -invSqrt3, invSqrt3],
      [invSqrt3, -invSqrt3, invSqrt3],
      [-invSqrt3, invSqrt3, -invSqrt3],
      [-invSqrt3, invSqrt3, invSqrt3],
      [invSqrt3, -invSqrt3, -invSqrt3],
    ];
    const octHits: number[] = [];
    let octMisses = 0;
    for (let oi = 0; oi < octDirs.length; oi++) {
      const oh = probeRay64(type, C, octDirs[oi], D, params, baseIterations, slicer, octOpts);
      if (oh.hit && oh.dist <= distLimit) {
        octHits.push(oh.dist);
      } else {
        octMisses++;
        if (octMisses >= 4) break;
      }
    }
    if (octHits.length >= 6 || (octHits.length >= 5 && centerHit.hit)) {
      for (let oi = 0; oi < octHits.length; oi++) {
        surroundHits.push(octHits[oi]);
      }
      enclosed = true;
    }
  }

  const probeFramingRing = (): { dRim: number; ringHits: number[] } => {
    const ringOpts: ProbeRayOptions = {
      maxDistWorld: Math.max(12.0 * D, 50.0),
      maxSteps: 72,
      focalLength,
    };
    const innerHits: number[] = [];
    for (const [ox, oy] of FRAMING_INNER_OFFSETS) {
      const dir = new THREE.Vector3(ox, oy, 1.5).normalize().applyQuaternion(unitRot).normalize();
      const h = probeRay64(
        type,
        C,
        [dir.x, dir.y, dir.z],
        D,
        params,
        baseIterations,
        slicer,
        ringOpts,
      );
      if (h.hit) {
        innerHits.push(h.dist);
      }
    }
    const allHits = [...innerHits];
    if (!centerHit.hit && innerHits.length < 2) {
      for (const [ox, oy] of FRAMING_OUTER_OFFSETS) {
        const dir = new THREE.Vector3(ox, oy, 1.5).normalize().applyQuaternion(unitRot).normalize();
        const h = probeRay64(
          type,
          C,
          [dir.x, dir.y, dir.z],
          D,
          params,
          baseIterations,
          slicer,
          ringOpts,
        );
        if (h.hit) {
          allHits.push(h.dist);
        }
      }
    }
    allHits.sort((a, b) => a - b);
    const dRim =
      allHits.length >= 2 ? allHits[1] : allHits.length === 1 ? allHits[0] : Infinity;
    return { dRim, ringHits: allHits };
  };

  if (enclosed) {
    const rRoom =
      surroundHits.length > 0 ? medianNumber(surroundHits) : Math.max(c0 * 4.0, 0.5 * D);
    const dFront = centerHit.hit ? centerHit.dist : Infinity;
    const dRim = !centerHit.hit || dFront > 1.2 * rRoom ? probeFramingRing().dRim : Infinity;

    const maxDVis = Math.max(2.0 * D, 2.5 * rRoom);
    const rawDVis = Math.min(dFront, 1.5 * dRim, maxDVis);
    const dVis = Number.isFinite(rawDVis) ? rawDVis : Math.min(maxDVis, rRoom);

    const aheadStep = 0.25 * Math.min(dVis, rRoom);
    const pAhead: Vec3Tuple = [
      C[0] + forward.x * aheadStep,
      C[1] + forward.y * aheadStep,
      C[2] + forward.z * aheadStep,
    ];
    const iterAhead = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
    const rawAhead = evalFractalDE64(type, pAhead, params, iterAhead, slicer);
    const cAhead = slicer.enabled ? rawAhead : Math.abs(rawAhead);
    const hollowWallEst = insideHollowShell ? Math.min(0.45 * rRoom, 0.45 * dVis) : 0.0;
    const cEff = Math.max(
      c0,
      Number.isFinite(cAhead) ? 0.85 * cAhead : 0.0,
      Number.isFinite(hollowWallEst) ? hollowWallEst : 0.0,
    );

    const rClip = (slicer.enabled ? 0.01 : 0.076) * D;
    const alphaOpen = smoothstep01((cEff - 1.05 * rClip) / (2.20 * rClip - 1.05 * rClip));
    const rCav = alphaOpen * Math.min(0.75 * dVis, 0.85 * rRoom);

    const rawRef = Math.min(Number.isFinite(dFront) ? dFront : rRoom, 1.5 * rRoom);
    const refDepth = Math.max(rCav, rawRef > 1e-12 * D ? rawRef : D);
    const nearDepth = Math.max(
      1e-30,
      Math.min(dVis, Number.isFinite(dRim) ? dRim : dVis, rRoom),
    );

    if (rCav > 1e-6 * D) {
      return {
        mode: 'cavity',
        anchor: [C[0] + forward.x * rCav, C[1] + forward.y * rCav, C[2] + forward.z * rCav],
        isInside: true,
        pivotDist: rCav,
        refDepth,
        nearDepth,
        eyeClearance: c0,
        macroWeight: 0,
      };
    }

    return {
      mode: 'look',
      anchor: C,
      isInside: true,
      pivotDist: 0,
      refDepth,
      nearDepth,
      eyeClearance: c0,
      macroWeight: 0,
    };
  }

  let dRim = Infinity;
  if (!centerHit.hit || centerHit.dist > 1.35 * D) {
    dRim = probeFramingRing().dRim;
  }

  let crossHitDist = Infinity;
  let crossBestDir: THREE.Vector3 | null = null;
  if (!centerHit.hit && !Number.isFinite(dRim)) {
    for (const [ox, oy] of CROSS_RAY_OFFSETS) {
      const dir = new THREE.Vector3(ox, oy, 1.5)
        .normalize()
        .applyQuaternion(unitRot)
        .normalize();
      const h = probeRay64(
        type,
        C,
        [dir.x, dir.y, dir.z],
        D,
        params,
        baseIterations,
        slicer,
        { focalLength },
      );
      if (h.hit && h.dist < crossHitDist) {
        crossHitDist = h.dist;
        crossBestDir = dir;
      }
    }
  }

  const dRaw = centerHit.hit
    ? centerHit.dist
    : Number.isFinite(dRim)
      ? dRim
      : crossHitDist < Infinity
        ? crossHitDist
        : D;

  let rSurface = Math.min(dRaw, 1.65 * dRim, 2.2 * D);
  if (diagHits.length >= 2) {
    rSurface = Math.min(rSurface, Math.max(0.25 * D, 1.5 * medianDiagDist));
  }

  const anchorDir =
    !centerHit.hit && !Number.isFinite(dRim) && crossBestDir !== null ? crossBestDir : forward;
  const surfaceAnchor: Vec3Tuple = [
    C[0] + anchorDir.x * rSurface,
    C[1] + anchorDir.y * rSurface,
    C[2] + anchorDir.z * rSurface,
  ];

  let wMacro = 0.0;
  let anchor: Vec3Tuple = surfaceAnchor;
  const supportsMacroTurntable = def ? def.capabilities.supportsMacroTurntable : true;
  if (supportsMacroTurntable || slicer.enabled) {
    const D0 = 5.0 / (def?.defaults.zoom ?? 1.0);
    const macroOrigin = getMacroOrigin(slicer);

    const cRelX = C[0] - macroOrigin[0];
    const cRelY = C[1] - macroOrigin[1];
    const cRelZ = C[2] - macroOrigin[2];
    const cRelLen = Math.hypot(cRelX, cRelY, cRelZ);
    const aheadProj = -(cRelX * forward.x + cRelY * forward.y + cRelZ * forward.z);

    if (aheadProj > 0.0) {
      const perpDist = Math.hypot(
        cRelX + forward.x * aheadProj,
        cRelY + forward.y * aheadProj,
        cRelZ + forward.z * aheadProj,
      );
      const effectiveDist = Math.min(D, cRelLen);
      const scaleRatio = effectiveDist / Math.max(1e-12, D0);
      const wScale = smoothstep01((scaleRatio - 0.21) / (0.48 - 0.21));
      const wAlign =
        1.0 - smoothstep01((perpDist / Math.max(aheadProj, 1e-6) - 0.55) / (1.15 - 0.55));
      wMacro = wScale * wAlign;
    }

    anchor = [
      surfaceAnchor[0] + (macroOrigin[0] - surfaceAnchor[0]) * wMacro,
      surfaceAnchor[1] + (macroOrigin[1] - surfaceAnchor[1]) * wMacro,
      surfaceAnchor[2] + (macroOrigin[2] - surfaceAnchor[2]) * wMacro,
    ];
  }

  const pivotDist = Math.hypot(anchor[0] - C[0], anchor[1] - C[1], anchor[2] - C[2]);
  const rawRef = dRaw + (pivotDist - dRaw) * wMacro;
  const refDepth = rawRef > 1e-30 ? rawRef : Math.max(pivotDist, D);
  const diagMin = diagHits.length > 0 ? Math.min(...diagHits) : Infinity;
  const minObsNear = Math.min(
    centerHit.hit ? centerHit.dist : Infinity,
    dRim,
    diagMin,
    pivotDist,
  );
  const nearDepth =
    Number.isFinite(minObsNear) && minObsNear > 1e-30
      ? minObsNear
      : Math.max(pivotDist, D);

  return {
    mode: wMacro >= 0.5 ? 'turntable' : 'surface',
    anchor,
    isInside: false,
    pivotDist,
    refDepth,
    nearDepth,
    eyeClearance: c0,
    macroWeight: wMacro,
  };
}
