/**
 * @license
 * SPDX-License-Identifier: MIT
 */

function evalMengerSponge64Core(
  px: number,
  py: number,
  pz: number,
  n: number,
  sf: number,
  safeScale: number,
  effCarve: number,
  phaseShift: number,
): number {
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

/**
 * Precomputes parameter constants for repeated Menger Sponge DE evaluations.
 */
export function createMengerEvaluator64(
  scale: number,
  carve: number,
  phaseShift: number,
): (px: number, py: number, pz: number, n: number, sf: number) => number {
  const safeScale = Math.max(1.0, scale);
  const effCarve = Math.max(0.0, Math.min(carve, Math.max(0.5, safeScale - 2.0)));
  return (px, py, pz, n, sf) =>
    evalMengerSponge64Core(px, py, pz, n, sf, safeScale, effCarve, phaseShift);
}

/**
 * Pure float64 Menger Sponge Distance Estimator matching the WGSL shader math.
 */
export function evalMengerSponge64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  carve: number,
  phaseShift: number,
  n: number,
  sf: number,
): number {
  const safeScale = Math.max(1.0, scale);
  const effCarve = Math.max(0.0, Math.min(carve, Math.max(0.5, safeScale - 2.0)));
  return evalMengerSponge64Core(px, py, pz, n, sf, safeScale, effCarve, phaseShift);
}
