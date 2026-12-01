/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { POW2_NEG256 } from '../../math/precision';

function computeMandelbulbDist(
  r: number,
  deriv: number,
  shift: number,
  pLen: number,
): number {
  const safeR = r < 1.0 ? Math.max(0.25, r) : r;
  const factor = r < 1.0 ? 0.3 : 0.8;
  const baseDist = ((0.5 * Math.log(safeR) * safeR) / Math.max(1e-10, deriv)) * factor;
  const rawDist = shift > 0 ? baseDist * Math.pow(2, -shift) : baseDist;
  return pLen > 2.2
    ? Math.max(-2.0, Math.min(rawDist, pLen - 2.05))
    : Math.max(-2.0, Math.min(2.5, rawDist));
}

function evalMandelbulb64Core(
  px: number,
  py: number,
  pz: number,
  n: number,
  sf: number,
  safePower: number,
  safeMorph: number,
  cMix: number,
  hasMorph: boolean,
  hasTilt: boolean,
  cT: number,
  sT: number,
  sinPPi: number,
  cosPPi: number,
): number {
  const cx = hasMorph ? px * cMix + 0.4375 * safeMorph : px;
  const cy = hasMorph ? py * cMix - 0.3125 * safeMorph : py;
  const cz = hasMorph ? pz * cMix + 0.25 * safeMorph : pz;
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

      const rPow = Math.pow(safeRadius, safePower - 1.0);
      derivative = Math.max(1e-20, rPow * safePower * derivative + derivBias);

      const zr = rPow * safeRadius;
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

  const p2 = px * px + py * py + pz * pz;
  const pLen = p2 > 4.84 ? Math.sqrt(p2) : 0.0;

  const dNext = computeMandelbulbDist(radius, derivative, derivShift, pLen);
  if (!hasBlend || escapedEarly) {
    return dNext;
  }
  const dPrev = computeMandelbulbDist(prevRadius, prevDeriv, prevDerivShift, pLen);
  return dPrev + (dNext - dPrev) * sf;
}

/**
 * Precomputes parameter constants/trig for repeated Mandelbulb DE evaluations.
 */
export function createMandelbulbEvaluator64(
  power: number,
  tilt: number,
  morph: number,
): (px: number, py: number, pz: number, n: number, sf: number) => number {
  const safePower = Math.max(1.0, Math.min(24.0, power));
  const safeMorph = Math.max(-1.0, Math.min(1.0, morph));
  const absMorph = Math.abs(safeMorph);
  const cMix = 1.0 - absMorph;
  const hasMorph = absMorph > 1e-12;
  const hasTilt = Math.abs(tilt) > 1e-12;
  const cT = hasTilt ? Math.cos(tilt) : 1.0;
  const sT = hasTilt ? Math.sin(tilt) : 0.0;
  const isIntPow = Math.abs(safePower - Math.round(safePower)) < 1e-12;
  const intPow = Math.round(safePower);
  const sinPPi = isIntPow ? 0.0 : Math.sin(safePower * Math.PI);
  const cosPPi = isIntPow
    ? Math.abs(intPow) % 2 === 0
      ? 1.0
      : -1.0
    : Math.cos(safePower * Math.PI);
  return (px, py, pz, n, sf) =>
    evalMandelbulb64Core(
      px,
      py,
      pz,
      n,
      sf,
      safePower,
      safeMorph,
      cMix,
      hasMorph,
      hasTilt,
      cT,
      sT,
      sinPPi,
      cosPPi,
    );
}

/**
 * Pure float64 Mandelbulb Distance Estimator matching the WGSL shader math.
 */
export function evalMandelbulb64(
  px: number,
  py: number,
  pz: number,
  power: number,
  tilt: number,
  morph: number,
  n: number,
  sf: number,
): number {
  const safePower = Math.max(1.0, Math.min(24.0, power));
  const safeMorph = Math.max(-1.0, Math.min(1.0, morph));
  const absMorph = Math.abs(safeMorph);
  const cMix = 1.0 - absMorph;
  const hasMorph = absMorph > 1e-12;
  const hasTilt = Math.abs(tilt) > 1e-12;
  const cT = hasTilt ? Math.cos(tilt) : 1.0;
  const sT = hasTilt ? Math.sin(tilt) : 0.0;
  const isIntPow = Math.abs(safePower - Math.round(safePower)) < 1e-12;
  const intPow = Math.round(safePower);
  const sinPPi = isIntPow ? 0.0 : Math.sin(safePower * Math.PI);
  const cosPPi = isIntPow
    ? Math.abs(intPow) % 2 === 0
      ? 1.0
      : -1.0
    : Math.cos(safePower * Math.PI);
  return evalMandelbulb64Core(
    px,
    py,
    pz,
    n,
    sf,
    safePower,
    safeMorph,
    cMix,
    hasMorph,
    hasTilt,
    cT,
    sT,
    sinPPi,
    cosPPi,
  );
}
