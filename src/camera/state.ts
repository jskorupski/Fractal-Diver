/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type ThreeLimbVec3,
  type Vec3Like,
  type Vec3Tuple,
  clampFocusDist,
  toFiniteVec3Tuple,
  toVec3Tuple,
} from '../math/precision';

export {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  clampFocusDist,
  toFiniteVec3Tuple,
  toVec3Tuple,
  type ThreeLimbVec3,
  type Vec3Like,
  type Vec3Tuple,
};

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
  height?: number,
): number {
  if (navMode !== 'fly') return INSPECT_FOCAL_LENGTH;
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 16;
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 10;
  const aspect = w / h;
  return aspect >= 1.0 ? 0.9 : Math.max(0.7, 0.9 * Math.sqrt(aspect));
}

export function resolveFocalOctaves(focalLength = INSPECT_FOCAL_LENGTH): number {
  const safeFocal =
    typeof focalLength === 'number' && Number.isFinite(focalLength)
      ? Math.max(0.25, focalLength)
      : INSPECT_FOCAL_LENGTH;
  return Math.log2(safeFocal / INSPECT_FOCAL_LENGTH);
}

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
  invert?: boolean;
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
  idealPosition?: Vec3Tuple;
}

export interface DiveTargetResult {
  cam: CameraState64;
  kind: 'dive' | 'phase';
  isInside?: boolean;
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

export interface FlyStepOptions {
  skipInsideResolve?: boolean;
  curInsideHint?: boolean;
  focalLength?: number;
}

export interface FitEscapeResult {
  cam: CameraState64;
  restoreSlicer?: SlicerProbeConfig;
}

export const CROSS_RAY_OFFSETS: readonly [number, number][] = [
  [0.06, 0],
  [-0.06, 0],
  [0, 0.06],
  [0, -0.06],
];

export const DEFAULT_SLICER: SlicerProbeConfig = {
  enabled: false,
  offset: 0,
  axis: 2,
};

export function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return 1.0;
  if (zoom <= 0) return MIN_ZOOM;
  if (!Number.isFinite(zoom)) return MAX_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function normalizeQuaternion(q: THREE.Quaternion): THREE.Quaternion {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len === 0) {
    return new THREE.Quaternion(0, 0, 0, 1);
  }
  return new THREE.Quaternion(q.x / len, q.y / len, q.z / len, q.w / len);
}

/**
 * Extracts normalized camera forward (+Z) vector components with zero Three.js object allocations.
 */
export function getCameraForward(rotation: THREE.Quaternion): Vec3Tuple {
  const len = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w);
  if (!Number.isFinite(len) || len === 0) {
    return [0, 0, 1];
  }
  const qx = rotation.x / len;
  const qy = rotation.y / len;
  const qz = rotation.z / len;
  const qw = rotation.w / len;
  return [
    2.0 * (qx * qz + qy * qw),
    2.0 * (qy * qz - qx * qw),
    1.0 - 2.0 * (qx * qx + qy * qy),
  ];
}

/**
 * Extracts normalized camera up-Y (`up.y`) scalar without allocating vectors or quaternions.
 */
export function getCameraUpY(rotation: THREE.Quaternion): number {
  const len2 =
    rotation.x * rotation.x +
    rotation.y * rotation.y +
    rotation.z * rotation.z +
    rotation.w * rotation.w;
  if (!Number.isFinite(len2) || len2 === 0) {
    return 1.0;
  }
  return 1.0 - (2.0 * (rotation.x * rotation.x + rotation.z * rotation.z)) / len2;
}

/**
 * Extracts orthonormal camera right (+X), up (+Y), and forward (+Z) basis vectors
 * in fractal space from a normalized camera orientation quaternion.
 */
export function getCameraBasis(rotation: THREE.Quaternion): CameraBasis {
  const unitRot = normalizeQuaternion(rotation);
  const qx = unitRot.x;
  const qy = unitRot.y;
  const qz = unitRot.z;
  const qw = unitRot.w;
  return {
    right: new THREE.Vector3(
      1.0 - 2.0 * (qy * qy + qz * qz),
      2.0 * (qx * qy + qz * qw),
      2.0 * (qx * qz - qy * qw),
    ),
    up: new THREE.Vector3(
      2.0 * (qx * qy - qz * qw),
      1.0 - 2.0 * (qx * qx + qz * qz),
      2.0 * (qy * qz + qx * qw),
    ),
    forward: new THREE.Vector3(
      2.0 * (qx * qz + qy * qw),
      2.0 * (qy * qz - qx * qw),
      1.0 - 2.0 * (qx * qx + qy * qy),
    ),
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
  const qx = unitRot.x;
  const qy = unitRot.y;
  const qz = unitRot.z;
  const qw = unitRot.w;
  const fx = 2.0 * (qx * qz + qy * qw);
  const fy = 2.0 * (qy * qz - qx * qw);
  const fz = 1.0 - 2.0 * (qx * qx + qy * qy);
  const pos = toFiniteVec3Tuple(cam.position);
  const offset = new THREE.Vector3(
    pos[0] + fx * focusDist,
    pos[1] + fy * focusDist,
    pos[2] + fz * focusDist,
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
  const qx = unitRot.x;
  const qy = unitRot.y;
  const qz = unitRot.z;
  const qw = unitRot.w;
  const fx = 2.0 * (qx * qz + qy * qw);
  const fy = 2.0 * (qy * qz - qx * qw);
  const fz = 1.0 - 2.0 * (qx * qx + qy * qy);
  const [ox, oy, oz] = toFiniteVec3Tuple(view.offset);
  return {
    position: [
      ox - fx * focusDist,
      oy - fy * focusDist,
      oz - fz * focusDist,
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
  updates: CameraUpdateInput,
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
            updates.rotationEuler[2],
          );
    nextRot = normalizeQuaternion(new THREE.Quaternion().setFromEuler(euler));
  } else if (updates.rotation !== undefined) {
    const q = Array.isArray(updates.rotation)
      ? new THREE.Quaternion(
          updates.rotation[0],
          updates.rotation[1],
          updates.rotation[2],
          updates.rotation[3],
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
    const oldFwd = getCameraForward(baseCam.rotation);
    const newFwd = getCameraForward(nextRot);
    const nextCam: CameraState64 = {
      position: [
        baseCam.position[0] + (oldFwd[0] * baseCam.focusDist - newFwd[0] * nextFocusDist),
        baseCam.position[1] + (oldFwd[1] * baseCam.focusDist - newFwd[1] * nextFocusDist),
        baseCam.position[2] + (oldFwd[2] * baseCam.focusDist - newFwd[2] * nextFocusDist),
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

interface SyncedCameraSnapshot {
  px: number;
  py: number;
  pz: number;
  focusDist: number;
  zoom: number;
  ox: number;
  oy: number;
  oz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

const SYNCED_CAMERA_CACHE = new WeakMap<object, SyncedCameraSnapshot>();

function recordSyncedSnapshot(
  view: object,
  pos: readonly [number, number, number],
  focusDist: number,
  zoom: number,
  offset: THREE.Vector3,
  rot: THREE.Quaternion,
): void {
  SYNCED_CAMERA_CACHE.set(view, {
    px: pos[0],
    py: pos[1],
    pz: pos[2],
    focusDist,
    zoom,
    ox: offset.x,
    oy: offset.y,
    oz: offset.z,
    qx: rot.x,
    qy: rot.y,
    qz: rot.z,
    qw: rot.w,
  });
}

/**
 * Extracts canonical `CameraState64` from any view object, seamlessly reconciling
 * external legacy (`zoom`/`offset`) mutations against canonical (`position`/`focusDist`).
 */
export function readCameraState(current: any): CameraState64 {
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
    const cached = SYNCED_CAMERA_CACHE.get(current);
    const px = current.position[0] as number;
    const py = current.position[1] as number;
    const pz = current.position[2] as number;
    const r = current.rotation as THREE.Quaternion;
    if (
      cached &&
      px === cached.px &&
      py === cached.py &&
      pz === cached.pz &&
      current.focusDist === cached.focusDist &&
      current.zoom === cached.zoom &&
      current.offset &&
      current.offset.x === cached.ox &&
      current.offset.y === cached.oy &&
      current.offset.z === cached.oz &&
      r.x === cached.qx &&
      r.y === cached.qy &&
      r.z === cached.qz &&
      r.w === cached.qw
    ) {
      return {
        position: [px, py, pz],
        rotation: new THREE.Quaternion(cached.qx, cached.qy, cached.qz, cached.qw),
        focusDist: cached.focusDist,
      };
    }

    const len = Math.hypot(r.x, r.y, r.z, r.w);
    const hasUnitLen = Number.isFinite(len) && len > 0;
    const qx = hasUnitLen ? r.x / len : 0;
    const qy = hasUnitLen ? r.y / len : 0;
    const qz = hasUnitLen ? r.z / len : 0;
    const qw = hasUnitLen ? r.w / len : 1;
    const clampedFocusDist = Math.max(
      MIN_FOCUS_DIST,
      Math.min(MAX_FOCUS_DIST, current.focusDist),
    );

    // Detect external legacy mutations (e.g., resetView/setView overwriting zoom/offset
    // without updating position/focusDist) and re-derive canonical state seamlessly.
    if (
      typeof current.zoom === 'number' &&
      Number.isFinite(current.zoom) &&
      current.offset &&
      Number.isFinite(current.offset.x) &&
      Number.isFinite(current.offset.y) &&
      Number.isFinite(current.offset.z)
    ) {
      const expectedZoom = 5.0 / clampedFocusDist;
      const zoomRelErr =
        Math.abs(current.zoom - expectedZoom) / Math.max(1e-30, expectedZoom);
      const fx = 2.0 * (qx * qz + qy * qw);
      const fy = 2.0 * (qy * qz - qx * qw);
      const fz = 1.0 - 2.0 * (qx * qx + qy * qy);
      const expOx = px + fx * clampedFocusDist;
      const expOy = py + fy * clampedFocusDist;
      const expOz = pz + fz * clampedFocusDist;
      const offsetScale = Math.max(
        1.0,
        clampedFocusDist,
        Math.hypot(expOx, expOy, expOz),
      );
      const offsetErr =
        Math.hypot(
          expOx - current.offset.x,
          expOy - current.offset.y,
          expOz - current.offset.z,
        ) / offsetScale;
      if (zoomRelErr > 1e-12 || offsetErr > 1e-12) {
        return legacyToCamera({
          zoom: current.zoom,
          offset: current.offset,
          rotation: new THREE.Quaternion(qx, qy, qz, qw),
        });
      }
      recordSyncedSnapshot(
        current,
        [px, py, pz],
        clampedFocusDist,
        current.zoom,
        current.offset,
        new THREE.Quaternion(qx, qy, qz, qw),
      );
    }

    return {
      position: [px, py, pz],
      rotation: new THREE.Quaternion(qx, qy, qz, qw),
      focusDist: clampedFocusDist,
    };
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

/**
 * Produces a new view object with canonical (`position`, `focusDist`) and legacy
 * (`zoom`, `offset`, `rotation`) camera fields synchronized.
 */
export function writeSyncedCamera<T extends Record<string, any>>(
  current: T,
  nextCam: CameraState64,
): T & SyncedCameraView {
  const legacy = cameraToLegacy(nextCam);
  const synced = {
    ...current,
    position: nextCam.position,
    focusDist: nextCam.focusDist,
    rotation: legacy.rotation,
    zoom: legacy.zoom,
    offset: legacy.offset,
  };
  recordSyncedSnapshot(
    synced,
    nextCam.position,
    nextCam.focusDist,
    legacy.zoom,
    legacy.offset,
    legacy.rotation,
  );
  return synced;
}
