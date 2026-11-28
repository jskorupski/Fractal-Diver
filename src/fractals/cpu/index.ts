/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { getFractalDefinition, isValidFractalId } from '../catalog';
import { evalSlicerSignedPlane } from '../../camera/slicer';
import {
  DEFAULT_SLICER,
  type FractalProbeParams,
  INSPECT_FOCAL_LENGTH,
  MAX_FOCUS_DIST,
  type SlicerProbeConfig,
  type SlicerViewPlane,
  resolveFocalOctaves,
} from '../../camera/state';
import {
  type Vec3Like,
  clampFocusDist,
  smoothstep01,
  toVec3Tuple,
} from '../../math/precision';
import { evalApollonian64 } from './apollonian';
import { evalJulia64 } from './julia';
import { evalMandelbox64 } from './mandelbox';
import { evalMandelbulb64 } from './mandelbulb';
import { evalMengerSponge64 } from './menger';
import { evalSierpinski64 } from './sierpinski';

export {
  evalApollonian64,
  evalJulia64,
  evalMandelbox64,
  evalMandelbulb64,
  evalMengerSponge64,
  evalSierpinski64,
};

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

export function getMaxCpuIters(type: number, param1: number = 2.0): number {
  if (type === 0) {
    const mbScale = 3.0 / Math.max(0.85, Math.log2(Math.max(1.5, param1)));
    return Math.min(96, Math.max(42, Math.round(42 * mbScale)));
  }
  if (type === 1) return 64;
  if (type === 2) return 560;
  if (type === 3) {
    return Math.min(
      160,
      Math.max(64, Math.round(64 / Math.max(0.32, Math.log2(Math.max(1.25, param1))))),
    );
  }
  if (type === 4) return 80;
  if (type === 5) return 56;
  return 64;
}

export function computeCpuIterAtLocal(
  type: number,
  focusDist: number,
  baseIterations: number,
  param1: number,
  tLocal = 0.40,
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  const safeD = clampFocusDist(focusDist);
  const coneOctaves = Math.max(
    0.0,
    Math.log2(5.0 / safeD) + Math.log2(5.0 / Math.max(0.25, tLocal)) + resolveFocalOctaves(focalLength),
  );
  return Math.min(
    getMaxCpuIters(type, param1),
    Math.max(1.0, baseIterations + coneOctaves * getItersPerOctave(type, param1)),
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
  focalLength = INSPECT_FOCAL_LENGTH,
): number {
  return computeCpuIterAtLocal(type, focusDist, baseIterations, param1, 0.40, focalLength);
}

export function getFractalBoundRadius(type: number): number {
  return isValidFractalId(type)
    ? getFractalDefinition(type).capabilities.boundRadius
    : Infinity;
}

/**
 * Finite fractals (`0..4`) occupy bounded macro regions around `[0,0,0]`; Apollonian (`5`)
 * forms an infinite periodic lattice without a unique sculpture center.
 */
export function isFiniteFractal(type: number): boolean {
  return isValidFractalId(type)
    ? getFractalDefinition(type).capabilities.finite
    : true;
}

/**
 * Returns the canonical home overview `focusDist` (`5.0 / config.zoom`) for `type`.
 */
export function getHomeFocusDist(type: number): number {
  const homeZoom = isValidFractalId(type) ? getFractalDefinition(type).defaults.zoom : 1.0;
  const safeZoom = Number.isFinite(homeZoom) && homeZoom > 0 ? homeZoom : 1.0;
  return clampFocusDist(5.0 / safeZoom);
}

/**
 * Per-fractal maximum zoom-out `focusDist` (`4.5 * homeD`, bounded by `MAX_FOCUS_DIST`)
 * so interactive zoom-out cannot push the fractal away into a microscopic dot.
 */
export function getMaxFocusDist(type: number): number {
  return Math.min(MAX_FOCUS_DIST, getHomeFocusDist(type) * 4.5);
}

export function evalFractalDE64Scalars(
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
  viewPlane?: SlicerViewPlane,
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

  let d: number;
  if (!isValidFractalId(type)) {
    d = 10.0;
  } else {
    const slug = getFractalDefinition(type).slug;
    switch (slug) {
      case 'mandelbulb':
        d = evalMandelbulb64(px, py, pz, fp1, fp2, fp3, n, sf);
        break;
      case 'menger':
        d = evalMengerSponge64(px, py, pz, fp1, fp2, fp3, n, sf);
        break;
      case 'julia':
        d = evalJulia64(px, py, pz, fp2, fp3, fp1, n, sf);
        break;
      case 'sierpinski':
        d = evalSierpinski64(px, py, pz, fp1, fp2, fp3, n, sf);
        break;
      case 'mandelbox':
        d = evalMandelbox64(px, py, pz, fp1, fp2, fp3, n, sf);
        break;
      case 'apollonian':
        d = evalApollonian64(px, py, pz, fp1, fp2, fp3, n, sf);
        break;
    }
  }

  if (slicerEnabled) {
    const planeDist = evalSlicerSignedPlane(px, py, pz, fSlicerOffset, slicerAxis, viewPlane);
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
  p: Vec3Like,
  params: FractalProbeParams,
  iterations: number,
  slicer: SlicerProbeConfig = DEFAULT_SLICER,
): number {
  const [px, py, pz] = toVec3Tuple(p);
  const fallback = isValidFractalId(type) ? getFractalDefinition(type).defaults.parameters : undefined;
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
    slicer?.viewPlane,
  );
}
