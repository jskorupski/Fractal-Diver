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
export const INSPECT_FOCAL_LENGTH = 1.5;

/**
 * Computes the camera lens focal length (`z` in `normalize(vec3(uv, focal))`):
 * - **Inspect** mode uses studio telephoto framing (`1.5`, ~36.9° vFOV) with minimal distortion.
 * - **Fly** mode widens smoothly (`0.90` landscape ~58° vFOV / ~84° hFOV, aspect-compensated
 *   down to `0.70` on portrait phones ~71° vFOV / ~37° hFOV) for clear spatial navigation.
 */
export function getCameraFocalLength(
  navMode: 'inspect' | 'fly',
  width?: number,
  height?: number
): number {
  if (navMode !== 'fly') return INSPECT_FOCAL_LENGTH;
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 16;
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 10;
  const aspect = w / h;
  return aspect >= 1.0 ? 0.9 : Math.max(0.7, 0.9 * Math.sqrt(aspect));
}

export const PRECISION_HYSTERESIS_LOW = 1800;
export const PRECISION_HYSTERESIS_HIGH = 2400;

export type Vec3Tuple = [number, number, number];

export interface CameraState64 {
  position: Vec3Tuple;
  rotation: THREE.Quaternion;
  focusDist: number;
  focalLength?: number;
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

export interface SlicerViewPlane {
  origin: Vec3Tuple;
  forward: Vec3Tuple;
  depth: number;
}

export interface SlicerProbeConfig {
  enabled: boolean;
  offset: number;
  axis: number;
  viewPlane?: SlicerViewPlane;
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
  focalLength?: number;
}

export interface OrbitSessionResult {
  mode: 'turntable' | 'surface' | 'cavity' | 'look';
  anchor: Vec3Tuple;
  isInside: boolean;
  pivotDist: number;
  refDepth: number;
  nearDepth: number;
  eyeClearance: number;
  macroWeight: number;
}

export interface DiveTargetResult {
  cam: CameraState64;
  kind: 'dive' | 'phase';
}

export interface StepInsideOptions {
  allowOriginFallback?: boolean;
  focalLength?: number;
}

export interface StepInsideResult {
  cam: CameraState64;
  kind: 'phase';
  disableSlicer: boolean;
}

export interface FlyStepResult {
  cam: CameraState64;
  isInside: boolean;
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

export const PRECISION_CUSHION_RATIO = 5.0;

/**
 * Returns the clean interactive minimum `focusDist` before floating-point precision
 * softens geometry, accounting for coordinate magnitude `max(1, |origin|)` and fractal
 * arithmetic regime (`72-bit tf` Menger Sponge vs `47-bit df64` fractals).
 */
export function getPrecisionMinFocusDist(
  type: number,
  position: THREE.Vector3 | readonly [number, number, number]
): number {
  const [px, py, pz] = toVec3Tuple(position);
  const maxCoord = Math.max(
    1.0,
    Number.isFinite(px) ? Math.abs(px) : 0,
    Number.isFinite(py) ? Math.abs(py) : 0,
    Number.isFinite(pz) ? Math.abs(pz) : 0
  );
  // Menger Sponge uses 72-bit triple-float modular folding (razor-sharp through 1e13x inside [-2,2]^3).
  // Other fractals use 47-bit df64 (1 ULP ~ 1.42e-14 * maxCoord), staying crisp up to
  // ~2.5e12x / maxCoord (focusDist >= 2e-12 * maxCoord) before normal stencils soften.
  return type === 1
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
  precisionMinD: number
): number {
  if (!Number.isFinite(inwardDeltaLog) || inwardDeltaLog <= 0) return inwardDeltaLog;
  const minD = clampFocusDist(precisionMinD);
  if (!Number.isFinite(curFocusDist) || curFocusDist <= minD * (1 + 1e-6)) {
    return 0;
  }
  const cushionStartD = minD * PRECISION_CUSHION_RATIO;
  if (curFocusDist >= cushionStartD) {
    return inwardDeltaLog;
  }
  const t = Math.max(
    0,
    Math.min(1, Math.log(curFocusDist / minD) / Math.log(PRECISION_CUSHION_RATIO))
  );
  const damp = 0.08 + 0.92 * t * t;
  const maxInward = Math.max(0, Math.log(curFocusDist / minD));
  return Math.min(maxInward, inwardDeltaLog * damp);
}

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

function toFiniteVec3Tuple(
  v: THREE.Vector3 | readonly [number, number, number],
  fallback: Vec3Tuple = [0, 0, 0]
): Vec3Tuple {
  const [x, y, z] = toVec3Tuple(v);
  return [
    Number.isFinite(x) ? x : fallback[0],
    Number.isFinite(y) ? y : fallback[1],
    Number.isFinite(z) ? z : fallback[2],
  ];
}

/**
 * Computes the camera-aligned `View` Peel (`axis === 3`) cut plane depth in fractal units,
 * matching WGSL `max(0.42, 5.0 + slicerOffset * 2.5) * uniformWorldScale` bit-for-bit.
 */
export function getViewPeelDepthFrac(offset: number, focusDist: number): number {
  const fOff = Math.fround(Number.isFinite(offset) ? offset : 0);
  const peelWorld = Math.max(0.42, 5.0 + fOff * 2.5);
  return peelWorld * (clampFocusDist(focusDist) / 5.0);
}

/**
 * Attaches the camera-aligned peel plane (`viewPlane`) to `slicer` when `axis === 3`
 * so all CPU DE probes, orbit anchors, and zoom/pan cushions match WGSL View Peel.
 */
export function resolveSlicerForCamera(
  slicer: SlicerProbeConfig | undefined,
  cam: CameraState64
): SlicerProbeConfig {
  if (!slicer?.enabled || slicer.axis !== 3) {
    return slicer ?? DEFAULT_SLICER;
  }
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  return {
    enabled: true,
    offset: slicer.offset,
    axis: 3,
    viewPlane: {
      origin: toFiniteVec3Tuple(cam.position),
      forward: [forward.x, forward.y, forward.z],
      depth: getViewPeelDepthFrac(slicer.offset, cam.focusDist),
    },
  };
}

function getMacroOrigin(slicer: SlicerProbeConfig = DEFAULT_SLICER): Vec3Tuple {
  const origin: Vec3Tuple = [0, 0, 0];
  if (slicer?.enabled && slicer.axis !== 3) {
    const clampedAxis = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
    const rawOffset =
      typeof slicer.offset === 'number' && Number.isFinite(slicer.offset) ? slicer.offset : 0;
    origin[clampedAxis] = Math.max(-2.0, Math.min(2.0, rawOffset));
  }
  return origin;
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
  const pos = toFiniteVec3Tuple(cam.position);
  const offset = new THREE.Vector3(
    pos[0] + forward.x * focusDist,
    pos[1] + forward.y * focusDist,
    pos[2] + forward.z * focusDist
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
  const [ox, oy, oz] = toFiniteVec3Tuple(view.offset);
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
          position: toFiniteVec3Tuple(current.position),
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
        ? toFiniteVec3Tuple(updates.position, baseCam.position)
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

  if (updates.offset === undefined) {
    // Avoid float64 cancellation when rotating/zooming without an explicit offset at large
    // coordinates & MIN_FOCUS_DIST: (pos + oldFwd * oldD) - newFwd * nextD === pos + (oldFwd * oldD - newFwd * nextD).
    const nextFocusDist =
      updates.zoom !== undefined ? clampFocusDist(5.0 / clampZoom(updates.zoom)) : baseCam.focusDist;
    const oldFwd = getCameraBasis(baseCam.rotation).forward;
    const newFwd = getCameraBasis(nextRot).forward;
    const nextCam: CameraState64 = {
      position: [
        baseCam.position[0] + (oldFwd.x * baseCam.focusDist - newFwd.x * nextFocusDist),
        baseCam.position[1] + (oldFwd.y * baseCam.focusDist - newFwd.y * nextFocusDist),
        baseCam.position[2] + (oldFwd.z * baseCam.focusDist - newFwd.z * nextFocusDist),
      ],
      rotation: nextRot,
      focusDist: nextFocusDist,
    };
    const syncedLegacy = cameraToLegacy(nextCam);
    return {
      ...nextCam,
      zoom: syncedLegacy.zoom,
      offset: syncedLegacy.offset,
    };
  }

  const prevLegacy = cameraToLegacy(baseCam);
  const nextZoom =
    updates.zoom !== undefined ? clampZoom(updates.zoom) : prevLegacy.zoom;
  const nextOffset = toFiniteVec3Tuple(updates.offset, [
    prevLegacy.offset.x,
    prevLegacy.offset.y,
    prevLegacy.offset.z,
  ]);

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
      return 10.0;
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

function getMaxCpuIters(type: number, param1: number = 2.0): number {
  if (type === 0) {
    const mbScale = 3.0 / Math.max(0.85, Math.log2(Math.max(1.5, param1)));
    return Math.min(96, Math.max(42, Math.round(42 * mbScale)));
  }
  if (type === 1) return 64;
  if (type === 2) return 560;
  if (type === 3) {
    return Math.min(160, Math.max(64, Math.round(64 / Math.max(0.32, Math.log2(Math.max(1.25, param1))))));
  }
  if (type === 4) return 80;
  if (type === 5) return 56;
  return 64;
}

function resolveFocalOctaves(focalLength = INSPECT_FOCAL_LENGTH): number {
  const safeFocal =
    typeof focalLength === 'number' && Number.isFinite(focalLength)
      ? Math.max(0.25, focalLength)
      : INSPECT_FOCAL_LENGTH;
  return Math.log2(safeFocal / INSPECT_FOCAL_LENGTH);
}

function computeCpuIterAtLocal(
  type: number,
  focusDist: number,
  baseIterations: number,
  param1: number,
  tLocal = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH
): number {
  const safeD = clampFocusDist(focusDist);
  const coneOctaves = Math.max(
    0.0,
    Math.log2(5.0 / safeD) + Math.log2(5.0 / Math.max(0.25, tLocal)) + resolveFocalOctaves(focalLength)
  );
  return Math.min(
    getMaxCpuIters(type, param1),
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
  param1: number,
  focalLength = INSPECT_FOCAL_LENGTH
): number {
  return computeCpuIterAtLocal(type, focusDist, baseIterations, param1, 0.40, focalLength);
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
  tilt: number,
  morph: number,
  n: number,
  sf: number
): number {
  const safePower = Math.max(1.0, Math.min(24.0, power));
  const safeMorph = Math.max(-1.0, Math.min(1.0, morph));
  const absMorph = Math.abs(safeMorph);
  const cMix = 1.0 - absMorph;
  const hasMorph = absMorph > 1e-12;
  const cx = hasMorph ? px * cMix + 0.4375 * safeMorph : px;
  const cy = hasMorph ? py * cMix - 0.3125 * safeMorph : py;
  const cz = hasMorph ? pz * cMix + 0.25 * safeMorph : pz;
  const hasTilt = Math.abs(tilt) > 1e-12;
  const cT = Math.cos(tilt);
  const sT = Math.sin(tilt);
  let zx = px;
  let zy = py;
  let zz = pz;
  let derivative = 1.0;
  let derivBias = cMix;
  let derivShift = 0;
  let r2 = zx * zx + zy * zy + zz * zz;
  let radius = Math.sqrt(r2);

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let prevRadius = radius;
  let prevDeriv = derivative;
  let prevDerivShift = derivShift;
  let escapedEarly = false;
  const isIntPow = Math.abs(safePower - Math.round(safePower)) < 1e-12;
  const intPow = Math.round(safePower);
  const sinPPi = isIntPow ? 0.0 : Math.sin(safePower * Math.PI);
  const cosPPi = isIntPow ? (Math.abs(intPow) % 2 === 0 ? 1.0 : -1.0) : Math.cos(safePower * Math.PI);

  for (let i = 0; i < totalSteps; i++) {
    if (radius > 4.0) {
      escapedEarly = true;
      break;
    }

    if (hasBlend && i === n) {
      prevRadius = radius;
      prevDeriv = derivative;
      prevDerivShift = derivShift;
    }

    if (derivative > 1e100) {
      derivative *= POW2_NEG256;
      derivBias *= POW2_NEG256;
      derivShift += 256;
    }

    if (radius < 1e-12) {
      derivative = Math.max(1e-20, safePower <= 1.0 ? derivative + derivBias : derivBias);
      zx = cx;
      zy = cy;
      zz = cz;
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

      derivative = Math.max(1e-20, Math.pow(safeRadius, safePower - 1.0) * safePower * derivative + derivBias);

      const zr = Math.pow(safeRadius, safePower);
      const pp = phi * safePower;

      const vx = zr * sinTp * Math.cos(pp);
      let vy = zr * sinTp * Math.sin(pp);
      let vz = zr * cosTp;
      if (hasTilt) {
        const ny = vy * cT - vz * sT;
        const nz = vy * sT + vz * cT;
        vy = ny;
        vz = nz;
      }
      zx = vx + cx;
      zy = vy + cy;
      zz = vz + cz;
    }
    r2 = zx * zx + zy * zy + zz * zz;
    radius = Math.sqrt(r2);
  }

  const pLen = Math.sqrt(px * px + py * py + pz * pz);
  const computeDist = (r: number, deriv: number, shift: number): number => {
    const safeR = r < 1.0 ? Math.max(0.25, r) : r;
    const factor = r < 1.0 ? 0.3 : 0.8;
    const baseDist = ((0.5 * Math.log(safeR) * safeR) / Math.max(1e-10, deriv)) * factor;
    const rawDist = shift > 0 ? baseDist * Math.pow(2, -shift) : baseDist;
    return pLen > 2.2
      ? Math.max(-2.0, Math.min(rawDist, pLen - 2.05))
      : Math.max(-2.0, Math.min(2.5, rawDist));
  };

  const dNext = computeDist(radius, derivative, derivShift);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeDist(prevRadius, prevDeriv, prevDerivShift);
  return dPrev + (dNext - dPrev) * sf;
}

function evalMengerSponge64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  carve: number,
  phaseShift: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(1.0, scale);
  const effCarve = Math.max(0.0, Math.min(carve, Math.max(0.5, safeScale - 2.0)));
  let d = Math.max(Math.abs(px), Math.abs(py), Math.abs(pz)) - 1.0;
  let s = 1.0;

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;

  for (let i = 0; i < totalSteps; i++) {
    if (s > 1e15) break;

    const ux = (px * s + 1.0) * 0.5 + phaseShift;
    const uy = (py * s + 1.0) * 0.5 + phaseShift;
    const uz = (pz * s + 1.0) * 0.5 + phaseShift;
    const ax = safeScale * Math.abs((ux - Math.floor(ux)) * 2.0 - 1.0) - 1.0;
    const ay = safeScale * Math.abs((uy - Math.floor(uy)) * 2.0 - 1.0) - 1.0;
    const az = safeScale * Math.abs((uz - Math.floor(uz)) * 2.0 - 1.0) - 1.0;
    s *= safeScale;

    const da = Math.max(ax, ay);
    const db = Math.max(ay, az);
    const dc = Math.max(az, ax);
    const c = (effCarve - Math.min(da, Math.min(db, dc))) / s;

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
  let derivShift = 0;
  let radius = Math.sqrt(zx * zx + zy * zy + zz * zz);

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let prevRadius = radius;
  let prevDeriv = derivative;
  let prevDerivShift = derivShift;
  let escapedEarly = false;

  for (let i = 0; i < totalSteps; i++) {
    if (radius > 4.0) {
      escapedEarly = true;
      break;
    }

    if (hasBlend && i === n) {
      prevRadius = radius;
      prevDeriv = derivative;
      prevDerivShift = derivShift;
    }

    if (derivative > 1e100) {
      derivative *= POW2_NEG256;
      derivShift += 256;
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
  const computeDist = (r: number, deriv: number, shift: number): number => {
    const safeR = r < 1.0 ? Math.max(0.25, r) : r;
    const factor = r < 1.0 ? 0.2 : 0.5;
    const baseDist = (factor * safeR * Math.log(safeR)) / Math.max(1e-10, deriv);
    const rawDist = shift > 0 ? baseDist * Math.pow(2, -shift) : baseDist;
    return pLen > 2.0
      ? Math.max(-2.0, Math.min(rawDist, pLen - 1.8))
      : Math.max(-2.0, Math.min(rawDist, 2.5));
  };

  const dNext = computeDist(radius, derivative, derivShift);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeDist(prevRadius, prevDeriv, prevDerivShift);
  return dPrev + (dNext - dPrev) * sf;
}

function evalSierpinski64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  twist: number,
  apexStretch: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(1.0, scale);
  const hasRot = Math.abs(twist) > 1e-12;
  const cA = Math.cos(twist);
  const sA = Math.sin(twist) * 0.5773502691896258;
  const kD = (1.0 - cA) / 3.0;
  let zx = px;
  let zy = py;
  let zz = pz;
  const offsetTerm = safeScale - 1.0;
  const offZ = offsetTerm * Math.max(0.5, Math.min(1.5, apexStretch));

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

    if (hasRot) {
      const dS = (zx + zy + zz) * kD;
      const nx = zx * cA + (zz - zy) * sA + dS;
      const ny = zy * cA + (zx - zz) * sA + dS;
      const nz = zz * cA + (zy - zx) * sA + dS;
      zx = nx;
      zy = ny;
      zz = nz;
    }

    zx = zx * safeScale - offsetTerm;
    zy = zy * safeScale - offsetTerm;
    zz = zz * safeScale - offZ;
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
  let didIter = false;

  for (let i = 0; i < totalSteps; i++) {
    if (zx * zx + zy * zy + zz * zz > 1e4) {
      escapedEarly = true;
      break;
    }
    didIter = true;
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
  const dNext = didIter
    ? scaleShift > 0
      ? (lenNext / scaleFactor) * Math.pow(2, -scaleShift)
      : lenNext / scaleFactor
    : Math.max(0.0, lenNext - 20.0);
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
  twist: number,
  cellShift: number,
  n: number,
  sf: number
): number {
  const safeScale = Math.max(0.05, Math.abs(scale));
  const hasTwist = Math.abs(twist) > 1e-12;
  const hasShift = Math.abs(cellShift) > 1e-12;
  const canPeriod2 = !hasTwist && !hasShift;
  const cT = Math.cos(twist);
  const sT = Math.sin(twist);
  const hSh = 0.5 + 0.5 * cellShift;
  let zx = px;
  let zy = py;
  let zz = pz;
  let scaleFactor = 1.0;
  let scaleShift = 0;

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let dPrev = 0.0;
  let brokePeriod2 = false;

  for (let i = 0; i < totalSteps; i++) {
    if (hasBlend && i === n) {
      dPrev =
        scaleShift > 0
          ? ((0.25 * Math.abs(zy)) / scaleFactor) * Math.pow(2, -scaleShift)
          : (0.25 * Math.abs(zy)) / scaleFactor;
    }

    const ux = 0.5 * zx + hSh;
    const uy = 0.5 * zy + 0.5;
    const uz = 0.5 * zz + hSh;
    zx = -1.0 + 2.0 * (ux - Math.floor(ux));
    zy = -1.0 + 2.0 * (uy - Math.floor(uy));
    zz = -1.0 + 2.0 * (uz - Math.floor(uz));
    const maxFolded = Math.max(Math.abs(zx), Math.abs(zy), Math.abs(zz));

    const rawR2 = zx * zx + zy * zy + zz * zz;
    const r2 = rawR2 < 1e-30 ? 1e-30 : rawR2;
    let k = safeScale / r2;
    zx *= k;
    zy *= k;
    zz *= k;
    if (hasTwist) {
      const ny = zy * cT - zz * sT;
      const nz = zy * sT + zz * cT;
      zy = ny;
      zz = nz;
    }
    if (k > 1e100) {
      k *= POW2_NEG256;
      scaleShift += 256;
    }
    scaleFactor *= k;

    if (scaleFactor > 1e100) {
      scaleFactor *= POW2_NEG256;
      scaleShift += 256;
    }

    if (
      canPeriod2 &&
      i < n - 1 &&
      maxFolded < 0.9995 &&
      Math.max(Math.abs(zx), Math.abs(zy), Math.abs(zz)) < 0.9995
    ) {
      brokePeriod2 = true;
      break;
    }
  }

  const dNext =
    scaleShift > 0
      ? ((0.25 * Math.abs(zy)) / scaleFactor) * Math.pow(2, -scaleShift)
      : (0.25 * Math.abs(zy)) / scaleFactor;
  if (!hasBlend || brokePeriod2) {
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
  slicerAxis: number,
  viewPlane?: SlicerViewPlane
): number {
  // Quantize uniform parameters and slicer offset to f32 to match GPU uniform packing bit-for-bit
  const fp1 = Math.fround(p1);
  const fp2 = Math.fround(p2);
  const fp3 = Math.fround(p3);
  const fSlicerOffset = Math.fround(slicerOffset);

  const safeIter = Number.isNaN(iterations) ? 1.0 : iterations;
  const clampedIter = Math.max(1.0, Math.min(getMaxCpuIters(type, fp1), safeIter));
  const n = Math.max(1, Math.floor(clampedIter));
  const sf = smoothstep01(clampedIter - n);

  let d =
    type === 0
      ? evalMandelbulb64(px, py, pz, fp1, fp2, fp3, n, sf)
      : type === 1
        ? evalMengerSponge64(px, py, pz, fp1, fp2, fp3, n, sf)
        : type === 2
          ? evalJulia64(px, py, pz, fp2, fp3, fp1, n, sf)
          : type === 3
            ? evalSierpinski64(px, py, pz, fp1, fp2, fp3, n, sf)
            : type === 4
              ? evalMandelbox64(px, py, pz, fp1, fp2, fp3, n, sf)
              : type === 5
                ? evalApollonian64(px, py, pz, fp1, fp2, fp3, n, sf)
                : 10.0;

  if (slicerEnabled) {
    let planeDist: number;
    if (slicerAxis === 3) {
      planeDist = viewPlane
        ? (px - viewPlane.origin[0]) * viewPlane.forward[0] +
          (py - viewPlane.origin[1]) * viewPlane.forward[1] +
          (pz - viewPlane.origin[2]) * viewPlane.forward[2] -
          viewPlane.depth
        : 1e30;
    } else {
      planeDist =
        slicerAxis === 0
          ? px - fSlicerOffset
          : slicerAxis === 1
            ? py - fSlicerOffset
            : pz - fSlicerOffset;
    }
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
  const p1 = Math.fround(params?.param1 ?? fallback?.param1 ?? 1.0);
  const p2 = Math.fround(params?.param2 ?? fallback?.param2 ?? 0.0);
  const p3 = Math.fround(params?.param3 ?? fallback?.param3 ?? 0.0);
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
    slicer?.axis ?? 2,
    slicer?.viewPlane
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
  const p1 = Math.fround(params?.param1 ?? fallback?.param1 ?? 1.0);
  const p2 = Math.fround(params?.param2 ?? fallback?.param2 ?? 0.0);
  const p3 = Math.fround(params?.param3 ?? fallback?.param3 ?? 0.0);

  const itersPerOctave = getItersPerOctave(type, p1);
  // Keep CPU depth probe under ~60us per ray even at 1e12x zoom
  const maxCpuIters = getMaxCpuIters(type, p1);
  const baseIterations = Math.max(1.0, iterations);
  const focalOctaves = resolveFocalOctaves(options?.focalLength);

  const startLocal = options?.startLocal ?? 0.25;
  const nearClipLocal = options?.nearClipLocal ?? (slicerEnabled ? 0.0 : 0.38);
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

  const effectiveViewPlane: SlicerViewPlane | undefined =
    slicerEnabled && slicerAxis === 3
      ? slicer?.viewPlane ?? {
          origin: [ox, oy, oz],
          forward: [dx, dy, dz],
          depth: getViewPeelDepthFrac(slicerOffset, safeFocusDist),
        }
      : undefined;

  if (effectiveViewPlane) {
    const dirFwd =
      dx * effectiveViewPlane.forward[0] +
      dy * effectiveViewPlane.forward[1] +
      dz * effectiveViewPlane.forward[2];
    if (dirFwd > 1e-6) {
      const origPlane =
        (ox - effectiveViewPlane.origin[0]) * effectiveViewPlane.forward[0] +
        (oy - effectiveViewPlane.origin[1]) * effectiveViewPlane.forward[1] +
        (oz - effectiveViewPlane.origin[2]) * effectiveViewPlane.forward[2] -
        effectiveViewPlane.depth;
      const tPlane = -origPlane / dirFwd;
      if (tPlane > maxDist) {
        return { hit: false, dist: tPlane, steps: 0, exhausted: false };
      }
      const safeGap = Math.max(0.005 * worldScale, (eps * tPlane * 4.0) / Math.max(0.05, dirFwd));
      const safeT = tPlane - safeGap;
      if (safeT > t) {
        t = safeT;
        prevDist = safeT;
      }
    }
  }

  for (let i = 0; i < maxSteps; i++) {
    const px = ox + dx * t;
    const py = oy + dy * t;
    const pz = oz + dz * t;

    const tLocal = t / worldScale;
    const coneOctaves = Math.max(
      0.0,
      log2Zoom + Math.log2(5.0 / Math.max(0.25, tLocal)) + focalOctaves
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
      slicerAxis,
      effectiveViewPlane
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

function evalSignedDEAtLocal(
  type: number,
  pos: THREE.Vector3 | readonly [number, number, number],
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH
): number {
  const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
  const iter = computeCpuIterAtLocal(type, focusDist, baseIterations, p1, tLocalOverride, focalLength);
  return evalFractalDE64(type, pos, params, iter, slicer);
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
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH
): number {
  const signed = evalSignedDEAtLocal(type, pos, focusDist, params, baseIterations, slicer, tLocalOverride, focalLength);
  return slicer?.enabled ? signed : Math.abs(signed);
}

function evalCameraClearance64(
  type: number,
  position: Vec3Tuple,
  rotation: THREE.Quaternion,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH
): number {
  const sl = resolveSlicerForCamera(rawSlicer, { position, rotation, focusDist });
  return evalClearance64(type, position, focusDist, params, baseIterations, sl, 0.40, focalLength);
}

const TETRA_K: readonly Vec3Tuple[] = [
  [1, -1, -1],
  [-1, -1, 1],
  [-1, 1, -1],
  [1, 1, 1],
];
const INV_SQRT3 = 1 / Math.sqrt(3);

function computeClearanceGradient(
  type: number,
  pos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig,
  h: number,
  tLocalOverride = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH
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
      focalLength
    );
    gx += k[0] * d;
    gy += k[1] * d;
    gz += k[2] * d;
  }
  const scale = Math.sqrt(3) / (4.0 * Math.max(1e-30, h));
  return [gx * scale, gy * scale, gz * scale];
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
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  focalLength = INSPECT_FOCAL_LENGTH
): Vec3Tuple {
  const D = clampFocusDist(focusDist);
  const targetClear = 0.08 * D;
  const dCand = evalClearance64(type, candidatePos, D, params, baseIterations, slicer, 0.40, focalLength);
  if (dCand >= targetClear) {
    return candidatePos;
  }

  const dPrev = evalClearance64(type, prevPos, D, params, baseIterations, slicer, 0.40, focalLength);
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
    h,
    0.40,
    focalLength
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
  const dNudged = evalClearance64(type, nudged, D, params, baseIterations, slicer, 0.40, focalLength);
  return dNudged > dCand ? nudged : candidatePos;
}

function medianNumber(values: number[]): number {
  if (values.length === 0) return Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function getFractalBoundRadius(type: number): number {
  switch (type) {
    case 0:
      return 1.55;
    case 1:
      return 1.95;
    case 2:
      return 1.85;
    case 3:
      return 1.95;
    case 4:
      return 11.0;
    default:
      return Infinity;
  }
}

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
  upSign: 1 | -1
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
    dy * sensitivity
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
  focalLength = INSPECT_FOCAL_LENGTH
): Vec3Tuple {
  const D = clampFocusDist(focusDist);
  const dCx = candidatePos[0] - prevPos[0];
  const dCy = candidatePos[1] - prevPos[1];
  const dCz = candidatePos[2] - prevPos[2];
  const stepLen = Math.hypot(dCx, dCy, dCz);
  if (!Number.isFinite(stepLen) || stepLen <= 1e-30) {
    return candidatePos;
  }

  const ulpFloor = getUlpFloor(candidatePos);
  if (ulpFloor > 0.03 * D || (type === 1 && D < 2e-12)) {
    return candidatePos;
  }

  const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
  const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
  const rawPrev = evalFractalDE64(type, prevPos, params, eyeIter, slicer);
  if (!Number.isFinite(rawPrev)) {
    return candidatePos;
  }
  const slicerEnabled = Boolean(slicer?.enabled);
  const isHollowNeg = !slicerEnabled && (type === 0 || type === 2) && rawPrev < 0;
  const cCur = slicerEnabled ? rawPrev : Math.abs(rawPrev);
  const hardCap = (slicerEnabled ? 0.04 : isHollowNeg ? 0.042 : 0.105) * D;
  const softCap = (isHollowNeg ? 0.095 : 0.22) * D;
  const minSoftStep = (isHollowNeg ? 0.015 : 0.03) * D;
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
  const rSoft = Math.min(softCap, Math.max(rHard + minSoftStep, 0.90 * cRef));

  const subSamples = Math.max(
    1,
    Math.min(8, Math.ceil(stepLen / Math.max(0.5 * Math.max(0, cCur), 0.04 * D)))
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
    focalLength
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
      Math.min(8, Math.ceil((t * slideLen) / Math.max(0.5 * Math.max(0, cCur), 0.04 * D)))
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

const DIAG_BASIS_SIGNS: readonly [number, number][] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

function makeCardinalBasisDirs(right: THREE.Vector3, up: THREE.Vector3): readonly Vec3Tuple[] {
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
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
): OrbitSessionResult {
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = [cam.position[0], cam.position[1], cam.position[2]];
  const unitRot = normalizeQuaternion(cam.rotation);
  const { right, up, forward } = getCameraBasis(unitRot);
  const cfg = FRACTAL_CONFIGS[type.toString()];
  const p1 = params?.param1 ?? cfg?.parameters.param1 ?? 1.0;

  const eyeIter = computeEyeIterFloat(type, D, baseIterations, p1, focalLength);
  const rawDEAtEye = evalFractalDE64(type, C, params, eyeIter, slicer);
  const c0 = slicer.enabled ? Math.max(0.0, rawDEAtEye) : Math.abs(rawDEAtEye);
  const insideHollowShell = !slicer.enabled && (type === 0 || type === 2) && rawDEAtEye < -1e-5 * D;

  const forwardTuple: Vec3Tuple = [forward.x, forward.y, forward.z];
  const centerHit = probeRay64(type, C, forwardTuple, D, params, baseIterations, slicer, {
    focalLength,
  });

  const homeD = getHomeFocusDist(type);
  const boundR = getFractalBoundRadius(type);
  const inVolume = isFiniteFractal(type)
    ? Math.hypot(C[0], C[1], C[2]) < boundR
    : !slicer.enabled;
  const volCap = isFiniteFractal(type) ? 0.95 * boundR : 0.85 * homeD;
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
    enclosureOpts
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
  // on finite architectural fractals (Menger/Sierpinski/Mandelbox; signed hollow shells
  // Mandelbulb/Julia already resolve enclosure via rawDEAtEye < 0 so exterior valleys stay surface).
  // >= 5 of 8 centrally symmetric octants hitting within distLimit guarantees >= 1 antipodal
  // wall chord and coverage of all 6 coordinate half-spaces, impossible outside a convex hull.
  if (!enclosed && inVolume && !slicer.enabled && (type === 1 || type === 3 || type === 4)) {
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
      const h = probeRay64(type, C, [dir.x, dir.y, dir.z], D, params, baseIterations, slicer, ringOpts);
      if (h.hit) {
        innerHits.push(h.dist);
      }
    }
    const allHits = [...innerHits];
    if (!centerHit.hit && innerHits.length < 2) {
      for (const [ox, oy] of FRAMING_OUTER_OFFSETS) {
        const dir = new THREE.Vector3(ox, oy, 1.5).normalize().applyQuaternion(unitRot).normalize();
        const h = probeRay64(type, C, [dir.x, dir.y, dir.z], D, params, baseIterations, slicer, ringOpts);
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
    const cAhead = evalClearance64(type, pAhead, D, params, baseIterations, slicer, 0.40, focalLength);
    const hollowWallEst = insideHollowShell ? Math.min(0.45 * rRoom, 0.45 * dVis) : 0.0;
    const cEff = Math.max(
      c0,
      Number.isFinite(cAhead) ? 0.85 * cAhead : 0.0,
      Number.isFinite(hollowWallEst) ? hollowWallEst : 0.0
    );

    const rClip = (slicer.enabled ? 0.01 : 0.076) * D;
    const alphaOpen = smoothstep01((cEff - 1.05 * rClip) / (2.20 * rClip - 1.05 * rClip));
    const rCav = alphaOpen * Math.min(0.75 * dVis, 0.85 * rRoom);

    const rawRef = Math.min(Number.isFinite(dFront) ? dFront : rRoom, 1.5 * rRoom);
    const refDepth = Math.max(rCav, rawRef > 1e-12 * D ? rawRef : D);
    const nearDepth = Math.max(
      1e-30,
      Math.min(dVis, Number.isFinite(dRim) ? dRim : dVis, rRoom)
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
        { focalLength }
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
  if (!(type === 5 && !slicer.enabled)) {
    const D0 = 5.0 / (cfg?.zoom ?? 1.0);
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
        cRelZ + forward.z * aheadProj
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
    pivotDist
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

function nudgeAlongClearance(
  type: number,
  startPos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig,
  computeStep: (curClear: number, gNorm: number) => number,
  targetClear = Infinity,
  focalLength = INSPECT_FOCAL_LENGTH
): Vec3Tuple {
  let pos: Vec3Tuple = [startPos[0], startPos[1], startPos[2]];
  const h = Math.max(getUlpFloor(pos), 0.015 * focusDist);
  for (let i = 0; i < 2; i++) {
    const curC = evalClearance64(type, pos, focusDist, params, baseIterations, slicer, 0.40, focalLength);
    if (curC >= targetClear) break;
    const [gx, gy, gz] = computeClearanceGradient(type, pos, focusDist, params, baseIterations, slicer, h, 0.40, focalLength);
    const gNorm = Math.hypot(gx, gy, gz);
    if (!Number.isFinite(gNorm) || gNorm <= 1e-20) break;
    const inv = computeStep(curC, gNorm) / gNorm;
    const nextPos: Vec3Tuple = [pos[0] + gx * inv, pos[1] + gy * inv, pos[2] + gz * inv];
    const nextC = evalClearance64(type, nextPos, focusDist, params, baseIterations, slicer, 0.40, focalLength);
    if (Number.isFinite(nextC) && nextC > curC) {
      pos = nextPos;
    } else {
      break;
    }
  }
  return pos;
}

function refineCavityCenter(
  type: number,
  startPos: Vec3Tuple,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH
): Vec3Tuple {
  return nudgeAlongClearance(type, startPos, focusDist, params, baseIterations, unsliced, (curC) =>
    Math.min(0.25 * curC, 0.15 * focusDist),
    Infinity,
    focalLength
  );
}

interface InteriorCandidate {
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

function evaluateForwardFraming(
  type: number,
  pos: Vec3Tuple,
  unitRot: THREE.Quaternion,
  focusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH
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
    const dir =
      i === 0
        ? forward
        : forward
            .clone()
            .multiplyScalar(1.5)
            .addScaledVector(right, ox)
            .addScaledVector(up, oy)
            .normalize();
    const h = probeRay64(
      type,
      pos,
      [dir.x, dir.y, dir.z],
      focusDist,
      params,
      baseIterations,
      unsliced,
      fwdOpts
    );
    if (h.hit) {
      forwardHits++;
      if (i === 0) centerHit = true;
    }
  }
  return { forwardHits, centerHit };
}

function evaluateInteriorCandidate(
  type: number,
  pos: Vec3Tuple,
  unitRot: THREE.Quaternion,
  camFocusDist: number,
  params: FractalProbeParams,
  baseIterations: number,
  unsliced: SlicerProbeConfig,
  focalLength = INSPECT_FOCAL_LENGTH
): InteriorCandidate | null {
  const homeD = getHomeFocusDist(type);
  const ulpFloor = getUlpFloor(pos);
  const minClear = Math.max(ulpFloor * 12, Math.min(0.01 * camFocusDist, 0.0005 * homeD));
  const minRoomR = Math.max(ulpFloor * 24, Math.min(0.04 * camFocusDist, 0.004 * homeD));
  const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
  const iter = computeEyeIterFloat(type, Math.min(camFocusDist, homeD * 0.2), baseIterations, p1, focalLength);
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
  const isHollow = (type === 0 || type === 2) && signedDE < -minClear;

  const hits: number[] = [];
  const backProbe = probeRay64(
    type,
    pos,
    [-forward.x, -forward.y, -forward.z],
    camFocusDist,
    params,
    baseIterations,
    unsliced,
    opts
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
    Math.min(maxSafeD, Math.min(homeD * 0.5, Math.max(safeClear * 2.5, roomR * 1.15)))
  );
  const checkInside = (p: Vec3Tuple, fd: number) =>
    resolveOrbitSession(type, { position: p, rotation: unitRot, focusDist: fd }, params, baseIterations, unsliced, focalLength)
      .isInside;
  let inside = checkInside(pos, interiorD);
  if (!inside && maxSafeD > interiorD) {
    const tryD = clampFocusDist(Math.min(maxSafeD, Math.min(homeD * 0.5, roomR * 1.65)));
    if (checkInside(pos, tryD)) {
      interiorD = tryD;
      inside = true;
    }
  }
  if (!inside) return null;

  const coneClear = evalClearance64(type, pos, interiorD, params, baseIterations, unsliced, 0.40, focalLength);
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
    focalLength
  );
  const refinedClear = evalClearance64(
    type,
    refinedPos,
    interiorD,
    params,
    baseIterations,
    unsliced,
    0.40,
    focalLength
  );
  const finalPos =
    checkInside(refinedPos, interiorD) && refinedClear >= minClear && interiorD <= refinedClear * 5.6 + 1e-12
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
    focalLength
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

function scanInteriorCavitiesAlongRay(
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
  focalLength = INSPECT_FOCAL_LENGTH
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

  const cfg = FRACTAL_CONFIGS[type.toString()];
  const p1 = params?.param1 ?? cfg?.parameters.param1 ?? 1.0;
  const iter = computeEyeIterFloat(type, Math.min(camFocusDist, homeD * 0.2), baseIterations, p1, focalLength);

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
        focalLength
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
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  allowPhase = true,
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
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
      const candClear = evalCameraClearance64(type, candPos, unitRot, DNext, params, baseIterations, rawSlicer, focalLength);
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
    !(type === 1 && D < 2e-12);

  if (allowPhaseThrough) {
    const p1 = params?.param1 ?? FRACTAL_CONFIGS[type.toString()]?.parameters.param1 ?? 1.0;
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
        (curC, gNorm) => Math.min(targetClear - curC, (0.5 * (targetClear - curC)) / Math.max(1.0, gNorm)),
        targetClear,
        focalLength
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
        focalLength
      );
      if (deepCand) {
        return {
          cam: deepCand.cam,
          kind: 'phase',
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
      evalClearance64(type, fallbackPos, standoff, params, baseIterations, slicer, 0.40, focalLength) >= 0.02 * standoff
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
  const DNext = clampFocusDist(Math.max(precisionMinD, Math.min(D * 0.32, hitDist * 0.38)));
  for (const [dx, dy, dz] of [[forward.x, forward.y, forward.z], [rx, ry, rz]] as const) {
    const pos: Vec3Tuple = [pHit[0] - dx * DNext, pHit[1] - dy * DNext, pHit[2] - dz * DNext];
    if (evalCameraClearance64(type, pos, unitRot, DNext, params, baseIterations, rawSlicer, focalLength) >= 0.02 * DNext) {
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
  dRay: THREE.Vector3 | readonly [number, number, number],
  params: FractalProbeParams,
  baseIterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  options: StepInsideOptions = {}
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
  if (ulpFloor > 0.03 * D || (type === 1 && D < 2e-12)) {
    return null;
  }

  const focalLength = options.focalLength ?? cam.focalLength ?? INSPECT_FOCAL_LENGTH;
  const homeD = getHomeFocusDist(type);
  const unsliced: SlicerProbeConfig = { ...slicer, enabled: false };
  const curSession = resolveOrbitSession(type, cam, params, baseIterations, slicer, focalLength);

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
      // Case 1: Slicer-as-Doorway
      const ax = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
      const planeCoord = Math.max(-2.0, Math.min(2.0, slicer.offset));
      const tPlane = Math.abs(r[ax]) > 1e-6 ? (planeCoord - C[ax]) / r[ax] : -1;
      const hitSliced = probeRay64(type, C, r, D, params, baseIterations, slicer, { focalLength });
      if (tPlane > 0 && (!hitSliced.hit || tPlane <= hitSliced.dist)) {
        tStart = Math.max(0.05 * D, tPlane);
      } else if (hitSliced.hit) {
        tStart = hitSliced.dist + Math.min(0.02 * D, 0.015 * homeD);
      } else {
        tStart = 0.15 * D;
      }
      tEnd = tStart + Math.min(1.25 * homeD, Math.max(3.5 * D, 0.55 * homeD));
      minAdvanceDist = tStart;
    } else if (curSession.isInside) {
      // Case 2: Room-to-Room Hop
      const curClear = evalClearance64(type, C, D, params, baseIterations, unsliced, 0.40, focalLength);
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
      focalLength
    );
    if (!found) continue;

    if (!slicer.enabled && curSession.isInside) {
      const advDist = Math.hypot(
        found.cam.position[0] - C[0],
        found.cam.position[1] - C[1],
        found.cam.position[2] - C[2]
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

export interface FlyStepOptions {
  skipInsideResolve?: boolean;
  curInsideHint?: boolean;
  focalLength?: number;
}

/**
 * Unblocked free-flight translation along camera `forward` scaled to `focusDist`,
 * allowing desktop `W`/`S` and `ArrowUp`/`ArrowDown` users to fly smoothly through walls
 * while adapting `focusDist` cleanly to avoid near-clipping inside smaller cavities.
 */
export function computeFlyStep(
  type: number,
  cam: CameraState64,
  directionSign: 1 | -1,
  stepFraction: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: FlyStepOptions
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

  let stepDist = Math.max(ulpFloor * 16, D * (isViewPeel ? stepFraction * 0.30 : stepFraction));
  const rawCurDE = evalSignedDEAtLocal(type, C, D, params, baseIterations, slicer, 0.40, focalLength);
  const curClear = slicer.enabled ? rawCurDE : Math.abs(rawCurDE);
  const curInside =
    options?.curInsideHint !== undefined
      ? options.curInsideHint
      : skipInsideResolve || !(directionSign > 0 && !isViewPeel)
        ? !slicer.enabled && rawCurDE < 0
        : resolveOrbitSession(type, { position: C, rotation: unitRot, focusDist: D }, params, baseIterations, rawSlicer, focalLength)
            .isInside;

  let hitAhead: ReturnType<typeof probeRay64> | null = null;
  if (directionSign > 0 && !isViewPeel) {
    hitAhead = probeRay64(
      type,
      C,
      [forward.x, forward.y, forward.z],
      D,
      params,
      baseIterations,
      slicer,
      { focalLength }
    );

    if (!curInside && hitAhead.hit && hitAhead.dist > 0.3 * D) {
      stepDist = Math.min(stepDist, Math.max(0.08 * homeD, hitAhead.dist * 0.45));
    } else if (curInside || curClear < 0.25 * D) {
      const pushFloor = Math.max(ulpFloor * 16, Math.min(D * stepFraction, 0.06 * D));
      stepDist = Math.max(
        pushFloor,
        Math.min(stepDist, Math.max(curClear * 2.4, 0.025 * homeD))
      );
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
    const slicedClear = evalClearance64(type, nextPos, D, params, baseIterations, slicer, 0.40, focalLength);
    if (slicedClear <= 0.008 * D) {
      let pocketPos: Vec3Tuple | null = null;
      for (let k = 1; k <= 10; k++) {
        const probeStep = stepDist + (0.04 + 0.06 * k) * D;
        const cand: Vec3Tuple = [
          C[0] + forward.x * probeStep,
          C[1] + forward.y * probeStep,
          C[2] + forward.z * probeStep,
        ];
        if (evalClearance64(type, cand, D, params, baseIterations, slicer, 0.40, focalLength) > 0.025 * D) {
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
  const rawCandDE = evalSignedDEAtLocal(type, nextPos, D, params, baseIterations, nextSlicer, 0.40, focalLength);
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
        focalLength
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
  if (
    directionSign > 0 &&
    !isViewPeel &&
    candClear >= openFloor &&
    (0.076 * D > 0.55 * candClear || (postInside && D > candClear * 5.2))
  ) {
    const shrinkFactor = Math.exp(-Math.min(0.33, stepFraction * 1.8));
    const adaptedD = clampFocusDist(
      Math.max(roomFloorD, D * shrinkFactor, Math.min(D, candClear * 5.0))
    );
    if (adaptedD < D) {
      DNext = adaptedD;
      postInside = resolvePost(DNext);
    }
  } else if (!isViewPeel && D < homeD) {
    let openRoom = 0;
    if (candClear > 0.45 * D) {
      if (directionSign > 0) {
        const actualAdv =
          (nextPos[0] - C[0]) * forward.x +
          (nextPos[1] - C[1]) * forward.y +
          (nextPos[2] - C[2]) * forward.z;
        const aheadClear =
          hitAhead && !hitAhead.hit && !hitAhead.exhausted
            ? candClear * 2.5
            : hitAhead && hitAhead.hit && hitAhead.dist > actualAdv + 0.01 * D
              ? hitAhead.dist - actualAdv
              : (() => {
                  const nextAhead = probeRay64(
                    type,
                    nextPos,
                    [forward.x, forward.y, forward.z],
                    D,
                    params,
                    baseIterations,
                    nextSlicer,
                    { focalLength }
                  );
                  return nextAhead.hit ? nextAhead.dist : candClear * 2.5;
                })();
        openRoom = Math.min(candClear, aheadClear);
      } else {
        openRoom = candClear;
      }
    }
    if (openRoom > 0.45 * D) {
      const targetOpenD = Math.min(homeD, openRoom * 2.2);
      if (targetOpenD > D * 1.01) {
        const growAlpha = Math.min(0.32, stepFraction * 1.1);
        const grownD = clampFocusDist(
          Math.min(homeD, D * Math.exp(growAlpha * Math.min(2.0, Math.log(targetOpenD / D))))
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
  angleRad = 0.12
): CameraState64 {
  const unitRot = normalizeQuaternion(cam.rotation);
  const qRoll = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    directionSign * angleRad
  );
  const nextRot = unitRot.multiply(qRoll).normalize();
  return {
    position: [cam.position[0], cam.position[1], cam.position[2]],
    rotation: nextRot,
    focusDist: clampFocusDist(cam.focusDist),
  };
}

/**
 * Finite fractals (`0..4`) occupy bounded macro regions around `[0,0,0]`; Apollonian (`5`)
 * forms an infinite periodic lattice without a unique sculpture center.
 */
export function isFiniteFractal(type: number): boolean {
  return type !== 5;
}

/**
 * Returns the canonical home overview `focusDist` (`5.0 / config.zoom`) for `type`.
 */
export function getHomeFocusDist(type: number): number {
  const cfg = FRACTAL_CONFIGS[type.toString()];
  const homeZoom = cfg && Number.isFinite(cfg.zoom) && cfg.zoom > 0 ? cfg.zoom : 1.0;
  return clampFocusDist(5.0 / homeZoom);
}

/**
 * Per-fractal maximum zoom-out `focusDist` (`4.5 * homeD`, bounded by `MAX_FOCUS_DIST`)
 * so interactive zoom-out cannot push the fractal away into a microscopic dot.
 */
export function getMaxFocusDist(type: number): number {
  return Math.min(MAX_FOCUS_DIST, getHomeFocusDist(type) * 4.5);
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
  focalLength = INSPECT_FOCAL_LENGTH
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
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(unitRot);
  const macroOrigin = getMacroOrigin(slicer);
  const lx = rawPos[0] + forward.x * nextFocusDist - macroOrigin[0];
  const ly = rawPos[1] + forward.y * nextFocusDist - macroOrigin[1];
  const lz = rawPos[2] + forward.z * nextFocusDist - macroOrigin[2];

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
    macroOrigin[0] + lx * keep - forward.x * nextFocusDist,
    macroOrigin[1] + ly * keep - forward.y * nextFocusDist,
    macroOrigin[2] + lz * keep - forward.z * nextFocusDist,
  ];
  if (
    !Number.isFinite(candPos[0]) ||
    !Number.isFinite(candPos[1]) ||
    !Number.isFinite(candPos[2])
  ) {
    return rawPos;
  }

  const candClear = evalCameraClearance64(type, candPos, unitRot, nextFocusDist, params, baseIterations, slicer, focalLength);
  const rawClear = evalCameraClearance64(type, rawPos, unitRot, nextFocusDist, params, baseIterations, slicer, focalLength);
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
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
): CameraState64 | null {
  const D = clampFocusDist(cam.focusDist);
  const maxOutD = getMaxFocusDist(type);
  if (D >= maxOutD * (1 - 1e-6)) {
    return null;
  }

  const unitRot = normalizeQuaternion(cam.rotation);
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(unitRot);
  const homeD = getHomeFocusDist(type);
  const finite = isFiniteFractal(type);
  const C = cam.position;
  const macroOrigin = getMacroOrigin(slicer);
  const tryCentered = (targetD: number): CameraState64 | null => {
    const pos: Vec3Tuple = [
      macroOrigin[0] - forward.x * targetD,
      macroOrigin[1] - forward.y * targetD,
      macroOrigin[2] - forward.z * targetD,
    ];
    return evalCameraClearance64(type, pos, unitRot, targetD, params, baseIterations, slicer, focalLength) >= 0.015 * targetD
      ? { position: pos, rotation: unitRot, focusDist: targetD }
      : null;
  };
  const stepPullback = (DNext: number): CameraState64 => {
    const rawPos: Vec3Tuple = [
      C[0] - forward.x * (DNext - D),
      C[1] - forward.y * (DNext - D),
      C[2] - forward.z * (DNext - D),
    ];
    const nextPos = computeRecenteredPullback(type, rawPos, D, DNext, unitRot, params, baseIterations, slicer, focalLength);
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
    C[0] + forward.x * D - macroOrigin[0],
    C[1] + forward.y * D - macroOrigin[1],
    C[2] + forward.z * D - macroOrigin[2]
  );
  if (finite && D <= homeD * 1.15 && lookOffsetMag > 0.15 * D) {
    const centered = tryCentered(Math.min(maxOutD, Math.max(homeD, D)));
    if (centered) return centered;
  }

  return stepPullback(Math.min(maxOutD, clampFocusDist(D * 2.0)));
}

export interface FitEscapeResult {
  cam: CameraState64;
  restoreSlicer?: SlicerProbeConfig;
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
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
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

  const curClear = evalClearance64(type, C, D, params, baseIterations, slicer, 0.40, focalLength);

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
        focalLength
      );
      // Since probeRay64 already verified open space along [C, pHit], guard only against
      // landing directly on a side wall while allowing conservative DEs (e.g., tight Julia
      // folds where DE underestimates Euclidean distance by 3x-8x) to zoom smoothly.
      const minClear = Math.max(
        1e-4 * DNext,
        Math.min(0.004 * Math.min(lCand, DNext), curClear * 0.4)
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
  const cosCross = INSPECT_FOCAL_LENGTH / Math.hypot(crossOffset, INSPECT_FOCAL_LENGTH);
  for (const [ox, oy] of [
    [crossOffset, 0],
    [-crossOffset, 0],
    [0, crossOffset],
    [0, -crossOffset],
  ] as const) {
    const dirX = forward.x * INSPECT_FOCAL_LENGTH + right.x * ox + up.x * oy;
    const dirY = forward.y * INSPECT_FOCAL_LENGTH + right.y * ox + up.y * oy;
    const dirZ = forward.z * INSPECT_FOCAL_LENGTH + right.z * ox + up.z * oy;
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
        evalCameraClearance64(type, candPos, unitRot, DNext, params, baseIterations, rawSlicer, focalLength) >=
        0.015 * DNext
      ) {
        return { position: candPos, rotation: unitRot, focusDist: DNext };
      }
    }
  }

  // Open sightline (e.g., looking past a rim): glide forward only when approaching nearby geometry
  if (curClear < 1.6 * D) {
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
      focalLength
    );
    if (candClear >= 0.02 * DNext && (candClear < curClear * 0.98 || candClear <= 0.25 * DNext)) {
      return { position: candPos, rotation: unitRot, focusDist: DNext };
    }
  }

  return null;
}

/**
 * Lateral strafe translation along camera `right` (`A`/`D` & `ArrowLeft`/`ArrowRight`),
 * completing `W`/`S` free-flight with clearance-cushioned wall glide.
 */
export function computeStrafeStep(
  type: number,
  cam: CameraState64,
  directionSign: 1 | -1,
  stepFraction: number,
  params: FractalProbeParams,
  baseIterations: number,
  rawSlicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: FlyStepOptions
): FlyStepResult | null {
  if (!Number.isFinite(stepFraction) || stepFraction <= 0) return null;
  const slicer = resolveSlicerForCamera(rawSlicer, cam);
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { right } = getCameraBasis(unitRot);
  const focalLength = options?.focalLength ?? cam.focalLength ?? INSPECT_FOCAL_LENGTH;
  const stepDist = Math.max(getUlpFloor(C) * 16, D * stepFraction);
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
        return evalSignedDEAtLocal(type, nextPos, D, params, baseIterations, nextSlicer, 0.40, focalLength) < -1e-5 * D;
      })()
    : resolveOrbitSession(
        type,
        { position: nextPos, rotation: unitRot, focusDist: D },
        params,
        baseIterations,
        rawSlicer,
        focalLength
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
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
): FitEscapeResult | null {
  const D = clampFocusDist(cam.focusDist);
  const C: Vec3Tuple = toFiniteVec3Tuple(cam.position);
  const unitRot = normalizeQuaternion(cam.rotation);
  const { forward } = getCameraBasis(unitRot);
  const homeD = getHomeFocusDist(type);

  if (!isFiniteFractal(type)) {
    const cfg = FRACTAL_CONFIGS[type.toString()];
    const defaultSlicer: SlicerProbeConfig = cfg
      ? { ...cfg.slicer }
      : { enabled: true, axis: 2, offset: 0 };
    const useRot =
      forward.z > 0.25
        ? unitRot
        : new THREE.Quaternion().setFromEuler(cfg?.rotation ?? new THREE.Euler(0.5, 0.5, 0.5)).normalize();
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
      focalLength
    );
    const clear = evalClearance64(type, candPos, candD, params, baseIterations, slicer, 0.40, focalLength);
    const sess = resolveOrbitSession(
      type,
      { position: candPos, rotation: unitRot, focusDist: candD },
      params,
      baseIterations,
      slicer,
      focalLength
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
  focalLength = cam.focalLength ?? INSPECT_FOCAL_LENGTH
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
    const dotAxis = ax === 0 ? forward.x : ax === 1 ? forward.y : forward.z;
    const overview = computeOverviewTarget(type, cam, slicer);
    if (overview && dotAxis > 0.25) {
      const clear = evalClearance64(type, overview.position, overview.focusDist, params, baseIterations, slicer, 0.40, focalLength);
      if (clear >= 0.02 * overview.focusDist) {
        return { cam: overview };
      }
    }
    const cfg = FRACTAL_CONFIGS[type.toString()];
    let useRot = unitRot;
    if (dotAxis <= 0.25) {
      if (ax === 2) {
        useRot = new THREE.Quaternion().setFromEuler(cfg?.rotation ?? new THREE.Euler(0.5, 0.5, 0.5)).normalize();
      } else {
        const targetDir = new THREE.Vector3(ax === 0 ? 1 : 0, ax === 1 ? 1 : 0, 0).normalize();
        useRot = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), targetDir).normalize();
      }
    }
    const useFwd = getCameraBasis(useRot).forward;
    const macroOrigin = getMacroOrigin(slicer);
    const framedPos: Vec3Tuple = [
      macroOrigin[0] - useFwd.x * homeD,
      macroOrigin[1] - useFwd.y * homeD,
      macroOrigin[2] - useFwd.z * homeD,
    ];
    if (
      Math.abs(D - homeD) <= 0.02 * homeD &&
      Math.hypot(C[0] - framedPos[0], C[1] - framedPos[1], C[2] - framedPos[2]) <= 0.05 * homeD &&
      dotAxis > 0.25
    ) {
      return null;
    }
    return { cam: { position: framedPos, rotation: useRot, focusDist: homeD } };
  }

  // Infinite Apollonian with View Peel (`axis === 3`): return cleanly to homeD keeping angle & View Peel
  if (slicer.enabled && slicer.axis === 3) {
    const overview = computeOverviewTarget(type, cam, slicer);
    return overview ? { cam: overview } : null;
  }

  // Infinite Apollonian unsliced full lattice: return to homeD at an open unobstructed pocket without touching Slicer
  const curClear = evalClearance64(type, C, homeD, params, baseIterations, slicer, 0.40, focalLength);
  if (Math.abs(D - homeD) <= 0.02 * homeD && curClear >= 0.04 * homeD) {
    return null;
  }
  const pullbackPos: Vec3Tuple = [
    C[0] - forward.x * (homeD - D),
    C[1] - forward.y * (homeD - D),
    C[2] - forward.z * (homeD - D),
  ];
  const candidates: Vec3Tuple[] = [
    pullbackPos,
    C,
    [C[0] + 0.25 * homeD, C[1], C[2]],
    [C[0] - 0.25 * homeD, C[1], C[2]],
    [C[0], C[1] + 0.25 * homeD, C[2]],
    [C[0], C[1] - 0.25 * homeD, C[2]],
    [C[0], C[1], C[2] + 0.25 * homeD],
    [C[0], C[1], C[2] - 0.25 * homeD],
  ];
  let bestPos = pullbackPos;
  let bestClear = -1;
  for (const cand of candidates) {
    const clear = evalClearance64(type, cand, homeD, params, baseIterations, slicer, 0.40, focalLength);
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
  slicer: SlicerProbeConfig = DEFAULT_SLICER
): CameraState64 | null {
  const D = clampFocusDist(cam.focusDist);
  const unitRot = normalizeQuaternion(cam.rotation);
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(unitRot);
  const homeD = getHomeFocusDist(type);
  const finite = isFiniteFractal(type);
  const macroOrigin = getMacroOrigin(slicer);

  const lx = cam.position[0] + forward.x * D;
  const ly = cam.position[1] + forward.y * D;
  const lz = cam.position[2] + forward.z * D;
  const lookDist = Math.hypot(
    lx - macroOrigin[0],
    ly - macroOrigin[1],
    lz - macroOrigin[2]
  );

  if (Math.abs(D - homeD) <= 0.02 * homeD && (!finite || lookDist <= 0.05 * homeD)) {
    return null;
  }

  if (finite) {
    return {
      position: [
        macroOrigin[0] - forward.x * homeD,
        macroOrigin[1] - forward.y * homeD,
        macroOrigin[2] - forward.z * homeD,
      ],
      rotation: unitRot,
      focusDist: homeD,
    };
  }

  return {
    position: [
      lx - forward.x * homeD,
      ly - forward.y * homeD,
      lz - forward.z * homeD,
    ],
    rotation: unitRot,
    focusDist: homeD,
  };
}
