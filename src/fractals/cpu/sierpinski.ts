/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Pure float64 Sierpinski Tetrahedron IFS Distance Estimator matching the WGSL shader math.
 */
export function evalSierpinski64(
  px: number,
  py: number,
  pz: number,
  scale: number,
  twist: number,
  apexStretch: number,
  n: number,
  sf: number,
): number {
  const safeScale = Math.max(1.0, scale);
  const hasRot = Math.abs(twist) > 1e-12;
  const cA = Math.cos(twist);
  const sA = Math.sin(twist) * 0.5773502691896258;
  const kD = (1.0 - cA) / 3.0;
  let zx = px;
  let zy = py;
  let zz = pz;
  const offsetTerm = safeScale - 1.0;
  const clampedApex = Math.max(0.5, Math.min(1.5, apexStretch));
  const offZ = offsetTerm * clampedApex;
  const effApex = Math.max(1.0, clampedApex);
  const invEffApex = 1.0 / effApex;
  const invTetNorm = 1.0 / Math.sqrt(2.0 + invEffApex * invEffApex);
  const rAttr = Math.sqrt(2.0 + clampedApex * clampedApex);
  const tetLeaf64 = (x: number, y: number, z: number): number => {
    const za = z * invEffApex;
    const m = Math.max(
      Math.max(-x - y - za, x + y - za),
      Math.max(-x + y + za, x - y + za),
    );
    const tet = (m - 1.0) * invTetNorm;
    const sph = Math.hypot(x, y, z) - rAttr;
    return Math.max(0.0, Math.max(tet, sph));
  };

  const hasBlend = sf > 1e-6;
  const totalSteps = hasBlend ? n + 1 : n;
  let leafPrev = 0.0;
  let stepsDone = 0;
  let bailedEarly = false;

  for (let i = 0; i < totalSteps; i++) {
    if (zx * zx + zy * zy + zz * zz > 1e12) {
      bailedEarly = true;
      break;
    }
    if (hasBlend && i === n) {
      leafPrev = tetLeaf64(zx, zy, zz);
    }

    if (zx + zy < 0.0) {
      const t = zx;
      zx = -zy;
      zy = -t;
    }
    if (zx + zz < 0.0) {
      const t = zx;
      zx = -zz;
      zz = -t;
    }
    if (zy + zz < 0.0) {
      const t = zy;
      zy = -zz;
      zz = -t;
    }

    if (hasRot) {
      const dS = (zx + zy + zz) * kD;
      const nx = zx * cA + (zz - zy) * sA + dS;
      const ny = zy * cA + (zx - zz) * sA + dS;
      const nz = zz * cA + (zy - zx) * sA + dS;
      zx = nx;
      zy = ny;
      zz = nz;
    }

    zx = zx * safeScale - offsetTerm;
    zy = zy * safeScale - offsetTerm;
    zz = zz * safeScale - offZ;
    stepsDone = i + 1;
  }

  const leafNext = bailedEarly
    ? Math.max(0.0, Math.hypot(zx, zy, zz) - rAttr)
    : tetLeaf64(zx, zy, zz);
  const invScaleTotal = Math.pow(safeScale, -stepsDone);
  const dNext = leafNext * invScaleTotal;
  if (!hasBlend || bailedEarly) {
    return dNext;
  }
  const dPrev = leafPrev * invScaleTotal * safeScale;
  return dPrev + (dNext - dPrev) * sf;
}
