/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  evalFractalDE64Scalars,
  getItersPerOctave,
  getMaxCpuIters,
} from '../fractals/cpu';
import { type Vec3Like, clampFocusDist, toVec3Tuple } from '../math/precision';
import { computeViewPeelRaySkip, getViewPeelDepthFrac } from './slicer';
import {
  DEFAULT_SLICER,
  type FractalProbeParams,
  type ProbeRayOptions,
  type RayProbeResult,
  type SlicerProbeConfig,
  type SlicerViewPlane,
  resolveFocalOctaves,
} from './state';

export type { ProbeRayOptions, RayProbeResult };

/**
 * Raymarches a single ray in IEEE-754 float64 fractal space to determine surface hit distance,
 * matching GPU near-clip, hollow-shell secant crossing, and zoom-scaled escape limits.
 */
export function probeRay64(
  type: number,
  origin: Vec3Like,
  dir: Vec3Like,
  focusDist: number,
  params: FractalProbeParams,
  iterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
  options?: ProbeRayOptions,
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

  const fallback = isValidFractalId(type)
    ? getFractalDefinition(type).defaults.parameters
    : undefined;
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
    const peelSkip = computeViewPeelRaySkip(
      ox,
      oy,
      oz,
      dx,
      dy,
      dz,
      effectiveViewPlane,
      worldScale,
      eps,
      maxDist,
    );
    if (peelSkip.missedMaxDist !== undefined) {
      return { hit: false, dist: peelSkip.missedMaxDist, steps: 0, exhausted: false };
    }
    if (peelSkip.skipT !== undefined && peelSkip.skipT > t) {
      t = peelSkip.skipT;
      prevDist = peelSkip.skipT;
    }
  }

  for (let i = 0; i < maxSteps; i++) {
    const px = ox + dx * t;
    const py = oy + dy * t;
    const pz = oz + dz * t;

    const tLocal = t / worldScale;
    const coneOctaves = Math.max(
      0.0,
      log2Zoom + Math.log2(5.0 / Math.max(0.25, tLocal)) + focalOctaves,
    );
    const iterFloat = Math.min(
      maxCpuIters,
      Math.max(1.0, baseIterations + coneOctaves * itersPerOctave),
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
      effectiveViewPlane,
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
