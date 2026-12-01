/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { POW2_NEG256 } from '../../math/precision';

function computeJuliaDist(
  r: number,
  deriv: number,
  shift: number,
  pLen: number,
): number {
  const safeR = r < 1.0 ? Math.max(0.25, r) : r;
  const factor = r < 1.0 ? 0.2 : 0.5;
  const baseDist = (factor * safeR * Math.log(safeR)) / Math.max(1e-10, deriv);
  const rawDist = shift > 0 ? baseDist * Math.pow(2, -shift) : baseDist;
  return pLen > 2.0
    ? Math.max(-2.0, Math.min(rawDist, pLen - 1.8))
    : Math.max(-2.0, Math.min(rawDist, 2.5));
}

/**
 * Pure float64 4D Julia Set Distance Estimator matching the WGSL shader math.
 */
export function evalJulia64(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  n: number,
  sf: number,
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

  const p2 = px * px + py * py + pz * pz;
  const pLen = p2 > 4.0 ? Math.sqrt(p2) : 0.0;

  const dNext = computeJuliaDist(radius, derivative, derivShift, pLen);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeJuliaDist(prevRadius, prevDeriv, prevDerivShift, pLen);
  return dPrev + (dNext - dPrev) * sf;
}

/**
 * Precomputes parameter constants for repeated Julia DE evaluations.
 */
export function createJuliaEvaluator64(
  cx: number,
  cy: number,
  cz: number,
): (px: number, py: number, pz: number, n: number, sf: number) => number {
  return (px, py, pz, n, sf) => evalJulia64(px, py, pz, cx, cy, cz, n, sf);
}
