/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[0];

/**
 * Mandelbulb (`id = 0`) WGSL distance estimators (`f32` & `df64`) and shader policy.
 */
export const MANDELBULB_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  boundRadiusWgsl: `select(2.6, 3.6, uniformParameters.y < 1.85)`,
  itersPerOctaveWgsl: `return max(0.45, 1.5 / max(1.0, log2(max(2.0, param1))));`,
  df64IterCapWgsl: `let mbScale = 3.0 / max(0.85, log2(max(1.5, uniformParameters.y)));
        let mbSettledCap = clamp(42.0 * mbScale, 42.0, 96.0);
        maxIterCap = mix(clamp(20.0 + uniformLog2Zoom * (0.55 * mbScale), 28.0, mbSettledCap), mbSettledCap, effectiveSettle);`,
  minLipWgsl: `0.45`,
  f32RayPrecompWgsl: `let mbSafeP = clamp(uniformParameters.y, 1.0, 24.0);
        let mbIsIntP = abs(mbSafeP - round(mbSafeP)) < 1e-5 && mbSafeP >= 1.0 && mbSafeP <= 24.0;
        var mbSinPPi: f32 = 0.0;
        var mbCosPPi: f32 = 1.0;
        if (!mbIsIntP) {
          mbSinPPi = sin(mbSafeP * 3.14159265);
          mbCosPPi = cos(mbSafeP * 3.14159265);
        }
        var mbCT: f32 = 1.0;
        var mbST: f32 = 0.0;
        if (abs(uniformParameters.z) > 1e-6) {
          mbCT = cos(uniformParameters.z);
          mbST = sin(uniformParameters.z);
        }
        preA = vec4<f32>(mbSinPPi, mbCosPPi, mbCT, mbST);`,
  df64RayPrecompWgsl: `if (abs(uniformParameters.z) > 1e-6) {
          preA = dfSinCos(vec2<f32>(uniformParameters.z, 0.0), zeroMask);
        } else {
          preA = vec4<f32>(0.0, 0.0, 1.0, 0.0);
        }`,
  f32DispatchCallWgsl: `getMandelbulbF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kEscape)`,
  df64DispatchCallWgsl: `getMandelbulbDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroMask)`,
  f32RayDispatchCallWgsl: `getMandelbulbF32Ray(pt, params.y, params.z, params.w, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA)`,
  df64RayDispatchCallWgsl: `getMandelbulbDf64Ray(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA, zeroMask)`,
  f32KernelWgsl: `
  fn getMandelbulbF32Ray(point: vec3<f32>, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, log2KEscape: f32, preA: vec4<f32>) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    let safeMorph = clamp(morph, -1.0, 1.0);
    let absMorph = abs(safeMorph);
    let cMix = 1.0 - absMorph;
    let hasMorph = absMorph > 1e-6;
    let c = select(point, point * cMix + vec3<f32>(0.4375, -0.3125, 0.25) * safeMorph, hasMorph);
    var z = point;
    var derivative: f32 = 1.0;
    var derivBias: f32 = cMix;
    var derivLog2: f32 = 0.0;
    var radius = length(z);
    var orbitTrap = dot(z, z);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let p2 = dot(point, point);
    let pLen = select(0.0, sqrt(p2), p2 > 4.84);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    let intPow = i32(round(safePower));
    let sinPPi = preA.x;
    let cosPPi = preA.y;
    let hasTilt = abs(tilt) > 1e-6;
    let cT = preA.z;
    let sT = preA.w;
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && radius > 2.0) {
        let log2DerivWorld = log2(max(1e-30, derivative)) + derivLog2 - log2Zoom;
        if (log2DerivWorld + log2ConeWorld > log2KEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = hubbardDouadyDistWithScale(radius, 0.0, derivative, derivLog2, pLen, log2Zoom, zoomScale, 0.4, 0.15, 2.2, 2.05, 0u);
        trapPrev = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivBias = derivBias * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      if (radius < 1e-18) {
        derivative = max(1e-20, select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4));
        z = c;
      } else {
        let rho2 = z.x * z.x + z.y * z.y;
        let rho = sqrt(rho2);
        var v = vec3<f32>(0.0, 0.0, 0.0);
        if (isIntPow) {
          var rPowNm1: f32 = 1.0;
          if (intPow == 8) {
            let r2 = radius * radius;
            let r4 = r2 * r2;
            rPowNm1 = (radius * r2) * r4;
          } else {
            var rBase = radius;
            var eRem: u32 = u32(max(0, intPow - 1));
            for (var pe: u32 = 0u; pe < 5u; pe = pe + 1u) {
              if (eRem == 0u) { break; }
              if ((eRem & 1u) != 0u) { rPowNm1 = rPowNm1 * rBase; }
              eRem = eRem >> 1u;
              if (eRem != 0u) { rBase = rBase * rBase; }
            }
          }
          derivative = max(1e-20, rPowNm1 * safePower * derivative + derivBias);
          let thetaPow = f32ComplexPowInt(z.z, rho, intPow);
          var phiPow = vec2<f32>(1.0, 0.0);
          if (rho >= 1e-18) {
            let invRho = 1.0 / rho;
            phiPow = f32ComplexPowInt(z.x * invRho, z.y * invRho, intPow);
          }
          v = vec3<f32>(
            thetaPow.y * phiPow.x,
            thetaPow.y * phiPow.y,
            thetaPow.x
          );
        } else {
          derivative = max(1e-20, pow(radius, safePower - 1.0) * safePower * derivative + derivBias);
          let zr = pow(radius, safePower);
          let alpha = atan2(rho, abs(z.z));
          let pa = safePower * alpha;
          let sa = sin(pa);
          let ca = cos(pa);
          let sinTP = select(sinPPi * ca - cosPPi * sa, sa, z.z >= 0.0);
          let cosTP = select(cosPPi * ca + sinPPi * sa, ca, z.z >= 0.0);
          var cosPPhi: f32 = 1.0;
          var sinPPhi: f32 = 0.0;
          if (rho >= 1e-18) {
            let pPhi = atan2(z.y, z.x) * safePower;
            cosPPhi = cos(pPhi);
            sinPPhi = sin(pPhi);
          }
          v = zr * vec3<f32>(
            sinTP * cosPPhi,
            sinTP * sinPPhi,
            cosTP
          );
        }
        if (hasTilt) {
          let ny = v.y * cT - v.z * sT;
          let nz = v.y * sT + v.z * cT;
          v.y = ny;
          v.z = nz;
        }
        z = v + c;
      }

      radius = length(z);
      orbitTrap = min(orbitTrap, dot(z, z));
      if (i == n) { break; }
    }

    let dCurr = hubbardDouadyDistWithScale(radius, 0.0, derivative, derivLog2, pLen, log2Zoom, zoomScale, 0.4, 0.15, 2.2, 2.05, 0u);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMandelbulbF32(point: vec3<f32>, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    var sinPPi: f32 = 0.0;
    var cosPPi: f32 = 1.0;
    if (!isIntPow) {
      sinPPi = sin(safePower * 3.14159265);
      cosPPi = cos(safePower * 3.14159265);
    }
    var cT: f32 = 1.0;
    var sT: f32 = 0.0;
    if (abs(tilt) > 1e-6) {
      cT = cos(tilt);
      sT = sin(tilt);
    }
    return getMandelbulbF32Ray(
      point,
      power,
      tilt,
      morph,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      log2(max(1e-6, kEscape)),
      vec4<f32>(sinPPi, cosPPi, cT, sT)
    );
  }
`,
  df64KernelWgsl: `
  fn getMandelbulbDf64Ray(pt: df3, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, log2KEscape: f32, scTilt: vec4<f32>, g: u32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    let safeMorph = clamp(morph, -1.0, 1.0);
    let absMorph = abs(safeMorph);
    let cMix = 1.0 - absMorph;
    let hasMorph = absMorph > 1e-6;
    var cDf = pt;
    if (hasMorph) {
      let ptScaled = df3MulF32(pt, cMix, g);
      let jx = dfTwoProd(0.4375, safeMorph, g);
      let jy = dfTwoProd(-0.3125, safeMorph, g);
      let jz = dfTwoProd(0.25, safeMorph, g);
      let jVec = df3(vec3<f32>(jx.x, jy.x, jz.x), vec3<f32>(jx.y, jy.y, jz.y));
      cDf = df3Add(ptScaled, jVec, g);
    }
    var z = pt;
    var derivative: f32 = 1.0;
    var derivBias: f32 = cMix;
    var derivLog2: f32 = 0.0;
    var zx = vec2<f32>(z.hi.x, z.lo.x);
    var zy = vec2<f32>(z.hi.y, z.lo.y);
    var zz = vec2<f32>(z.hi.z, z.lo.z);
    var zx2 = dfSqr(zx, g);
    var zy2 = dfSqr(zy, g);
    var zz2 = dfSqr(zz, g);
    var rho2 = dfAdd(zx2, zy2, g);
    var r2Df = dfAdd(rho2, zz2, g);
    var radius = sqrt(max(0.0, r2Df.x));
    var orbitTrap: f32 = r2Df.x;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let p2 = dot(pt.hi, pt.hi);
    let pLen = select(0.0, sqrt(p2), p2 > 4.84);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    let intPow = i32(round(safePower));
    let hasTilt = abs(tilt) > 1e-6;
    let sTDf = vec2<f32>(scTilt.x, scTilt.y);
    let cTDf = vec2<f32>(scTilt.z, scTilt.w);
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (r2Df.x > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2Df.x > 4.0) {
        let log2DerivWorld = log2(max(1e-30, derivative)) + derivLog2 - log2Zoom;
        if (log2DerivWorld + log2ConeWorld > log2KEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        let rDfN = dfSqrt(r2Df, g);
        dPrev = hubbardDouadyDistWithScale(rDfN.x, rDfN.y, derivative, derivLog2, pLen, log2Zoom, zoomScale, 0.4, 0.15, 2.2, 2.05, g);
        trapPrev = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivBias = derivBias * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      if (radius < 1e-18) {
        derivative = max(1e-20, select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4));
        z = cDf;
      } else {
        if (isIntPow) {
          var rPowNm1: f32 = 1.0;
          if (intPow == 8) {
            let r2 = radius * radius;
            let r4 = r2 * r2;
            rPowNm1 = (radius * r2) * r4;
          } else {
            var rBase = radius;
            var eRem: u32 = u32(max(0, intPow - 1));
            for (var pe: u32 = 0u; pe < 5u; pe = pe + 1u) {
              if (eRem == 0u) { break; }
              if ((eRem & 1u) != 0u) { rPowNm1 = rPowNm1 * rBase; }
              eRem = eRem >> 1u;
              if (eRem != 0u) { rBase = rBase * rBase; }
            }
          }
          derivative = max(1e-20, rPowNm1 * safePower * derivative + derivBias);
        } else {
          derivative = max(1e-20, pow(radius, safePower - 1.0) * safePower * derivative + derivBias);
        }
        var invRho = vec2<f32>(0.0, 0.0);
        var rho = vec2<f32>(0.0, 0.0);
        if (rho2.x >= 1e-36) {
          invRho = dfInvSqrt(rho2, g);
          rho = dfMul(rho2, invRho, g);
        }

        var nx = vec2<f32>(0.0, 0.0);
        var ny = vec2<f32>(0.0, 0.0);
        var nz = vec2<f32>(0.0, 0.0);
        // Fast dfSqrt-free power-8 path: uses precomputed zz2/rho2/zx2/zy2 and
        // exact double-angle identities (cos 2a = 2 cos^2 a - 1) to cut df64 ops.
        if (isIntPow && intPow == 8) {
          let r1 = dfSub(zz2, rho2, g);
          let i1 = dfMul(zz, rho, g) * 2.0;
          let r2 = dfSub(dfSqr(r1, g), dfSqr(i1, g), g);
          let i2 = dfMul(r1, i1, g) * 2.0;
          nz = dfSub(dfSqr(r2, g), dfSqr(i2, g), g);
          let zrSin = dfMul(r2, i2, g) * 2.0;
          var pCos = vec2<f32>(1.0, 0.0);
          var pSin = vec2<f32>(0.0, 0.0);
          if (rho.x >= 1e-18) {
            let invR2 = dfSqr(invRho, g);
            let pr1 = dfMul(dfSub(zx2, zy2, g), invR2, g);
            let pi1 = dfMul(dfMul(zx, zy, g) * 2.0, invR2, g);
            let pr2 = dfAddF32(dfSqr(pr1, g) * 2.0, -1.0, g);
            let pi2 = dfMul(pr1, pi1, g) * 2.0;
            pCos = dfAddF32(dfSqr(pr2, g) * 2.0, -1.0, g);
            pSin = dfMul(pr2, pi2, g) * 2.0;
          }
          nx = dfMul(zrSin, pCos, g);
          ny = dfMul(zrSin, pSin, g);
        } else if (isIntPow) {
          let thetaPow = dfComplexPowInt(zz, rho, intPow, g);
          let zrCos = vec2<f32>(thetaPow.x, thetaPow.y);
          let zrSin = vec2<f32>(thetaPow.z, thetaPow.w);
          var phiPow = vec4<f32>(1.0, 0.0, 0.0, 0.0);
          if (rho.x >= 1e-18) {
            let cPhi = dfMul(zx, invRho, g);
            let sPhi = dfMul(zy, invRho, g);
            phiPow = dfComplexPowInt(cPhi, sPhi, intPow, g);
          }
          let pCos = vec2<f32>(phiPow.x, phiPow.y);
          let pSin = vec2<f32>(phiPow.z, phiPow.w);
          nx = dfMul(zrSin, pCos, g);
          ny = dfMul(zrSin, pSin, g);
          nz = zrCos;
        } else {
          let rDf = dfSqrt(r2Df, g);
          let lnR = dfLog(rDf, g);
          let rPowN = dfExp(dfMulF32(lnR, safePower, g), g);
          let theta = dfAtan2(rho, zz, g);
          let phi = dfAtan2(zy, zx, g);
          let thP = dfMulF32(theta, safePower, g);
          let phP = dfMulF32(phi, safePower, g);
          let scTheta = dfSinCos(thP, g);
          let scPhi = dfSinCos(phP, g);
          let zrSin = dfMul(rPowN, vec2<f32>(scTheta.x, scTheta.y), g);
          nx = dfMul(zrSin, vec2<f32>(scPhi.z, scPhi.w), g);
          ny = dfMul(zrSin, vec2<f32>(scPhi.x, scPhi.y), g);
          nz = dfMul(rPowN, vec2<f32>(scTheta.z, scTheta.w), g);
        }
        if (hasTilt) {
          let rY = dfSub(dfMul(ny, cTDf, g), dfMul(nz, sTDf, g), g);
          let rZ = dfAdd(dfMul(ny, sTDf, g), dfMul(nz, cTDf, g), g);
          ny = rY;
          nz = rZ;
        }
        let zTerm = df3(vec3<f32>(nx.x, ny.x, nz.x), vec3<f32>(nx.y, ny.y, nz.y));
        z = df3Add(zTerm, cDf, g);
      }

      zx = vec2<f32>(z.hi.x, z.lo.x);
      zy = vec2<f32>(z.hi.y, z.lo.y);
      zz = vec2<f32>(z.hi.z, z.lo.z);
      zx2 = dfSqr(zx, g);
      zy2 = dfSqr(zy, g);
      zz2 = dfSqr(zz, g);
      rho2 = dfAdd(zx2, zy2, g);
      r2Df = dfAdd(rho2, zz2, g);
      radius = sqrt(max(0.0, r2Df.x));
      orbitTrap = min(orbitTrap, r2Df.x);
      if (i == n) { break; }
    }

    let rDfFinal = dfSqrt(r2Df, g);
    let dCurr = hubbardDouadyDistWithScale(rDfFinal.x, rDfFinal.y, derivative, derivLog2, pLen, log2Zoom, zoomScale, 0.4, 0.15, 2.2, 2.05, g);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMandelbulbDf64(pt: df3, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: u32) -> vec2<f32> {
    var scTilt = vec4<f32>(0.0, 0.0, 1.0, 0.0);
    if (abs(tilt) > 1e-6) {
      scTilt = dfSinCos(vec2<f32>(tilt, 0.0), g);
    }
    return getMandelbulbDf64Ray(
      pt,
      power,
      tilt,
      morph,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      log2(max(1e-6, kEscape)),
      scTilt,
      g
    );
  }
`,
};
