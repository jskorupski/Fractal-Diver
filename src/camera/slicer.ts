/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import {
  type CameraState64,
  DEFAULT_SLICER,
  type SlicerProbeConfig,
  type SlicerViewPlane,
  type Vec3Tuple,
  clampFocusDist,
  getCameraForward,
  toFiniteVec3Tuple,
} from './state';

export type { SlicerProbeConfig, SlicerViewPlane };

/**
 * Computes the camera-aligned `View` Peel (`axis === 3`) depth multiplier relative to
 * `focusDist`, matching WGSL `max(0.42, 5.0 + slicerOffset * 2.5) / 5.0` bit-for-bit.
 */
export function getViewPeelDepthMultiplier(offset: number): number {
  const fOff = Math.fround(Number.isFinite(offset) ? offset : 0);
  return Math.max(0.42, 5.0 + fOff * 2.5) / 5.0;
}

/**
 * Computes the camera-aligned `View` Peel (`axis === 3`) cut plane depth in fractal units,
 * matching WGSL `max(0.42, 5.0 + slicerOffset * 2.5) * uniformWorldScale` bit-for-bit.
 */
export function getViewPeelDepthFrac(offset: number, focusDist: number): number {
  return getViewPeelDepthMultiplier(offset) * clampFocusDist(focusDist);
}

/**
 * Returns `slicer` carrying `invert` synced from `renderConfig.flags.slicerInvert`
 * without allocating when the flag already matches.
 */
export function withSlicerInvert(
  slicer: SlicerProbeConfig | undefined,
  renderConfig?: { flags?: { slicerInvert?: boolean } },
): SlicerProbeConfig {
  const base = slicer ?? DEFAULT_SLICER;
  const invert = Boolean(renderConfig?.flags?.slicerInvert ?? base.invert);
  if (Boolean(base.invert) === invert) {
    return base;
  }
  return { ...base, invert };
}

/**
 * Attaches the camera-aligned peel plane (`viewPlane`) to `slicer` when `axis === 3`
 * so all CPU DE probes, orbit anchors, and zoom/pan cushions match WGSL View Peel.
 */
export function resolveSlicerForCamera(
  slicer: SlicerProbeConfig | undefined,
  cam: CameraState64,
): SlicerProbeConfig {
  if (!slicer?.enabled || slicer.axis !== 3) {
    return slicer ?? DEFAULT_SLICER;
  }
  const forward = getCameraForward(cam.rotation);
  return {
    enabled: true,
    offset: slicer.offset,
    axis: 3,
    invert: Boolean(slicer.invert),
    viewPlane: {
      origin: toFiniteVec3Tuple(cam.position),
      forward,
      depth: getViewPeelDepthFrac(slicer.offset, cam.focusDist),
    },
  };
}

/**
 * Returns the macro sculpture center adjusted for active world X/Y/Z slicer offset
 * (`[0, 0, 0]` when unsliced or using camera-aligned View Peel).
 */
export function getMacroOrigin(slicer: SlicerProbeConfig = DEFAULT_SLICER): Vec3Tuple {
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
 * Evaluates the signed slicer plane distance at local point `(px, py, pz)` for
 * World X/Y/Z (`axis 0..2`) or camera-aligned View Peel (`axis === 3`), applying
 * `slicerInvert` (`-1` sign flip) to match GPU `slicerSign`.
 */
export function evalSlicerSignedPlane(
  px: number,
  py: number,
  pz: number,
  slicerOffset: number,
  slicerAxis: number,
  viewPlane?: SlicerViewPlane,
  slicerInvert = false,
): number {
  const sign = slicerInvert ? -1.0 : 1.0;
  if (slicerAxis === 3) {
    return viewPlane
      ? ((px - viewPlane.origin[0]) * viewPlane.forward[0] +
          (py - viewPlane.origin[1]) * viewPlane.forward[1] +
          (pz - viewPlane.origin[2]) * viewPlane.forward[2] -
          viewPlane.depth) *
          sign
      : 1e30;
  }
  const raw =
    slicerAxis === 0
      ? px - slicerOffset
      : slicerAxis === 1
        ? py - slicerOffset
        : pz - slicerOffset;
  return raw * sign;
}

/**
 * Computes fast analytical ray-skip distance `t` up to just ahead of the active
 * `View` Peel cut plane, or reports `missedMaxDist` if the cut plane lies beyond `maxDist`.
 * Inverted View Peel keeps the slab in front of the plane so ray-skip is disabled.
 */
export function computeViewPeelRaySkip(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  viewPlane: SlicerViewPlane,
  worldScale: number,
  eps: number,
  maxDist: number,
  slicerInvert = false,
): { skipT?: number; missedMaxDist?: number } {
  if (slicerInvert) {
    return {};
  }
  const dirFwd =
    dx * viewPlane.forward[0] +
    dy * viewPlane.forward[1] +
    dz * viewPlane.forward[2];
  if (dirFwd <= 1e-6) {
    return {};
  }
  const origPlane =
    (ox - viewPlane.origin[0]) * viewPlane.forward[0] +
    (oy - viewPlane.origin[1]) * viewPlane.forward[1] +
    (oz - viewPlane.origin[2]) * viewPlane.forward[2] -
    viewPlane.depth;
  const tPlane = -origPlane / dirFwd;
  if (tPlane > maxDist) {
    return { missedMaxDist: tPlane };
  }
  const safeGap = Math.max(0.005 * worldScale, (eps * tPlane * 4.0) / Math.max(0.05, dirFwd));
  return { skipT: tPlane - safeGap };
}
