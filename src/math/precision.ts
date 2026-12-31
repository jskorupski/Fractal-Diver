/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';

export const MIN_FOCUS_DIST = 5e-13; // Max zoom = 1e13
export const MAX_FOCUS_DIST = 50000; // Min zoom = 1e-4

export const POW2_NEG256 = Math.pow(2, -256);
export const PRECISION_HYSTERESIS_LOW = 1800;
export const PRECISION_HYSTERESIS_HIGH = 2400;
export const PRECISION_CUSHION_RATIO = 5.0;

export type Vec3Tuple = [number, number, number];

export type Vec3Like =
  | readonly [number, number, number]
  | { readonly x: number; readonly y: number; readonly z: number };

export interface ThreeLimbVec3 {
  hi: Vec3Tuple;
  lo: Vec3Tuple;
  sub: Vec3Tuple;
}

export function toVec3Tuple(v: Vec3Like): Vec3Tuple {
  if (Array.isArray(v)) {
    return [v[0], v[1], v[2]];
  }
  const vec = v as { readonly x: number; readonly y: number; readonly z: number };
  return [vec.x, vec.y, vec.z];
}

export function toFiniteVec3Tuple(
  v: Vec3Like,
  fallback: Vec3Tuple = [0, 0, 0],
): Vec3Tuple {
  const [x, y, z] = toVec3Tuple(v);
  return [
    Number.isFinite(x) ? x : fallback[0],
    Number.isFinite(y) ? y : fallback[1],
    Number.isFinite(z) ? z : fallback[2],
  ];
}

export function clampFocusDist(focusDist: number): number {
  if (Number.isNaN(focusDist)) return 5.0;
  if (focusDist <= 0) return MIN_FOCUS_DIST;
  if (!Number.isFinite(focusDist)) return MAX_FOCUS_DIST;
  return Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, focusDist));
}

export function smoothstep01(x: number): number {
  const t = Math.max(0.0, Math.min(1.0, x));
  return t * t * (3.0 - 2.0 * t);
}

export function medianNumber(values: number[]): number {
  if (values.length === 0) return Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export function getUlpFloor(pos: readonly [number, number, number]): number {
  const posMag = Math.max(
    1.0,
    Number.isFinite(pos[0]) ? Math.abs(pos[0]) : 0,
    Number.isFinite(pos[1]) ? Math.abs(pos[1]) : 0,
    Number.isFinite(pos[2]) ? Math.abs(pos[2]) : 0,
  );
  return 32.0 * Number.EPSILON * posMag;
}

/**
 * Splits an IEEE-754 float64 scalar into three non-overlapping float32 limbs [hi, lo, sub]
 * preserving all 53 mantissa bits (hi + lo + sub === v) for GPU df64/tf uniforms.
 */
export function splitFloat64To3Limbs(v: number): Vec3Tuple {
  if (!Number.isFinite(v)) {
    return [Math.fround(v), 0, 0];
  }
  const hi = Math.fround(v);
  if (!Number.isFinite(hi)) {
    return [hi, 0, 0];
  }
  const r1 = v - hi;
  const lo = Math.fround(r1);
  if (!Number.isFinite(lo)) {
    return [hi, lo, 0];
  }
  const sub = Math.fround(r1 - lo);
  return [hi, lo, Number.isFinite(sub) ? sub : 0];
}

function writeFloat64LimbsAt(v: number, out: ThreeLimbVec3, idx: 0 | 1 | 2): void {
  if (!Number.isFinite(v)) {
    out.hi[idx] = Math.fround(v);
    out.lo[idx] = 0;
    out.sub[idx] = 0;
    return;
  }
  const hi = Math.fround(v);
  if (!Number.isFinite(hi)) {
    out.hi[idx] = hi;
    out.lo[idx] = 0;
    out.sub[idx] = 0;
    return;
  }
  const r1 = v - hi;
  const lo = Math.fround(r1);
  if (!Number.isFinite(lo)) {
    out.hi[idx] = hi;
    out.lo[idx] = lo;
    out.sub[idx] = 0;
    return;
  }
  const sub = Math.fround(r1 - lo);
  out.hi[idx] = hi;
  out.lo[idx] = lo;
  out.sub[idx] = Number.isFinite(sub) ? sub : 0;
}

/**
 * Splits a 3D float64 vector into a caller-owned `ThreeLimbVec3` buffer in-place
 * with zero heap allocations.
 */
export function splitVec3To3LimbsInto(vec: Vec3Like, out: ThreeLimbVec3): ThreeLimbVec3 {
  let x: number;
  let y: number;
  let z: number;
  if (Array.isArray(vec)) {
    x = vec[0];
    y = vec[1];
    z = vec[2];
  } else {
    const obj = vec as { readonly x: number; readonly y: number; readonly z: number };
    x = obj.x;
    y = obj.y;
    z = obj.z;
  }
  writeFloat64LimbsAt(x, out, 0);
  writeFloat64LimbsAt(y, out, 1);
  writeFloat64LimbsAt(z, out, 2);
  return out;
}

/**
 * Splits a 3D float64 vector into three float32 vector limbs { hi, lo, sub }.
 */
export function splitVec3To3Limbs(vec: Vec3Like): ThreeLimbVec3 {
  return splitVec3To3LimbsInto(vec, {
    hi: [0, 0, 0],
    lo: [0, 0, 0],
    sub: [0, 0, 0],
  });
}

/**
 * Determines the GPU shader precision regime (0 = fast f32 camera-relative, 1 = df64/tf)
 * using [1800, 2400] hysteresis on coordinate-scaled magnification demand.
 */
export function computePrecisionMode(
  camPos: Vec3Like,
  zoom: number,
  prevMode: 0 | 1 = 0,
): 0 | 1 {
  const [x, y, z] = toVec3Tuple(camPos);
  const posScale = Math.max(1.0, Math.abs(x), Math.abs(y), Math.abs(z));
  const demand = zoom * posScale;
  if (!Number.isFinite(demand)) {
    return zoom > 0 && Number.isFinite(posScale) ? 1 : prevMode;
  }
  if (prevMode === 1) {
    return demand < PRECISION_HYSTERESIS_LOW ? 0 : 1;
  }
  return demand > PRECISION_HYSTERESIS_HIGH ? 1 : 0;
}

/**
 * Returns the clean interactive minimum `focusDist` before floating-point precision
 * softens geometry, accounting for coordinate magnitude `max(1, |origin|)` and fractal
 * arithmetic regime (`72-bit tf` vs `47-bit df64` fractals).
 */
export function getPrecisionMinFocusDist(type: number, position: Vec3Like): number {
  const [px, py, pz] = toVec3Tuple(position);
  const maxCoord = Math.max(
    1.0,
    Number.isFinite(px) ? Math.abs(px) : 0,
    Number.isFinite(py) ? Math.abs(py) : 0,
    Number.isFinite(pz) ? Math.abs(pz) : 0,
  );
  const isTF72 =
    isValidFractalId(type) && getFractalDefinition(type).capabilities.deepZoomRegime === 'TF72';
  // TF72 fractals (Menger Sponge) use 72-bit triple-float modular folding (razor-sharp through 1e13x inside [-2,2]^3).
  // DF64 fractals use 47-bit df64 (1 ULP ~ 1.42e-14 * maxCoord), staying crisp up to
  // ~2.5e12x / maxCoord (focusDist >= 2e-12 * maxCoord) before normal stencils soften.
  return isTF72
    ? clampFocusDist(MIN_FOCUS_DIST * Math.max(1.0, maxCoord * 0.5))
    : clampFocusDist(2e-12 * maxCoord);
}

/**
 * Smoothly decelerates inward zoom (`inwardDeltaLog > 0`) over the final `5x` before
 * `precisionMinD`, easing gently to a stop right before geometry begins to soften while
 * leaving outward zoom 100% immediate.
 */
export function applyPrecisionZoomCushion(
  curFocusDist: number,
  inwardDeltaLog: number,
  precisionMinD: number,
): number {
  if (!Number.isFinite(inwardDeltaLog)) return 0;
  if (inwardDeltaLog <= 0) return inwardDeltaLog;
  const minD = Number.isFinite(precisionMinD) ? clampFocusDist(precisionMinD) : MIN_FOCUS_DIST;
  if (!Number.isFinite(curFocusDist) || curFocusDist <= minD * (1 + 1e-6)) {
    return 0;
  }
  const cushionStartD = minD * PRECISION_CUSHION_RATIO;
  if (curFocusDist >= cushionStartD) {
    return inwardDeltaLog;
  }
  const t = Math.max(
    0,
    Math.min(1, Math.log(curFocusDist / minD) / Math.log(PRECISION_CUSHION_RATIO)),
  );
  const damp = 0.08 + 0.92 * t * t;
  const maxInward = Math.max(0, Math.log(curFocusDist / minD));
  return Math.min(maxInward, inwardDeltaLog * damp);
}
