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
import { getUlpFloor, medianNumber } from '../math/precision';
import { evalClearance64, refineCavityCenter } from './clearance';
import { DIAG_BASIS_SIGNS, makeCardinalBasisDirs, resolveOrbitSession } from './orbit';
import { probeRay64 } from './raymarch';
import {
  type CameraState64,
  type FractalProbeParams,
  INSPECT_FOCAL_LENGTH,
  type ProbeRayOptions,
  type SlicerProbeConfig,
  type Vec3Tuple,
  clampFocusDist,
  getCameraBasis,
} from './state';

export interface InteriorCandidate {
  cam: CameraState64;
  clear: number;
  forwardHits: number;
  centerHit: boolean;
}

const INTERIOR_FORWARD_OFFSETS: readonly [number, number][] = [
  [0, 0],
  [0.24, 0],
  [-0.24, 0],
  [0, 0.24],
  [0, -0.24],
];

export function evaluateForwardFraming(
  type: number,
  pos: Vec3Tuple,
  unitRot: THREE.Quaternion,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH,
): { forwardHits: number; centerHit: boolean } {
  const { right, up, forward } = getCameraBasis(unitRot);
  const fwdOpts: ProbeRayOptions = {
    maxDistWorld: Math.max(8.0 * focusDist, 24.0),
    maxSteps: 64,
    focalLength,
  };
  let forwardHits = 0;
  let centerHit = false;
  for (let i = 0; i < INTERIOR_FORWARD_OFFSETS.length; i++) {
    const [ox, oy] = INTERIOR_FORWARD_OFFSETS[i];
    let dx = forward.x;
    let dy = forward.y;
    let dz = forward.z;
    if (i !== 0) {
      const vx = forward.x * focalLength + right.x * ox + up.x * oy;
      const vy = forward.y * focalLength + right.y * ox + up.y * oy;
      const vz = forward.z * focalLength + right.z * ox + up.z * oy;
      const inv = 1.0 / Math.hypot(vx, vy, vz);
      dx = vx * inv;
      dy = vy * inv;
      dz = vz * inv;
    }
    const h = probeRay64(
      type,
      pos,
      [dx, dy, dz],
      focusDist,
      params,
      baseIterations,
      unsliced,
      fwdOpts,
    );
    if (h.hit) {
      forwardHits++;
      if (i === 0) centerHit = true;
    }
  }
  return { forwardHits, centerHit };
}

export function evaluateInteriorCandidate(
  type: number,
  pos: Vec3Tuple,
  unitRot: THREE.Quaternion,
  camFocusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH,
): InteriorCandidate | null {
  const homeD = getHomeFocusDist(type);
  const ulpFloor = getUlpFloor(pos);
  const minClear = Math.max(ulpFloor * 12, Math.min(0.01 * camFocusDist, 0.0005 * homeD));
  const minRoomR = Math.max(ulpFloor * 24, Math.min(0.04 * camFocusDist, 0.004 * homeD));
  const def = isValidFractalId(type) ? getFractalDefinition(type) : undefined;
  const p1 = params?.param1 ?? def?.defaults.parameters.param1 ?? 1.0;
  const iter = computeEyeIterFloat(
    type,
    Math.min(camFocusDist, homeD * 0.2),
    baseIterations,
    p1,
    focalLength,
  );
  const signedDE = evalFractalDE64(type, pos, params, iter, unsliced);
  const clear = Math.abs(signedDE);
  if (!Number.isFinite(signedDE) || clear < minClear) {
    return null;
  }

  const { right, up, forward } = getCameraBasis(unitRot);
  const probeMax = Math.max(camFocusDist * 1.5, Math.min(homeD * 0.7, clear * 16.0));
  const opts: ProbeRayOptions = {
    startLocal: 0.005,
    nearClipLocal: 0.0,
    maxDistWorld: probeMax,
    maxSteps: 56,
    focalLength,
  };
  const isHollow = def?.capabilities.shellType === 'hollow-signed' && signedDE < -minClear;

  const hits: number[] = [];
  const backProbe = probeRay64(
    type,
    pos,
    [-forward.x, -forward.y, -forward.z],
    camFocusDist,
    params,
    baseIterations,
    unsliced,
    opts,
  );
  let backHit = false;
  if (backProbe.hit) {
    backHit = true;
    hits.push(backProbe.dist);
  }

  let diagHits = 0;
  for (const [sx, sy] of DIAG_BASIS_SIGNS) {
    const d: Vec3Tuple = [
      (right.x * sx + up.x * sy) * Math.SQRT1_2,
      (right.y * sx + up.y * sy) * Math.SQRT1_2,
      (right.z * sx + up.z * sy) * Math.SQRT1_2,
    ];
    const h = probeRay64(type, pos, d, camFocusDist, params, baseIterations, unsliced, opts);
    if (h.hit) {
      diagHits++;
      hits.push(h.dist);
    }
  }

  if (!isHollow && !(backHit && diagHits >= 2)) {
    let cardHits = 0;
    const cardDirs = makeCardinalBasisDirs(right, up);
    for (const d of cardDirs) {
      const h = probeRay64(type, pos, d, camFocusDist, params, baseIterations, unsliced, opts);
      if (h.hit) {
        cardHits++;
        hits.push(h.dist);
      }
    }
    if (diagHits + cardHits < 4) {
      return null;
    }
  }

  const roomR = hits.length > 0 ? medianNumber(hits) : clear * 4.0;
  if (hits.length > 0 && roomR < minRoomR) {
    return null;
  }
  if (!isHollow && roomR < Math.max(clear * 1.15, minRoomR)) {
    return null;
  }

  const safeClear = Math.min(clear, Math.max(clear * 0.5, roomR));
  const maxSafeD = safeClear * 5.6;
  let interiorD = clampFocusDist(
    Math.min(maxSafeD, Math.min(homeD * 0.5, Math.max(safeClear * 2.5, roomR * 1.15))),
  );
  const checkInside = (p: Vec3Tuple, fd: number) =>
    resolveOrbitSession(
      type,
      { position: p, rotation: unitRot, focusDist: fd },
      params,
      baseIterations,
      unsliced,
      focalLength,
      { isInsideOnly: true },
    ).isInside;
  let inside = checkInside(pos, interiorD);
  if (!inside && maxSafeD > interiorD) {
    const tryD = clampFocusDist(Math.min(maxSafeD, Math.min(homeD * 0.5, roomR * 1.65)));
    if (checkInside(pos, tryD)) {
      interiorD = tryD;
      inside = true;
    }
  }
  if (!inside) return null;

  const coneClear = evalClearance64(
    type,
    pos,
    interiorD,
    params,
    baseIterations,
    unsliced,
    0.40,
    focalLength,
  );
  if (!Number.isFinite(coneClear) || coneClear < minClear) {
    return null;
  }
  if (interiorD > coneClear * 5.6) {
    interiorD = clampFocusDist(coneClear * 5.6);
    if (!checkInside(pos, interiorD)) return null;
  }

  const refinedPos = refineCavityCenter(
    type,
    pos,
    interiorD,
    params,
    baseIterations,
    unsliced,
    focalLength,
  );
  const refinedClear = evalClearance64(
    type,
    refinedPos,
    interiorD,
    params,
    baseIterations,
    unsliced,
    0.40,
    focalLength,
  );
  const finalPos =
    checkInside(refinedPos, interiorD) &&
    refinedClear >= minClear &&
    interiorD <= refinedClear * 5.6 + 1e-12
      ? refinedPos
      : pos;
  const finalClear = finalPos === refinedPos ? refinedClear : coneClear;

  // Reject open tunnel exits gazing straight out into empty black sky (e.g. Menger central exit)
  const framing = evaluateForwardFraming(
    type,
    finalPos,
    unitRot,
    interiorD,
    params,
    baseIterations,
    unsliced,
    focalLength,
  );
  if (framing.forwardHits < 2) {
    return null;
  }

  return {
    cam: { position: finalPos, rotation: unitRot, focusDist: interiorD },
    clear: finalClear,
    forwardHits: framing.forwardHits,
    centerHit: framing.centerHit,
  };
}

export function scanInteriorCavitiesAlongRay(
  type: number,
  origin: Vec3Tuple,
  dir: readonly [number, number, number],
  unitRot: THREE.Quaternion,
  camFocusDist: number,
  tStart: number,
  tEnd: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  minAdvanceDist: number,
  focalLength = INSPECT_FOCAL_LENGTH,
): InteriorCandidate | null {
  const span = tEnd - tStart;
  if (!Number.isFinite(span) || span <= 0) {
    return null;
  }
  const homeD = getHomeFocusDist(type);
  const ulpFloor = getUlpFloor(origin);
  const minStep = Math.max(ulpFloor * 16, Math.min(0.015 * camFocusDist, 0.004 * homeD, span / 80));

  const rawTs: number[] = [];
  const nLog = 28;
  const logRatio = 1 + span / Math.max(1e-30, minStep);
  for (let i = 0; i <= nLog; i++) {
    rawTs.push(tStart + minStep * (Math.pow(logRatio, i / nLog) - 1));
  }
  const nLin = 36;
  for (let i = 0; i <= nLin; i++) {
    rawTs.push(tStart + (i / nLin) * span);
  }
  rawTs.sort((a, b) => a - b);

  const dedupTol = 1e-9 * Math.max(1, span);
  const ts: number[] = [];
  for (const t of rawTs) {
    if (ts.length === 0 || t - ts[ts.length - 1] >= dedupTol) {
      ts.push(t);
    }
  }

  const p1 =
    params?.param1 ??
    (isValidFractalId(type) ? getFractalDefinition(type).defaults.parameters.param1 : 1.0);
  const iter = computeEyeIterFloat(
    type,
    Math.min(camFocusDist, homeD * 0.2),
    baseIterations,
    p1,
    focalLength,
  );

  const samples: Array<{ t: number; pos: Vec3Tuple; a: number }> = [];
  for (const t of ts) {
    const pos: Vec3Tuple = [
      origin[0] + dir[0] * t,
      origin[1] + dir[1] * t,
      origin[2] + dir[2] * t,
    ];
    const de = evalFractalDE64(type, pos, params, iter, unsliced);
    samples.push({ t, pos, a: Number.isFinite(de) ? Math.abs(de) : 0 });
  }

  const substantialClear = Math.min(0.035 * homeD, 0.06 * camFocusDist, 0.12);
  let fallback: InteriorCandidate | null = null;
  for (let i = 1; i < samples.length - 1; i++) {
    const cur = samples[i];
    if (cur.t < minAdvanceDist) continue;
    if (cur.a >= samples[i - 1].a && cur.a > samples[i + 1].a) {
      const cand = evaluateInteriorCandidate(
        type,
        cur.pos,
        unitRot,
        camFocusDist,
        params,
        baseIterations,
        unsliced,
        focalLength,
      );
      if (!cand) continue;
      const wellFramed = cand.forwardHits >= 3 || (cand.centerHit && cand.forwardHits >= 2);
      if (wellFramed && cand.clear >= substantialClear) {
        return cand;
      }
      if (
        !fallback ||
        (cand.forwardHits > fallback.forwardHits && cand.clear >= fallback.clear * 0.5) ||
        (cand.forwardHits >= fallback.forwardHits && cand.clear > fallback.clear)
      ) {
        fallback = cand;
      }
    }
  }
  return fallback;
}
