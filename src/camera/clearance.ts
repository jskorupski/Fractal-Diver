/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  type PreparedFractalDE64,
  computeCpuIterAtLocal,
  evalFractalDE64,
  prepareFractalDE64,
} from '../fractals/cpu';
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
  prepared?: PreparedFractalDE64,
): Vec3Tuple {
  const p = prepared ?? prepareFractalDE64(type, params, slicer);
  const iter = computeCpuIterAtLocal(
    type,
    focusDist,
    baseIterations,
    p.p1,
    tLocalOverride,
    focalLength,
  );
  const step = h * INV_SQRT3;
  const px = pos[0];
  const py = pos[1];
  const pz = pos[2];
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (let i = 0; i < 4; i++) {
    const k = TETRA_K[i];
    const d = p.evalClearance(px + k[0] * step, py + k[1] * step, pz + k[2] * step, iter);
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
  const prepared = prepareFractalDE64(type, params, slicer);
  const iter = computeCpuIterAtLocal(type, D, baseIterations, prepared.p1, 0.40, focalLength);
  const dCand = prepared.evalClearance(candidatePos[0], candidatePos[1], candidatePos[2], iter);
  if (dCand >= targetClear) {
    return candidatePos;
  }

  const dPrev = prepared.evalClearance(prevPos[0], prevPos[1], prevPos[2], iter);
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
    prepared,
  );
  const gradNorm = Math.hypot(gx, gy, gz);
  if (!Number.isFinite(gradNorm) || gradNorm <= 1e-20) {
    return candidatePos;
  }

  const deficit = targetClear - dCand;
  const push = Math.min(deficit, (0.5 * deficit) / Math.max(1.0, gradNorm));
  const inv = push / gradNorm;
  const nx = candidatePos[0] + gx * inv;
  const ny = candidatePos[1] + gy * inv;
  const nz = candidatePos[2] + gz * inv;
  const dNudged = prepared.evalClearance(nx, ny, nz, iter);
  return dNudged > dCand ? [nx, ny, nz] : candidatePos;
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
  const prepared = prepareFractalDE64(type, params, slicer);
  const iter = computeCpuIterAtLocal(
    type,
    focusDist,
    baseIterations,
    prepared.p1,
    0.40,
    focalLength,
  );
  for (let i = 0; i < 2; i++) {
    const curC = prepared.evalClearance(pos[0], pos[1], pos[2], iter);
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
      prepared,
    );
    const gNorm = Math.hypot(gx, gy, gz);
    if (!Number.isFinite(gNorm) || gNorm <= 1e-20) break;
    const inv = computeStep(curC, gNorm) / gNorm;
    const nx = pos[0] + gx * inv;
    const ny = pos[1] + gy * inv;
    const nz = pos[2] + gz * inv;
    const nextC = prepared.evalClearance(nx, ny, nz, iter);
    if (Number.isFinite(nextC) && nextC > curC) {
      pos = [nx, ny, nz];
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
