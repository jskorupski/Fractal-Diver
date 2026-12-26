/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { prepareFractalDE64 } from '../fractals/cpu';
import { type Vec3Like, clampFocusDist } from '../math/precision';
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

const LOG2_20 = Math.log2(20.0);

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
  let ox: number;
  let oy: number;
  let oz: number;
  if (Array.isArray(origin)) {
    ox = origin[0];
    oy = origin[1];
    oz = origin[2];
  } else {
    const oObj = origin as { readonly x: number; readonly y: number; readonly z: number };
    ox = oObj.x;
    oy = oObj.y;
    oz = oObj.z;
  }
  let rawDx: number;
  let rawDy: number;
  let rawDz: number;
  if (Array.isArray(dir)) {
    rawDx = dir[0];
    rawDy = dir[1];
    rawDz = dir[2];
  } else {
    const dObj = dir as { readonly x: number; readonly y: number; readonly z: number };
    rawDx = dObj.x;
    rawDy = dObj.y;
    rawDz = dObj.z;
  }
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
  const slicerInvert = Boolean(slicer?.invert);
  const slicerOffset = slicer?.offset ?? 0;
  const slicerAxis = slicer?.axis ?? 2;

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
      slicerInvert,
    );
    if (peelSkip.missedMaxDist !== undefined) {
      return { hit: false, dist: peelSkip.missedMaxDist, steps: 0, exhausted: false };
    }
    if (peelSkip.skipT !== undefined && peelSkip.skipT > t) {
      t = peelSkip.skipT;
      prevDist = peelSkip.skipT;
    }
  }

  const effectiveSlicer: SlicerProbeConfig =
    effectiveViewPlane && effectiveViewPlane !== slicer?.viewPlane
      ? {
          enabled: true,
          offset: slicerOffset,
          axis: slicerAxis,
          invert: slicerInvert,
          viewPlane: effectiveViewPlane,
        }
      : slicer;
  const prepared = prepareFractalDE64(type, params, effectiveSlicer);
  // Keep CPU depth probe under ~60us per ray even at 1e12x zoom
  const maxCpuIters = prepared.maxCpuIters;
  const itersPerOctave = prepared.itersPerOctave;
  const minConeBase = log2Zoom + focalOctaves;
  const satOctaveReq = (maxCpuIters - baseIterations) / itersPerOctave;
  const alwaysSaturated = satOctaveReq <= 0.0;
  const nearT = 0.25 * worldScale;
  const satVal = alwaysSaturated
    ? Infinity
    : worldScale * 5.0 * Math.pow(2.0, minConeBase - satOctaveReq) * (1.0 - 1e-12);
  // Preserve `Math.max(0.25, tLocal)` cone clamping: if even `nearT` is unsaturated, never saturate at t < nearT.
  const satMaxT = satVal < nearT ? -1 : satVal;

  for (let i = 0; i < maxSteps; i++) {
    const px = ox + dx * t;
    const py = oy + dy * t;
    const pz = oz + dz * t;

    let iterFloat: number;
    if (alwaysSaturated || t <= satMaxT) {
      iterFloat = maxCpuIters;
    } else {
      const log2Term = t <= nearT ? LOG2_20 : Math.log2((5.0 * worldScale) / t);
      const coneOctaves = Math.max(0.0, minConeBase + log2Term);
      iterFloat = Math.min(
        maxCpuIters,
        Math.max(1.0, baseIterations + coneOctaves * itersPerOctave),
      );
    }

    const signedDist = prepared.eval(px, py, pz, iterFloat);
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
