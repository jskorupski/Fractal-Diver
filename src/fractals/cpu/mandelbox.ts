/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { POW2_NEG256 } from '../../math/precision';

/**
 * Pure float64 Mandelbox Distance Estimator matching the WGSL shader math.
 */
export function evalMandelbox64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  minRadius: number,
  fixedRadius: number,
  n: number,
  sf: number,
): number {
  let zx = px;
  let zy = py;
  let zz = pz;
  let scaleFactor = 1.0;
  const scaleBias = 1.0;
  let effScaleBias = scaleBias;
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
    scaleFactor = scaleFactor * absScale + effScaleBias;

    if (scaleFactor > 1e100) {
      scaleFactor *= POW2_NEG256;
      effScaleBias *= POW2_NEG256;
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
