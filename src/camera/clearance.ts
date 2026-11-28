/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import { computeCpuIterAtLocal, evalFractalDE64 } from '../fractals/cpu';
import { type Vec3Like, clampFocusDist, getUlpFloor } from '../math/precision';
import { resolveSlicerForCamera } from './slicer';
import {
  DEFAULT_SLICER,
  type FractalProbeParams,
  INSPECT_FOCAL_LENGTH,
  type SlicerProbeConfig,
  type Vec3Tuple,
} from './state';

const TETRA_K: readonly Vec3Tuple[] = [
  [1, -1, -1],
  [-1, -1, 1],
  [-1, 1, -1],
  [1, 1, 1],
];
const INV_SQRT3 = 1 / Math.sqrt(3);

export function evalSignedDEAtLocal(
  type: number,
  pos: Vec3Like,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  const fallbackP1 = isValidFractalId(type)
    ? getFractalDefinition(type).defaults.parameters.param1
    : 1.0;
  const p1 = params?.param1 ?? fallbackP1;
  const iter = computeCpuIterAtLocal(
    type,
    focusDist,
    baseIterations,
    p1,
    tLocalOverride,
    focalLength,
  );
  return evalFractalDE64(type, pos, params, iter, slicer);
}

/**
 * Evaluates unsigned wall clearance at `pos` using cone-matched CPU iterations
 * (`|signedDE|` when slicer is off, or signed distance when slicer is on).
 */
export function evalClearance64(
  type: number,
  pos: Vec3Like,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  const signed = evalSignedDEAtLocal(
    type,
    pos,
    focusDist,
    params,
    baseIterations,
    slicer,
    tLocalOverride,
    focalLength,
  );
  return slicer?.enabled ? signed : Math.abs(signed);
}

export function evalCameraClearance64(
  type: number,
  position: Vec3Tuple,
  rotation: THREE.Quaternion,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  const sl = resolveSlicerForCamera(rawSlicer, { position, rotation, focusDist });
  return evalClearance64(type, position, focusDist, params, baseIterations, sl, 0.40, focalLength);
}

export function computeClearanceGradient(
  type: number,
  pos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig,
  h: number,
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  const step = h * INV_SQRT3;
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (let i = 0; i < 4; i++) {
    const k = TETRA_K[i];
    const d = evalClearance64(
      type,
      [pos[0] + k[0] * step, pos[1] + k[1] * step, pos[2] + k[2] * step],
      focusDist,
      params,
      baseIterations,
      slicer,
      tLocalOverride,
      focalLength,
    );
    gx += k[0] * d;
    gy += k[1] * d;
    gz += k[2] * d;
  }
  const scale = Math.sqrt(3) / (4.0 * Math.max(1e-30, h));
  return [gx * scale, gy * scale, gz * scale];
}

/**
 * Applies a soft clearance cushion during panning so accidental wall-scrapes gently glide
 * along corridor clearance gradients without trapping cameras already close to/inside walls.
 */
export function applyClearanceCushion(
  type: number,
  prevPos: Vec3Tuple,
  candidatePos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  const D = clampFocusDist(focusDist);
  const targetClear = 0.08 * D;
  const dCand = evalClearance64(
    type,
    candidatePos,
    D,
    params,
    baseIterations,
    slicer,
    0.40,
    focalLength,
  );
  if (dCand >= targetClear) {
    return candidatePos;
  }

  const dPrev = evalClearance64(
    type,
    prevPos,
    D,
    params,
    baseIterations,
    slicer,
    0.40,
    focalLength,
  );
  if (dPrev <= targetClear) {
    return candidatePos;
  }

  const isTF72 =
    isValidFractalId(type) && getFractalDefinition(type).capabilities.deepZoomRegime === 'TF72';
  const ulpFloor = getUlpFloor(candidatePos);
  if (ulpFloor > 0.03 * D || (isTF72 && D < 2e-12)) {
    return candidatePos;
  }

  const h = Math.max(ulpFloor, 0.015 * D);
  const [gx, gy, gz] = computeClearanceGradient(
    type,
    candidatePos,
    D,
    params,
    baseIterations,
    slicer,
    h,
    0.40,
    focalLength,
  );
  const gradNorm = Math.hypot(gx, gy, gz);
  if (!Number.isFinite(gradNorm) || gradNorm <= 1e-20) {
    return candidatePos;
  }

  const deficit = targetClear - dCand;
  const push = Math.min(deficit, (0.5 * deficit) / Math.max(1.0, gradNorm));
  const inv = push / gradNorm;
  const nudged: Vec3Tuple = [
    candidatePos[0] + gx * inv,
    candidatePos[1] + gy * inv,
    candidatePos[2] + gz * inv,
  ];
  const dNudged = evalClearance64(
    type,
    nudged,
    D,
    params,
    baseIterations,
    slicer,
    0.40,
    focalLength,
  );
  return dNudged > dCand ? nudged : candidatePos;
}

export function nudgeAlongClearance(
  type: number,
  startPos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig,
  computeStep: (curClear: number, gNorm: number) => number,
  targetClear = Infinity,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  let pos: Vec3Tuple = [startPos[0], startPos[1], startPos[2]];
  const h = Math.max(getUlpFloor(pos), 0.015 * focusDist);
  for (let i = 0; i < 2; i++) {
    const curC = evalClearance64(
      type,
      pos,
      focusDist,
      params,
      baseIterations,
      slicer,
      0.40,
      focalLength,
    );
    if (curC >= targetClear) break;
    const [gx, gy, gz] = computeClearanceGradient(
      type,
      pos,
      focusDist,
      params,
      baseIterations,
      slicer,
      h,
      0.40,
      focalLength,
    );
    const gNorm = Math.hypot(gx, gy, gz);
    if (!Number.isFinite(gNorm) || gNorm <= 1e-20) break;
    const inv = computeStep(curC, gNorm) / gNorm;
    const nextPos: Vec3Tuple = [pos[0] + gx * inv, pos[1] + gy * inv, pos[2] + gz * inv];
    const nextC = evalClearance64(
      type,
      nextPos,
      focusDist,
      params,
      baseIterations,
      slicer,
      0.40,
      focalLength,
    );
    if (Number.isFinite(nextC) && nextC > curC) {
      pos = nextPos;
    } else {
      break;
    }
  }
  return pos;
}

export function refineCavityCenter(
  type: number,
  startPos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH,
): Vec3Tuple {
  return nudgeAlongClearance(
    type,
    startPos,
    focusDist,
    params,
    baseIterations,
    unsliced,
    (curC) => Math.min(0.25 * curC, 0.15 * focusDist),
    Infinity,
    focalLength,
  );
}
