/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { POW2_NEG256 } from '../../math/precision';

function evalApollonian64Core(
  px: number,
  py: number,
  pz: number,
  n: number,
  sf: number,
  safeScale: number,
  hasTwist: boolean,
  canPeriod2: boolean,
  cT: number,
  sT: number,
  hSh: number,
): number {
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

/**
 * Precomputes parameter trig/constants for repeated Apollonian DE evaluations.
 */
export function createApollonianEvaluator64(
  scale: number,
  twist: number,
  cellShift: number,
): (px: number, py: number, pz: number, n: number, sf: number) => number {
  const safeScale = Math.max(0.05, Math.abs(scale));
  const hasTwist = Math.abs(twist) > 1e-12;
  const hasShift = Math.abs(cellShift) > 1e-12;
  const canPeriod2 = !hasTwist && !hasShift;
  const cT = hasTwist ? Math.cos(twist) : 1.0;
  const sT = hasTwist ? Math.sin(twist) : 0.0;
  const hSh = 0.5 + 0.5 * cellShift;
  return (px, py, pz, n, sf) =>
    evalApollonian64Core(
      px,
      py,
      pz,
      n,
      sf,
      safeScale,
      hasTwist,
      canPeriod2,
      cT,
      sT,
      hSh,
    );
}

/**
 * Pure float64 Apollonian Sphere Packing Distance Estimator matching the WGSL shader math.
 */
export function evalApollonian64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  twist: number,
  cellShift: number,
  n: number,
  sf: number,
): number {
  const safeScale = Math.max(0.05, Math.abs(scale));
  const hasTwist = Math.abs(twist) > 1e-12;
  const hasShift = Math.abs(cellShift) > 1e-12;
  const canPeriod2 = !hasTwist && !hasShift;
  const cT = hasTwist ? Math.cos(twist) : 1.0;
  const sT = hasTwist ? Math.sin(twist) : 0.0;
  const hSh = 0.5 + 0.5 * cellShift;
  return evalApollonian64Core(
    px,
    py,
    pz,
    n,
    sf,
    safeScale,
    hasTwist,
    canPeriod2,
    cT,
    sT,
    hSh,
  );
}
