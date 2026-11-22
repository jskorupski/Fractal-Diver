/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { FRACTAL_CONFIGS } from '../constants/fractals';

export const MIN_FOCUS_DIST = 5e-13; // Max zoom = 1e13
export const MAX_FOCUS_DIST = 50000; // Min zoom = 1e-4
export const MIN_ZOOM = 5.0 / MAX_FOCUS_DIST;
export const MAX_ZOOM = 5.0 / MIN_FOCUS_DIST;

export const PRECISION_HYSTERESIS_LOW = 1800;
export const PRECISION_HYSTERESIS_HIGH = 2400;

export type Vec3Tuple = [number, number, number];

export interface CameraState64 {
  position: Vec3Tuple;
  rotation: THREE.Quaternion;
  focusDist: number;
}

export interface LegacyCameraView {
  zoom: number;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
}

export interface SyncedCameraView extends CameraState64, LegacyCameraView {}

export interface CameraBasis {
  right: THREE.Vector3;
  up: THREE.Vector3;
  forward: THREE.Vector3;
}

export interface CameraUpdateInput {
  position?: Vec3Tuple | THREE.Vector3;
  focusDist?: number;
  zoom?: number;
  offset?: Vec3Tuple | THREE.Vector3;
  rotation?: THREE.Quaternion | readonly [number, number, number, number];
  rotationEuler?: THREE.Euler | readonly [number, number, number];
}

export interface ThreeLimbVec3 {
  hi: Vec3Tuple;
  lo: Vec3Tuple;
  sub: Vec3Tuple;
}

export interface FractalProbeParams {
  qualityOffset?: number;
  param1: number;
  param2: number;
  param3: number;
}

export interface SlicerProbeConfig {
  enabled: boolean;
  offset: number;
  axis: number;
}

export interface RayProbeResult {
  hit: boolean;
  dist: number;
  steps: number;
  exhausted: boolean;
}

export interface ProbeRayOptions {
  startLocal?: number;
  nearClipLocal?: number;
  maxDistWorld?: number;
  maxSteps?: number;
}

export interface OrbitSessionResult {
  mode: 'turntable' | 'surface' | 'look';
  anchor: Vec3Tuple;
  isInside: boolean;
}

export interface DiveTargetResult {
  cam: CameraState64;
  kind: 'dive' | 'phase';
}

export const CROSS_RAY_OFFSETS: readonly [number, number][] = [
  [0.06, 0],
  [-0.06, 0],
  [0, 0.06],
  [0, -0.06],
];

const DEFAULT_SLICER: SlicerProbeConfig = {
  enabled: false,
  offset: 0,
  axis: 2,
};

const POW2_NEG256 = Math.pow(2, -256);

function clampFocusDist(focusDist: number): number {
  if (Number.isNaN(focusDist)) return 5.0;
  if (focusDist <= 0) return MIN_FOCUS_DIST;
  if (!Number.isFinite(focusDist)) return MAX_FOCUS_DIST;
  return Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, focusDist));
}

function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return 1.0;
  if (zoom <= 0) return MIN_ZOOM;
  if (!Number.isFinite(zoom)) return MAX_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

function normalizeQuaternion(q: THREE.Quaternion): THREE.Quaternion {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len === 0) {
    return new THREE.Quaternion(0, 0, 0, 1);
  }
  return new THREE.Quaternion(q.x / len, q.y / len, q.z / len, q.w / len);
}

function toVec3Tuple(v: THREE.Vector3 | readonly [number, number, number]): Vec3Tuple {
  if (Array.isArray(v)) {
    return [v[0], v[1], v[2]];
  }
  const vec = v as THREE.Vector3;
  return [vec.x, vec.y, vec.z];
}

/**
 * Extracts orthonormal camera right (+X), up (+Y), and forward (+Z) basis vectors
 * in fractal space from a normalized camera orientation quaternion.
 */
export function getCameraBasis(rotation: THREE.Quaternion): CameraBasis {
  const unitRot = normalizeQuaternion(rotation);
  return {
    right: new THREE.Vector3(1, 0, 0).applyQuaternion(unitRot),
    up: new THREE.Vector3(0, 1, 0).applyQuaternion(unitRot),
    forward: new THREE.Vector3(0, 0, 1).applyQuaternion(unitRot),
  };
}

/**
 * Converts canonical float64 camera state (eye position, unit rotation, focusDist)
 * to legacy (zoom, offset, rotation) view coordinates.
 */
export function cameraToLegacy(cam: CameraState64): LegacyCameraView {
  const unitRot = normalizeQuaternion(cam.rotation);
  const focusDist = clampFocusDist(cam.focusDist);
  const zoom = 5.0 / focusDist;
  const { forward } = getCameraBasis(unitRot);
  const offset = new THREE.Vector3(
    cam.position[0] + forward.x * focusDist,
    cam.position[1] + forward.y * focusDist,
    cam.position[2] + forward.z * focusDist
  );
  return {
    zoom,
    offset,
    rotation: unitRot,
  };
}

/**
 * Converts legacy (zoom, offset, rotation) view coordinates to canonical float64
 * eye-relative CameraState64.
 */
export function legacyToCamera(view: {
  zoom: number;
  offset: THREE.Vector3 | readonly [number, number, number];
  rotation: THREE.Quaternion;
}): CameraState64 {
  const unitRot = normalizeQuaternion(view.rotation);
  const safeZoom = clampZoom(view.zoom);
  const focusDist = clampFocusDist(5.0 / safeZoom);
  const { forward } = getCameraBasis(unitRot);
  const [ox, oy, oz] = toVec3Tuple(view.offset);
  return {
    position: [
      ox - forward.x * focusDist,
      oy - forward.y * focusDist,
      oz - forward.z * focusDist,
    ],
    rotation: unitRot,
    focusDist,
  };
}

/**
 * Applies either canonical (position / focusDist) or legacy (zoom / offset / rotation / rotationEuler)
 * partial updates while keeping canonical and legacy representations strictly synchronized and
 * normalizing the orientation quaternion.
 */
export function applyCameraUpdate(
  current: CameraState64 | LegacyCameraView,
  updates: CameraUpdateInput
): SyncedCameraView {
  const baseCam: CameraState64 =
    'position' in current &&
    Array.isArray(current.position) &&
    current.position.length === 3 &&
    typeof current.focusDist === 'number'
      ? {
          position: [current.position[0], current.position[1], current.position[2]],
          rotation: normalizeQuaternion(current.rotation),
          focusDist: clampFocusDist(current.focusDist),
        }
      : legacyToCamera(current as LegacyCameraView);

  let nextRot: THREE.Quaternion;
  if (updates.rotationEuler !== undefined) {
    const euler =
      updates.rotationEuler instanceof THREE.Euler
        ? updates.rotationEuler
        : new THREE.Euler(
            updates.rotationEuler[0],
            updates.rotationEuler[1],
            updates.rotationEuler[2]
          );
    nextRot = normalizeQuaternion(new THREE.Quaternion().setFromEuler(euler));
  } else if (updates.rotation !== undefined) {
    const q = Array.isArray(updates.rotation)
      ? new THREE.Quaternion(
          updates.rotation[0],
          updates.rotation[1],
          updates.rotation[2],
          updates.rotation[3]
        )
      : (updates.rotation as THREE.Quaternion);
    nextRot = normalizeQuaternion(q);
  } else {
    nextRot = baseCam.rotation.clone();
  }

  const hasCanonicalUpdate =
    updates.position !== undefined || updates.focusDist !== undefined;

  if (hasCanonicalUpdate) {
    const nextPosition =
      updates.position !== undefined
        ? toVec3Tuple(updates.position)
        : ([baseCam.position[0], baseCam.position[1], baseCam.position[2]] as Vec3Tuple);
    const nextFocusDist =
      updates.focusDist !== undefined
        ? clampFocusDist(updates.focusDist)
        : updates.zoom !== undefined
          ? clampFocusDist(5.0 / clampZoom(updates.zoom))
          : baseCam.focusDist;
    const nextCam: CameraState64 = {
      position: nextPosition,
      rotation: nextRot,
      focusDist: nextFocusDist,
    };
    const legacy = cameraToLegacy(nextCam);
    return {
      ...nextCam,
      zoom: legacy.zoom,
      offset: legacy.offset,
    };
  }

  const hasLegacyCameraUpdate =
    updates.zoom !== undefined ||
    updates.offset !== undefined ||
    updates.rotation !== undefined ||
    updates.rotationEuler !== undefined;

  if (!hasLegacyCameraUpdate) {
    const legacy = cameraToLegacy(baseCam);
    return {
      ...baseCam,
      zoom: legacy.zoom,
      offset: legacy.offset,
    };
  }

  const prevLegacy = cameraToLegacy(baseCam);
  const nextZoom =
    updates.zoom !== undefined ? clampZoom(updates.zoom) : prevLegacy.zoom;
  const nextOffset =
    updates.offset !== undefined
      ? toVec3Tuple(updates.offset)
      : ([prevLegacy.offset.x, prevLegacy.offset.y, prevLegacy.offset.z] as Vec3Tuple);

  const nextCam = legacyToCamera({
    zoom: nextZoom,
    offset: nextOffset,
    rotation: nextRot,
  });
  const syncedLegacy = cameraToLegacy(nextCam);
  return {
    ...nextCam,
    zoom: syncedLegacy.zoom,
    offset: syncedLegacy.offset,
  };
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
  const r1 = v - hi;
  const lo = Math.fround(r1);
  const sub = Math.fround(r1 - lo);
  return [hi, lo, sub];
}

/**
 * Splits a 3D float64 vector into three float32 vector limbs { hi, lo, sub }.
 */
export function splitVec3To3Limbs(
  vec: THREE.Vector3 | readonly [number, number, number]
): ThreeLimbVec3 {
  const [x, y, z] = toVec3Tuple(vec);
  const [hx, lx, sx] = splitFloat64To3Limbs(x);
  const [hy, ly, sy] = splitFloat64To3Limbs(y);
  const [hz, lz, sz] = splitFloat64To3Limbs(z);
  return {
    hi: [hx, hy, hz],
    lo: [lx, ly, lz],
    sub: [sx, sy, sz],
  };
}

/**
 * Determines the GPU shader precision regime (0 = fast f32 camera-relative, 1 = df64/tf)
 * using [1800, 2400] hysteresis on coordinate-scaled magnification demand.
 */
export function computePrecisionMode(
  camPos: THREE.Vector3 | readonly [number, number, number],
  zoom: number,
  prevMode: 0 | 1 = 0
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
 * Continuous iteration growth slope per zoom octave for each fractal type.
 */
export function getItersPerOctave(type: number, param1: number): number {
  switch (type) {
    case 0:
      return Math.max(0.45, 1.5 / Math.max(1.0, Math.log2(Math.max(2.0, param1))));
    case 1:
      return 1.0 / Math.max(0.5, Math.log2(Math.max(1.5, param1)));
    case 2:
      return 1.25;
    case 3:
      return 1.0 / Math.max(0.3, Math.log2(Math.max(1.25, param1)));
    case 4:
      return 0.85;
    case 5:
      return 0.75;
    default:
      return 1.0;
  }
}

function getMaxCpuIters(type: number): number {
  if (type === 0) return 32;
  if (type === 5) return 36;
  if (type === 3 || type === 4) return 56;
  if (type === 2) return 96;
  return 64;
}

function computeCpuIterAtLocal(
  type: number,
  focusDist: number,
  baseIterations: number,
  param1: number,
  tLocal = 0.40
): number {
  const safeD = clampFocusDist(focusDist);
  const coneOctaves = Math.max(
    0.0,
    Math.log2(5.0 / safeD) + Math.log2(5.0 / Math.max(0.25, tLocal))
  );
  return Math.min(
    getMaxCpuIters(type),
    Math.max(1.0, baseIterations + coneOctaves * getItersPerOctave(type, param1))
  );
}

/**
 * Computes cone-LOD-adjusted iteration count at the near-clip eye shell (tLocal = 0.40),
 * preventing deep-zoom exterior valleys from evaluating against coarse unboosted shells.
 */
export function computeEyeIterFloat(
  type: number,
  focusDist: number,
  baseIterations: number,
  param1: number
): number {
  return computeCpuIterAtLocal(type, focusDist, baseIterations, param1, 0.40);
}

function smoothstep01(x: number): number {
  const t = Math.max(0.0, Math.min(1.0, x));
  return t * t * (3.0 - 2.0 * t);
}

function evalMandelbulb64(
  px: number,
  py: number,
  pz: number,
  power: number,
  n: number,
  sf: number
): number {
  const safePower = Math.max(1.0, Math.min(24.0, power));
  let zx = px;
  let zy = py;
  let zz = pz;
  let derivative = 1.0;
  let r2 = zx * zx + zy * zy + zz * zz;
  let radius = Math.sqrt(r2);

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let prevRadius = radius;
  let prevDeriv = derivative;
  let escapedEarly = false;
  const isIntPow = Math.abs(safePower - Math.round(safePower)) < 1e-12;
  const intPow = Math.round(safePower);
  const sinPPi = isIntPow ? 0.0 : Math.sin(safePower * Math.PI);
  const cosPPi = isIntPow ? (Math.abs(intPow) % 2 === 0 ? 1.0 : -1.0) : Math.cos(safePower * Math.PI);

  for (let i = 0; i < totalSteps; i++) {
    if (radius > 4.0 || derivative > 1e150) {
      escapedEarly = true;
      break;
    }

    if (hasBlend && i === n) {
      prevRadius = radius;
      prevDeriv = derivative;
    }

    if (radius < 1e-12) {
      derivative = safePower <= 1.0 ? derivative + 1.0 : 1.0;
      zx = px;
      zy = py;
      zz = pz;
    } else {
      const safeRadius = radius;
      const rho = Math.sqrt(zx * zx + zy * zy);
      const alpha = Math.atan2(rho, Math.abs(zz));
      const pa = alpha * safePower;
      const sa = Math.sin(pa);
      const ca = Math.cos(pa);
      const sinTp = zz >= 0.0 ? sa : sinPPi * ca - cosPPi * sa;
      const cosTp = zz >= 0.0 ? ca : cosPPi * ca + sinPPi * sa;
      const phi = zx === 0.0 && zy === 0.0 ? 0.0 : Math.atan2(zy, zx);

      derivative = Math.pow(safeRadius, safePower - 1.0) * safePower * derivative + 1.0;

      const zr = Math.pow(safeRadius, safePower);
      const pp = phi * safePower;

      zx = zr * sinTp * Math.cos(pp) + px;
      zy = zr * sinTp * Math.sin(pp) + py;
      zz = zr * cosTp + pz;
    }
    r2 = zx * zx + zy * zy + zz * zz;
    radius = Math.sqrt(r2);
  }

  const pLen = Math.sqrt(px * px + py * py + pz * pz);
  const computeDist = (r: number, deriv: number): number => {
    const safeR = r < 1.0 ? Math.max(0.25, r) : r;
    const factor = r < 1.0 ? 0.3 : 0.8;
    const rawDist = (0.5 * Math.log(safeR) * safeR) / Math.max(1e-10, deriv) * factor;
    return pLen > 1.35 ? Math.min(rawDist, pLen - 1.2) : rawDist;
  };

  const dNext = computeDist(radius, derivative);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeDist(prevRadius, prevDeriv);
  return dPrev + (dNext - dPrev) * sf;
}

function evalMengerSponge64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(1.0, scale);
  let d = Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)) - 1.0;
  let s = 1.0;

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;

  for (let i = 0; i < totalSteps; i++) {
    if (s > 1e15) break;

    const ux = (px * s + 1.0) * 0.5;
    const uy = (py * s + 1.0) * 0.5;
    const uz = (pz * s + 1.0) * 0.5;
    const ax = safeScale * Math.abs((ux - Math.floor(ux)) * 2.0 - 1.0) - 1.0;
    const ay = safeScale * Math.abs((uy - Math.floor(uy)) * 2.0 - 1.0) - 1.0;
    const az = safeScale * Math.abs((uz - Math.floor(uz)) * 2.0 - 1.0) - 1.0;
    s *= safeScale;

    const da = Math.max(ax, ay);
    const db = Math.max(ay, az);
    const dc = Math.max(az, ax);
    const c = (1.0 - Math.min(da, Math.min(db, dc))) / s;

    if (hasBlend && i === n) {
      const nextD = Math.max(d, c);
      d = d + (nextD - d) * sf;
    } else if (c > d) {
      d = c;
    }
  }

  return d;
}

function evalJulia64(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  n: number,
  sf: number
): number {
  let zx = px;
  let zy = py;
  let zz = pz;
  let derivative = 1.0;
  let radius = Math.sqrt(zx * zx + zy * zy + zz * zz);

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let prevRadius = radius;
  let prevDeriv = derivative;
  let escapedEarly = false;

  for (let i = 0; i < totalSteps; i++) {
    if (radius > 4.0 || derivative > 1e150) {
      escapedEarly = true;
      break;
    }

    if (hasBlend && i === n) {
      prevRadius = radius;
      prevDeriv = derivative;
    }

    derivative = Math.max(1e-20, 2.0 * radius * derivative);
    const nx = zx * zx - zy * zy - zz * zz + cx;
    const ny = 2.0 * zx * zy + cy;
    const nz = 2.0 * zx * zz + cz;
    zx = nx;
    zy = ny;
    zz = nz;
    radius = Math.sqrt(zx * zx + zy * zy + zz * zz);
  }

  const pLen = Math.sqrt(px * px + py * py + pz * pz);
  const computeDist = (r: number, deriv: number): number => {
    const safeR = r < 1.0 ? Math.max(0.25, r) : r;
    const factor = r < 1.0 ? 0.2 : 0.5;
    const rawDist = (factor * safeR * Math.log(safeR)) / Math.max(1e-10, deriv);
    return pLen > 2.0
      ? Math.max(-2.0, Math.min(rawDist, pLen - 1.8))
      : Math.max(-2.0, Math.min(rawDist, 2.5));
  };

  const dNext = computeDist(radius, derivative);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeDist(prevRadius, prevDeriv);
  return dPrev + (dNext - dPrev) * sf;
}

function evalSierpinski64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(1.0, scale);
  let zx = px;
  let zy = py;
  let zz = pz;
  const offsetTerm = safeScale - 1.0;

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let lenPrev = 0.0;
  let stepsDone = 0;
  let bailedEarly = false;

  for (let i = 0; i < totalSteps; i++) {
    if (zx * zx + zy * zy + zz * zz > 1e12) {
      bailedEarly = true;
      break;
    }
    if (hasBlend && i === n) {
      lenPrev = Math.sqrt(zx * zx + zy * zy + zz * zz);
    }

    if (zx + zy < 0.0) {
      const t = zx;
      zx = -zy;
      zy = -t;
    }
    if (zx + zz < 0.0) {
      const t = zx;
      zx = -zz;
      zz = -t;
    }
    if (zy + zz < 0.0) {
      const t = zy;
      zy = -zz;
      zz = -t;
    }

    zx = zx * safeScale - offsetTerm;
    zy = zy * safeScale - offsetTerm;
    zz = zz * safeScale - offsetTerm;
    stepsDone = i + 1;
  }

  const lenNext = Math.sqrt(zx * zx + zy * zy + zz * zz);
  const invScaleTotal = Math.pow(safeScale, -stepsDone);
  const dNext = lenNext * invScaleTotal;
  if (!hasBlend || bailedEarly) {
    return dNext;
  }
  const dPrev = lenPrev * invScaleTotal * safeScale;
  return dPrev + (dNext - dPrev) * sf;
}

function evalMandelbox64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  minRadius: number,
  fixedRadius: number,
  n: number,
  sf: number
): number {
  let zx = px;
  let zy = py;
  let zz = pz;
  let scaleFactor = 1.0;
  let scaleBias = 1.0;
  let scaleShift = 0;
  const minR2 = Math.max(1e-30, minRadius * minRadius);
  const fixR2 = Math.max(minR2, fixedRadius * fixedRadius);
  const absScale = Math.abs(scale);

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let dPrev = 0.0;
  let escapedEarly = false;

  for (let i = 0; i < totalSteps; i++) {
    if (zx * zx + zy * zy + zz * zz > 1e4) {
      escapedEarly = true;
      break;
    }
    if (hasBlend && i === n) {
      const lenPrev = Math.sqrt(zx * zx + zy * zy + zz * zz);
      dPrev =
        scaleShift > 0
          ? (lenPrev / scaleFactor) * Math.pow(2, -scaleShift)
          : lenPrev / scaleFactor;
    }

    zx = zx > 1.0 ? 2.0 - zx : zx < -1.0 ? -2.0 - zx : zx;
    zy = zy > 1.0 ? 2.0 - zy : zy < -1.0 ? -2.0 - zy : zy;
    zz = zz > 1.0 ? 2.0 - zz : zz < -1.0 ? -2.0 - zz : zz;

    const r2 = zx * zx + zy * zy + zz * zz;
    if (r2 < minR2) {
      const k = fixR2 / minR2;
      zx *= k;
      zy *= k;
      zz *= k;
      scaleFactor *= k;
    } else if (r2 < fixR2) {
      const k = fixR2 / r2;
      zx *= k;
      zy *= k;
      zz *= k;
      scaleFactor *= k;
    }

    zx = zx * scale + px;
    zy = zy * scale + py;
    zz = zz * scale + pz;
    scaleFactor = scaleFactor * absScale + scaleBias;

    if (scaleFactor > 1e100) {
      scaleFactor *= POW2_NEG256;
      scaleBias *= POW2_NEG256;
      scaleShift += 256;
    }
  }

  const lenNext = Math.sqrt(zx * zx + zy * zy + zz * zz);
  const dNext =
    scaleShift > 0
      ? (lenNext / scaleFactor) * Math.pow(2, -scaleShift)
      : lenNext / scaleFactor;
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  return dPrev + (dNext - dPrev) * sf;
}

function evalApollonian64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(0.05, Math.abs(scale));
  let zx = px;
  let zy = py;
  let zz = pz;
  let scaleFactor = 1.0;
  let scaleShift = 0;

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let dPrev = 0.0;

  for (let i = 0; i < totalSteps; i++) {
    if (hasBlend && i === n) {
      dPrev =
        scaleShift > 0
          ? ((0.25 * Math.abs(zy)) / scaleFactor) * Math.pow(2, -scaleShift)
          : (0.25 * Math.abs(zy)) / scaleFactor;
    }

    const ux = 0.5 * zx + 0.5;
    const uy = 0.5 * zy + 0.5;
    const uz = 0.5 * zz + 0.5;
    zx = -1.0 + 2.0 * (ux - Math.floor(ux));
    zy = -1.0 + 2.0 * (uy - Math.floor(uy));
    zz = -1.0 + 2.0 * (uz - Math.floor(uz));

    const rawR2 = zx * zx + zy * zy + zz * zz;
    const r2 = rawR2 < 1e-30 ? 1e-30 : rawR2;
    let k = safeScale / r2;
    zx *= k;
    zy *= k;
    zz *= k;
    if (k > 1e100) {
      k *= POW2_NEG256;
      scaleShift += 256;
    }
    scaleFactor *= k;

    if (scaleFactor > 1e100) {
      scaleFactor *= POW2_NEG256;
      scaleShift += 256;
    }
  }

  const dNext =
    scaleShift > 0
      ? ((0.25 * Math.abs(zy)) / scaleFactor) * Math.pow(2, -scaleShift)
      : (0.25 * Math.abs(zy)) / scaleFactor;
  if (!hasBlend) {
    return dNext;
  }
  return dPrev + (dNext - dPrev) * sf;
}

function evalFractalDE64Scalars(
  type: number,
  px: number,
  py: number,
  pz: number,
  p1: number,
  p2: number,
  p3: number,
  iterations: number,
  slicerEnabled: boolean,
  slicerOffset: number,
  slicerAxis: number
): number {
  const clampedIter = Math.max(1.0, Math.min(255.0, iterations));
  const n = Math.max(1, Math.floor(clampedIter));
  const sf = smoothstep01(clampedIter - n);

  let d = 10.0;
  switch (type) {
    case 0:
      d = evalMandelbulb64(px, py, pz, p1, n, sf);
      break;
    case 1:
      d = evalMengerSponge64(px, py, pz, p1, n, sf);
      break;
    case 2:
      d = evalJulia64(px, py, pz, p2, p3, 0.1, n, sf);
      break;
    case 3:
      d = evalSierpinski64(px, py, pz, p1, n, sf);
      break;
    case 4:
      d = evalMandelbox64(px, py, pz, p1, p2, p3, n, sf);
      break;
    case 5:
      d = evalApollonian64(px, py, pz, p1, n, sf);
      break;
    default:
      d = 10.0;
      break;
  }

  if (slicerEnabled) {
    const planeDist =
      slicerAxis === 0
        ? px - slicerOffset
        : slicerAxis === 1
          ? py - slicerOffset
          : pz - slicerOffset;
    d = Math.max(d, -planeDist);
  }

  return d;
}

/**
 * Evaluates the exact IEEE-754 float64 signed Distance Estimator (plus optional CSG slicer)
 * for any registered fractal type (0..5) in fractal coordinates.
 */
export function evalFractalDE64(
  type: number,
  p: THREE.Vector3 | readonly [number, number, number],
  params: FractalProbeParams,
  iterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER
): number {
  const [px, py, pz] = toVec3Tuple(p);
  const fallback = FRACTAL_CONFIGS[type.toString()]?.parameters;
  const p1 = params?.param1 ?? fallback?.param1 ?? 1.0;
  const p2 = params?.param2 ?? fallback?.param2 ?? 0.0;
  const p3 = params?.param3 ?? fallback?.param3 ?? 0.0;
  return evalFractalDE64Scalars(
    type,
    px,
    py,
    pz,
    p1,
    p2,
    p3,
    iterations,
    Boolean(slicer?.enabled),
    slicer?.offset ?? 0,
    slicer?.axis ?? 2
  );
}

/**
 * Raymarches a single ray in IEEE-754 float64 fractal space to determine surface hit distance,
 * matching GPU near-clip, hollow-shell secant crossing, and zoom-scaled escape limits.
 */
export function probeRay64(
  type: number,
  origin: THREE.Vector3 | readonly [number, number, number],
  dir: THREE.Vector3 | readonly [number, number, number],
  focusDist: number,
  params: FractalProbeParams,
  iterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: ProbeRayOptions
): RayProbeResult {
  const [ox, oy, oz] = toVec3Tuple(origin);
  const [rawDx, rawDy, rawDz] = toVec3Tuple(dir);
  const dirLen = Math.hypot(rawDx, rawDy, rawDz);
  const safeFocusDist = clampFocusDist(focusDist);

  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(oz) ||
    !Number.isFinite(dirLen) ||
    dirLen === 0
  ) {
    return { hit: false, dist: safeFocusDist, steps: 0, exhausted: false };
  }

  const dx = rawDx / dirLen;
  const dy = rawDy / dirLen;
  const dz = rawDz / dirLen;

  const worldScale = safeFocusDist / 5.0;
  const log2Zoom = Math.log2(5.0 / safeFocusDist);
  const slicerEnabled = Boolean(slicer?.enabled);
  const slicerOffset = slicer?.offset ?? 0;
  const slicerAxis = slicer?.axis ?? 2;

  const fallback = FRACTAL_CONFIGS[type.toString()]?.parameters;
  const p1 = params?.param1 ?? fallback?.param1 ?? 1.0;
  const p2 = params?.param2 ?? fallback?.param2 ?? 0.0;
  const p3 = params?.param3 ?? fallback?.param3 ?? 0.0;

  const itersPerOctave = getItersPerOctave(type, p1);
  // Keep CPU depth probe under ~60us per ray even at 1e12x zoom
  const maxCpuIters = getMaxCpuIters(type);
  const baseIterations = Math.max(1.0, iterations);

  const startLocal = options?.startLocal ?? 0.25;
  const nearClipLocal = options?.nearClipLocal ?? (slicerEnabled ? 0.05 : 0.38);
  const startT = startLocal * worldScale;
  const nearClip = nearClipLocal * worldScale;
  const maxDist = options?.maxDistWorld ?? Math.max(60.0 * worldScale, 50.0);
  const maxSteps = options?.maxSteps ?? 96;
  const eps = 0.0008;
  const posMag = Math.max(1.0, Math.abs(ox) + Math.abs(oy) + Math.abs(oz));
  const minUlpThreshold = posMag * 1e-15;

  let t = startT;
  let prevDist = startT;
  let prevSigned = 0.0;
  let hasPrev = false;
  let steps = 0;

  for (let i = 0; i < maxSteps; i++) {
    const px = ox + dx * t;
    const py = oy + dy * t;
    const pz = oz + dz * t;

    const tLocal = t / worldScale;
    const coneOctaves = Math.max(
      0.0,
      log2Zoom + Math.log2(5.0 / Math.max(0.25, tLocal))
    );
    const iterFloat = Math.min(
      maxCpuIters,
      Math.max(1.0, baseIterations + coneOctaves * itersPerOctave)
    );

    const signedDist = evalFractalDE64Scalars(
      type,
      px,
      py,
      pz,
      p1,
      p2,
      p3,
      iterFloat,
      slicerEnabled,
      slicerOffset,
      slicerAxis
    );
    if (!Number.isFinite(signedDist)) {
      return { hit: false, dist: safeFocusDist, steps: i + 1, exhausted: false };
    }
    const dist = slicerEnabled ? signedDist : Math.abs(signedDist);
    const threshold = Math.max(minUlpThreshold, eps * t);

    if (
      t >= nearClip &&
      hasPrev &&
      prevSigned * signedDist < 0.0 &&
      Math.abs(prevSigned) < 10.0 * Math.max(worldScale, t - prevDist)
    ) {
      const denom = Math.abs(prevSigned) + Math.abs(signedDist);
      const tFrac = denom > 0.0 ? Math.abs(prevSigned) / denom : 0.5;
      const hitT = prevDist + (t - prevDist) * tFrac;
      if (hitT < nearClip && !slicerEnabled) {
        t = nearClip + 0.04 * worldScale;
        hasPrev = false;
        steps = i + 1;
        continue;
      }
      return { hit: true, dist: hitT, steps: i + 1, exhausted: false };
    }

    if (dist < threshold) {
      if (t < nearClip && !slicerEnabled) {
        t += Math.max(0.05 * worldScale, dist);
        hasPrev = false;
        steps = i + 1;
        continue;
      }
      return { hit: true, dist: t, steps: i + 1, exhausted: false };
    }

    prevDist = t;
    prevSigned = signedDist;
    hasPrev = true;
    const stepCap = t < 20.0 * worldScale ? Math.max(0.25 * worldScale, 0.25 * t) : dist * 0.9;
    t += Math.min(stepCap, Math.max(threshold * 0.25, dist));
    steps = i + 1;

    if (t > maxDist) {
      return { hit: false, dist: t, steps, exhausted: false };
    }
  }

  return { hit: false, dist: t, steps, exhausted: true };
}

/**
 * Evaluates unsigned wall clearance at `pos` using cone-matched CPU iterations
 * (`|signedDE|` when slicer is off, or signed distance when slicer is on).
 */
export function evalClearance64(
  type: number,
  pos: THREE.Vector3 | readonly [number, number, number],
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  tLocalOverride = 0.40
): number {
  const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
  const iter = computeCpuIterAtLocal(type, focusDist, baseIterations, p1, tLocalOverride);
  const signed = evalFractalDE64(type, pos, params, iter, slicer);
  return slicer?.enabled ? signed : Math.abs(signed);
}

const TETRA_K1: Vec3Tuple = [1, -1, -1];
const TETRA_K2: Vec3Tuple = [-1, -1, 1];
const TETRA_K3: Vec3Tuple = [-1, 1, -1];
const TETRA_K4: Vec3Tuple = [1, 1, 1];
const INV_SQRT3 = 1 / Math.sqrt(3);

function computeClearanceGradient(
  type: number,
  pos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig,
  h: number,
  tLocalOverride = 0.40
): Vec3Tuple {
  const step = h * INV_SQRT3;
  const d1 = evalClearance64(
    type,
    [pos[0] + TETRA_K1[0] * step, pos[1] + TETRA_K1[1] * step, pos[2] + TETRA_K1[2] * step],
    focusDist,
    params,
    baseIterations,
    slicer,
    tLocalOverride
  );
  const d2 = evalClearance64(
    type,
    [pos[0] + TETRA_K2[0] * step, pos[1] + TETRA_K2[1] * step, pos[2] + TETRA_K2[2] * step],
    focusDist,
    params,
    baseIterations,
    slicer,
    tLocalOverride
  );
  const d3 = evalClearance64(
    type,
    [pos[0] + TETRA_K3[0] * step, pos[1] + TETRA_K3[1] * step, pos[2] + TETRA_K3[2] * step],
    focusDist,
    params,
    baseIterations,
    slicer,
    tLocalOverride
  );
  const d4 = evalClearance64(
    type,
    [pos[0] + TETRA_K4[0] * step, pos[1] + TETRA_K4[1] * step, pos[2] + TETRA_K4[2] * step],
    focusDist,
    params,
    baseIterations,
    slicer,
    tLocalOverride
  );
  const scale = Math.sqrt(3) / (4.0 * Math.max(1e-30, h));
  return [
    (TETRA_K1[0] * d1 + TETRA_K2[0] * d2 + TETRA_K3[0] * d3 + TETRA_K4[0] * d4) * scale,
    (TETRA_K1[1] * d1 + TETRA_K2[1] * d2 + TETRA_K3[1] * d3 + TETRA_K4[1] * d4) * scale,
    (TETRA_K1[2] * d1 + TETRA_K2[2] * d2 + TETRA_K3[2] * d3 + TETRA_K4[2] * d4) * scale,
  ];
}

function getUlpFloor(pos: readonly [number, number, number]): number {
  const posMag = Math.max(1.0, Math.abs(pos[0]), Math.abs(pos[1]), Math.abs(pos[2]));
  return 32.0 * Number.EPSILON * posMag;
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
  slicer: SlicerProbeConfig = DEFAULT_SLICER
): Vec3Tuple {
  const D = clampFocusDist(focusDist);
  const targetClear = 0.08 * D;
  const dCand = evalClearance64(type, candidatePos, D, params, baseIterations, slicer);
  if (dCand >= targetClear) {
    return candidatePos;
  }

  const dPrev = evalClearance64(type, prevPos, D, params, baseIterations, slicer);
  if (dPrev <= targetClear) {
    return candidatePos;
  }

  const ulpFloor = getUlpFloor(candidatePos);
  if (ulpFloor > 0.03 * D || (type === 1 && D < 2e-12)) {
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
    h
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
  const dNudged = evalClearance64(type, nudged, D, params, baseIterations, slicer);
  return dNudged > dCand ? nudged : candidatePos;
}

/**
 * Resolves a context-aware orbit session (macro turntable, deep surface anchor, or
 * interior/enclosed look-around) from a single CPU geometry probe at drag start.
 */
export function resolveOrbitSession(
  type: number,
  cam: CameraState64,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER
): OrbitSessionResult {
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = [cam.position[0], cam.position[1], cam.position[2]];
  const { right, up, forward } = getCameraBasis(cam.rotation);
  const cfg = FRACTAL_CONFIGS[type.toString()];
  const p1 = params?.param1 ?? cfg?.parameters.param1 ?? 1.0;

  const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1);
  const rawDEAtEye = evalFractalDE64(type, C, params, eyeIter, slicer);
  const insideHollowShell = !slicer.enabled && (type === 0 || type === 2) && rawDEAtEye < -1e-5 * D;

  const forwardTuple: Vec3Tuple = [forward.x, forward.y, forward.z];
  const centerHit = probeRay64(type, C, forwardTuple, D, params, baseIterations, slicer);

  if (insideHollowShell) {
    return { mode: 'look', anchor: C, isInside: true };
  }

  // Enclosure check using close startLocal/nearClipLocal and 45-deg diagonal lateral rays
  const enclosureOpts: ProbeRayOptions = {
    startLocal: 0.005,
    nearClipLocal: 0.0,
    maxDistWorld: 1.2 * D,
    maxSteps: 48,
  };
  const backHit = probeRay64(
    type,
    C,
    [-forward.x, -forward.y, -forward.z],
    D,
    params,
    baseIterations,
    slicer,
    enclosureOpts
  );

  const diagHits: number[] = [];
  let diagHitsUnder09D = 0;
  let diagHitsUnder065D = 0;
  for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
    const dir: Vec3Tuple = [
      (right.x * sx + up.x * sy) * Math.SQRT1_2,
      (right.y * sx + up.y * sy) * Math.SQRT1_2,
      (right.z * sx + up.z * sy) * Math.SQRT1_2,
    ];
    const dh = probeRay64(type, C, dir, D, params, baseIterations, slicer, enclosureOpts);
    if (dh.hit) {
      diagHits.push(dh.dist);
      if (dh.dist <= 0.9 * D) diagHitsUnder09D++;
      if (dh.dist <= 0.65 * D) diagHitsUnder065D++;
    }
  }

  let medianDiagDist = Infinity;
  if (diagHits.length > 0) {
    diagHits.sort((a, b) => a - b);
    const mid = Math.floor(diagHits.length / 2);
    medianDiagDist =
      diagHits.length % 2 === 1
        ? diagHits[mid]
        : 0.5 * (diagHits[mid - 1] + diagHits[mid]);
  }

  const enclosed =
    (backHit.hit && backHit.dist <= 0.6 * D && diagHitsUnder09D >= 2) ||
    (diagHitsUnder065D >= 3 && (!centerHit.hit || centerHit.dist > 1.35 * medianDiagDist));

  if (enclosed) {
    return { mode: 'look', anchor: C, isInside: true };
  }

  let surfaceAnchor: Vec3Tuple;
  if (centerHit.hit) {
    surfaceAnchor = [
      C[0] + forward.x * centerHit.dist,
      C[1] + forward.y * centerHit.dist,
      C[2] + forward.z * centerHit.dist,
    ];
  } else {
    let bestDist = Infinity;
    let bestDir: THREE.Vector3 | null = null;
    const unitRot = normalizeQuaternion(cam.rotation);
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
        slicer
      );
      if (h.hit && h.dist < bestDist) {
        bestDist = h.dist;
        bestDir = dir;
      }
    }
    if (bestDir !== null) {
      surfaceAnchor = [
        C[0] + bestDir.x * bestDist,
        C[1] + bestDir.y * bestDist,
        C[2] + bestDir.z * bestDist,
      ];
    } else {
      surfaceAnchor = [
        C[0] + forward.x * D,
        C[1] + forward.y * D,
        C[2] + forward.z * D,
      ];
    }
  }

  const surfaceAnchorDist = Math.hypot(
    surfaceAnchor[0] - C[0],
    surfaceAnchor[1] - C[1],
    surfaceAnchor[2] - C[2]
  );

  let wMacro = 0.0;
  if (!(type === 5 && !slicer.enabled)) {
    const D0 = 5.0 / (cfg?.zoom ?? 1.0);
    const macroOrigin: Vec3Tuple = [0, 0, 0];
    if (slicer.enabled) {
      const clampedAxis = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
      macroOrigin[clampedAxis] = Math.max(-2.0, Math.min(2.0, slicer.offset));
    }

    const cRelX = C[0] - macroOrigin[0];
    const cRelY = C[1] - macroOrigin[1];
    const cRelZ = C[2] - macroOrigin[2];
    const cRelLen = Math.hypot(cRelX, cRelY, cRelZ);
    const aheadProj = -(cRelX * forward.x + cRelY * forward.y + cRelZ * forward.z);

    if (aheadProj > 0.0) {
      const perpDist = Math.hypot(
        cRelX + forward.x * aheadProj,
        cRelY + forward.y * aheadProj,
        cRelZ + forward.z * aheadProj
      );
      const effectiveDist = Math.min(D, cRelLen, surfaceAnchorDist * 1.4);
      const scaleRatio = effectiveDist / Math.max(1e-12, D0);
      const wScale = smoothstep01((scaleRatio - 0.22) / (0.65 - 0.22));
      const wAlign = 1.0 - smoothstep01((perpDist / Math.max(D, 1e-6) - 0.35) / (0.75 - 0.35));
      wMacro = wScale * wAlign;
    }

    const anchor: Vec3Tuple = [
      surfaceAnchor[0] + (macroOrigin[0] - surfaceAnchor[0]) * wMacro,
      surfaceAnchor[1] + (macroOrigin[1] - surfaceAnchor[1]) * wMacro,
      surfaceAnchor[2] + (macroOrigin[2] - surfaceAnchor[2]) * wMacro,
    ];
    return {
      mode: wMacro >= 0.5 ? 'turntable' : 'surface',
      anchor,
      isInside: false,
    };
  }

  return { mode: 'surface', anchor: surfaceAnchor, isInside: false };
}

/**
 * Computes a double-click / double-tap dive or thin-membrane phase-through target
 * along pointer ray `dRay` without changing camera orientation (zero holonomy roll drift).
 */
export function computeDiveTarget(
  type: number,
  cam: CameraState64,
  dRay: THREE.Vector3 | readonly [number, number, number],
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER
): DiveTargetResult | null {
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

  const hit = probeRay64(type, C, [rx, ry, rz], D, params, baseIterations, slicer);

  // Open sky vs portal tunnel dive when close to geometry (and destination stays near structure)
  if (!hit.hit && !hit.exhausted) {
    const cClear = evalClearance64(type, C, D, params, baseIterations, slicer);
    if (cClear < 0.85 * D) {
      const DNext = clampFocusDist(D * 0.65);
      const step = 0.65 * D;
      const candPos: Vec3Tuple = [C[0] + rx * step, C[1] + ry * step, C[2] + rz * step];
      const candClear = evalClearance64(type, candPos, DNext, params, baseIterations, slicer);
      if (DNext < D * 0.99 && candClear > 0.04 * DNext && candClear < 0.85 * DNext) {
        return {
          cam: { position: candPos, rotation: unitRot, focusDist: DNext },
          kind: 'dive',
        };
      }
    }
    return null;
  }

  const hitDist = hit.hit ? hit.dist : Math.min(hit.dist * 0.5, D);
  const pHit: Vec3Tuple = [C[0] + rx * hitDist, C[1] + ry * hitDist, C[2] + rz * hitDist];

  const allowPhaseThrough =
    hitDist < 0.45 * D &&
    !slicer.enabled &&
    ulpFloor <= 0.03 * D &&
    !(type === 1 && D < 2e-12);

  if (allowPhaseThrough) {
    const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
    const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1);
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
      const iterK = computeCpuIterAtLocal(type, D, baseIterations, p1, tLocal);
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
      let refinedPos: Vec3Tuple = bestPos;
      const targetClear = 0.10 * D;
      const h = Math.max(getUlpFloor(refinedPos), 0.015 * D);
      for (let nudge = 0; nudge < 2; nudge++) {
        const curC = evalClearance64(type, refinedPos, D, params, baseIterations, slicer);
        if (curC >= targetClear) break;
        const [gx, gy, gz] = computeClearanceGradient(
          type,
          refinedPos,
          D,
          params,
          baseIterations,
          slicer,
          h
        );
        const gNorm = Math.hypot(gx, gy, gz);
        if (!Number.isFinite(gNorm) || gNorm <= 1e-20) break;
        const deficit = targetClear - curC;
        const step = Math.min(deficit, (0.5 * deficit) / Math.max(1.0, gNorm));
        const inv = step / gNorm;
        const nextCand: Vec3Tuple = [
          refinedPos[0] + gx * inv,
          refinedPos[1] + gy * inv,
          refinedPos[2] + gz * inv,
        ];
        if (evalClearance64(type, nextCand, D, params, baseIterations, slicer) > curC) {
          refinedPos = nextCand;
        } else {
          break;
        }
      }
      const DNext = clampFocusDist(D * 0.72);
      return {
        cam: { position: refinedPos, rotation: unitRot, focusDist: DNext },
        kind: 'phase',
      };
    }

    // Solid-wall fallback when no interior cavity exists behind the surface
    const standoff = clampFocusDist(Math.min(D * 0.65, hitDist * 0.62));
    const fallbackPos: Vec3Tuple = [
      pHit[0] - forward.x * standoff,
      pHit[1] - forward.y * standoff,
      pHit[2] - forward.z * standoff,
    ];
    if (
      standoff < D * 0.98 &&
      evalClearance64(type, fallbackPos, standoff, params, baseIterations, slicer) >= 0.02 * standoff
    ) {
      return {
        cam: { position: fallbackPos, rotation: unitRot, focusDist: standoff },
        kind: 'dive',
      };
    }
    return null;
  }

  // Normal radial feature dive
  if (D <= MIN_FOCUS_DIST * (1 + 1e-9)) {
    return null;
  }
  const DNext = clampFocusDist(Math.min(D * 0.32, hitDist * 0.38));
  const nextPos: Vec3Tuple = [
    pHit[0] - forward.x * DNext,
    pHit[1] - forward.y * DNext,
    pHit[2] - forward.z * DNext,
  ];
  if (evalClearance64(type, nextPos, DNext, params, baseIterations, slicer) >= 0.02 * DNext) {
    return {
      cam: { position: nextPos, rotation: unitRot, focusDist: DNext },
      kind: 'dive',
    };
  }
  const rayBackPos: Vec3Tuple = [
    pHit[0] - rx * DNext,
    pHit[1] - ry * DNext,
    pHit[2] - rz * DNext,
  ];
  if (evalClearance64(type, rayBackPos, DNext, params, baseIterations, slicer) >= 0.02 * DNext) {
    return {
      cam: { position: rayBackPos, rotation: unitRot, focusDist: DNext },
      kind: 'dive',
    };
  }
  return null;
}
