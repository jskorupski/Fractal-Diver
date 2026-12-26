/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[3];

/**
 * Sierpinski Tetrahedron (`id = 3`) WGSL distance estimators (`f32` & `df64`) and shader policy.
 */
export const SIERPINSKI_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  boundRadiusWgsl: `3.05`,
  itersPerOctaveWgsl: `return 1.0 / max(0.3, log2(max(1.25, param1)));`,
  df64IterCapWgsl: `let sIterScale = 1.0 / max(0.32, log2(max(1.25, uniformParameters.y)));
        let sSettledCap = clamp(64.0 * sIterScale, 64.0, 160.0);
        maxIterCap = mix(clamp(24.0 + uniformLog2Zoom * sIterScale, 32.0, sSettledCap), sSettledCap, effectiveSettle);`,
  f32RayPrecompWgsl: `let srSafeS = max(1.0, uniformParameters.y);
        var srCA: f32 = 1.0;
        var srSA: f32 = 0.0;
        var srKD: f32 = 0.0;
        if (abs(uniformParameters.z) > 1e-6) {
          srCA = cos(uniformParameters.z);
          srSA = sin(uniformParameters.z) * 0.57735027;
          srKD = (1.0 - srCA) * 0.33333334;
        }
        let srClampedApex = clamp(uniformParameters.w, 0.5, 1.5);
        let srInvEffApex = 1.0 / max(1.0, srClampedApex);
        let srInvTetNorm = 1.0 / sqrt(2.0 + srInvEffApex * srInvEffApex);
        let srRAttr = sqrt(2.0 + srClampedApex * srClampedApex);
        let srLog2Third = log2(max(1e-30, 0.33 * rayKVal));
        preA = vec4<f32>(srCA, srSA, srKD, srInvEffApex);
        preB = vec4<f32>(srInvTetNorm, srRAttr, log2(srSafeS), srLog2Third);`,
  df64RayPrecompWgsl: `let srSafeS = max(1.0, uniformParameters.y);
        let srScaleM1 = dfTwoSum(srSafeS, -1.0, zeroMask);
        let srClampedApex = clamp(uniformParameters.w, 0.5, 1.5);
        let srOffZ = dfMulF32(srScaleM1, srClampedApex, zeroMask);
        let srInvEffApex = 1.0 / max(1.0, srClampedApex);
        let srInvTetNorm = 1.0 / sqrt(2.0 + srInvEffApex * srInvEffApex);
        let srRAttr = sqrt(2.0 + srClampedApex * srClampedApex);
        var srCA = vec2<f32>(1.0, 0.0);
        var srSA = vec2<f32>(0.0, 0.0);
        var srKD = vec2<f32>(0.0, 0.0);
        if (abs(uniformParameters.z) > 1e-6) {
          let srSc = dfSinCos(vec2<f32>(uniformParameters.z, 0.0), zeroMask);
          srCA = vec2<f32>(srSc.z, srSc.w);
          srSA = dfMul(vec2<f32>(srSc.x, srSc.y), vec2<f32>(0.5773502588272095, 1.0362416702491828e-8), zeroMask);
          srKD = dfMul(dfSub(vec2<f32>(1.0, 0.0), srCA, zeroMask), vec2<f32>(0.3333333432674408, -9.934107758624577e-9), zeroMask);
        }
        let srLog2Third = log2(max(1e-30, 0.33 * rayKVal));
        preA = vec4<f32>(srSA.x, srSA.y, srCA.x, srCA.y);
        preB = vec4<f32>(srKD.x, srKD.y, srScaleM1.x, srScaleM1.y);
        preC = vec4<f32>(srOffZ.x, srOffZ.y, srInvEffApex, srInvTetNorm);
        preD = vec4<f32>(srRAttr, log2(srSafeS), srLog2Third, 0.0);`,
  f32DispatchCallWgsl: `getSierpinskiF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierp)`,
  df64DispatchCallWgsl: `getSierpinskiDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierpDf, zeroMask)`,
  f32RayDispatchCallWgsl: `getSierpinskiF32Ray(pt, params.y, params.z, params.w, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA, preB)`,
  df64RayDispatchCallWgsl: `getSierpinskiDf64Ray(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA, preB, preC, preD, zeroMask)`,
  f32KernelWgsl: `
  fn f32TetLeaf(z: vec3<f32>, invEffApex: f32, invTetNorm: f32, rAttr: f32) -> f32 {
    let za = z.z * invEffApex;
    let m = max(max(-z.x - z.y - za, z.x + z.y - za), max(-z.x + z.y + za, z.x - z.y + za));
    let tet = (m - 1.0) * invTetNorm;
    let sph = length(z) - rAttr;
    return max(0.0, max(tet, sph));
  }

  fn getSierpinskiF32Ray(point: vec3<f32>, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, kCone: f32, preA: vec4<f32>, preB: vec4<f32>) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let hasRot = abs(twist) > 1e-6;
    let cA = preA.x;
    let sA = preA.y;
    let kD = preA.z;
    let invEffApex = preA.w;
    let invTetNorm = preB.x;
    let rAttr = preB.y;
    let log2SafeScale = preB.z;
    let log2ThirdKCone = preB.w;
    let offXY = safeScale - 1.0;
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = offXY * clampedApex;
    let hasConeCut = coneWorld > 0.0 && kCone > 0.0;
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 3.0), coneWorld > 0.0);
    var z = point;
    var minR2: f32 = 1e10;
    var wFolds: f32 = 0.0;
    var wSum: f32 = 0.0;
    var fbWeight: f32 = 1.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var log2S: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

    var hasBlend = false;
    var bailedEarly = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevMinR2 = minR2;
    var prevWFolds = wFolds;
    var prevWSum = wSum;

    if (coneWorld > 0.0 && dot(z, z) > 9.0) {
      return vec2<f32>(max(0.0, length(z) - rAttr) * zoomScale, 0.0);
    }

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > bailR2) { bailedEarly = true; break; }
      if (i == n && sf < 1e-5) { break; }

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevMinR2 = minR2;
      prevWFolds = wFolds;
      prevWSum = wSum;

      log2S = log2S + log2SafeScale;
      let log2Cr = select(-20.0, log2S - log2Zoom + log2ConeWorld, coneWorld > 0.0);
      let needTrap = coneWorld <= 0.0 || (log2Cr > -11.5 && log2Cr < -4.5);

      var smoothFold: f32 = 0.0;
      if (needTrap) {
        let sf1 = 1.0 - smoothstep(-0.45, 0.45, z.x + z.y);
        if (z.x + z.y < 0.0) { z = vec3<f32>(-z.y, -z.x, z.z); }
        let sf2 = 1.0 - smoothstep(-0.45, 0.45, z.x + z.z);
        if (z.x + z.z < 0.0) { z = vec3<f32>(-z.z, z.y, -z.x); }
        let sf3 = 1.0 - smoothstep(-0.45, 0.45, z.y + z.z);
        if (z.y + z.z < 0.0) { z = vec3<f32>(z.x, -z.z, -z.y); }
        smoothFold = (sf1 + sf2 + sf3) * 0.5555556;
      } else {
        if (z.x + z.y < 0.0) { z = vec3<f32>(-z.y, -z.x, z.z); }
        if (z.x + z.z < 0.0) { z = vec3<f32>(-z.z, z.y, -z.x); }
        if (z.y + z.z < 0.0) { z = vec3<f32>(z.x, -z.z, -z.y); }
      }

      if (hasRot) {
        let dS = (z.x + z.y + z.z) * kD;
        z = vec3<f32>(
          z.x * cA + (z.z - z.y) * sA + dS,
          z.y * cA + (z.x - z.z) * sA + dS,
          z.z * cA + (z.y - z.x) * sA + dS
        );
      }

      z = z * safeScale - vec3<f32>(offXY, offXY, offZ);
      if (scaleFactor > 1e18) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * safeScale;

      let r2Post = dot(z, z);
      if (coneWorld > 0.0) {
        if (needTrap) {
          let trapW = smoothstep(-11.5, -8.5, log2Cr) * (1.0 - smoothstep(-7.5, -4.5, log2Cr));
          wFolds = wFolds + smoothFold * trapW;
          wSum = wSum + trapW;
        }
        if (log2Cr < -3.5) {
          minR2 = min(minR2, r2Post);
        }
      } else {
        let trapW = fbWeight;
        fbWeight = fbWeight * 0.55;
        minR2 = min(minR2, r2Post);
        wFolds = wFolds + smoothFold * trapW;
        wSum = wSum + trapW;
      }

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (hasConeCut && i >= 4 && r2Post <= 4.0 && log2Cr >= log2ThirdKCone) {
        let coneRatio = exp2(min(20.0, log2Cr));
        hasBlend = true;
        blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
        break;
      }
    }

    var dCurr: f32 = 0.0;
    var trapCurr: f32 = 0.0;
    if (!hasBlend || blendW > 1e-5) {
      var effLen: f32 = 0.0;
      if (bailedEarly) {
        effLen = max(0.0, length(z) - rAttr);
      } else {
        effLen = f32TetLeaf(z, invEffApex, invTetNorm, rAttr);
      }
      let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
      dCurr = effLen / max(1e-30, scaleFactor) * currZoomScale;
      let sbCurr = clamp(wFolds / max(1e-4, wSum), 0.0, 1.0);
      let rtCurr = clamp(1.0 - sqrt(max(0.0, minR2)) * 0.55, 0.0, 1.0);
      trapCurr = clamp((0.72 * sbCurr + 0.28 * rtCurr - 0.38) * 1.65, 0.0, 1.0);
    }
    if (hasBlend) {
      if (blendW >= 1.0 - 1e-5) {
        return vec2<f32>(dCurr, trapCurr);
      }
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = f32TetLeaf(prevZ, invEffApex, invTetNorm, rAttr) / max(1e-30, prevScale) * prevZoomScale;
      let sbPrev = clamp(prevWFolds / max(1e-4, prevWSum), 0.0, 1.0);
      let rtPrev = clamp(1.0 - sqrt(max(0.0, prevMinR2)) * 0.55, 0.0, 1.0);
      let trapPrev = clamp((0.72 * sbPrev + 0.28 * rtPrev - 0.38) * 1.65, 0.0, 1.0);
      if (blendW <= 1e-5) {
        return vec2<f32>(dPrev, trapPrev);
      }
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiF32(point: vec3<f32>, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var cA: f32 = 1.0;
    var sA: f32 = 0.0;
    var kD: f32 = 0.0;
    if (abs(twist) > 1e-6) {
      cA = cos(twist);
      sA = sin(twist) * 0.57735027;
      kD = (1.0 - cA) * 0.33333334;
    }
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let invEffApex = 1.0 / max(1.0, clampedApex);
    let invTetNorm = 1.0 / sqrt(2.0 + invEffApex * invEffApex);
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    let log2ThirdKCone = select(0.0, log2(max(1e-30, 0.33 * kCone)), kCone > 0.0);
    return getSierpinskiF32Ray(
      point,
      scale,
      twist,
      apexStretch,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      kCone,
      vec4<f32>(cA, sA, kD, invEffApex),
      vec4<f32>(invTetNorm, rAttr, log2(safeScale), log2ThirdKCone)
    );
  }
`,
  df64KernelWgsl: `
  fn dfTetLeaf(zx: vec2<f32>, zy: vec2<f32>, zz: vec2<f32>, invEffApex: f32, invTetNorm: f32, rAttr: f32, g: u32) -> f32 {
    let za = select(dfMulF32(zz, invEffApex, g), zz, invEffApex >= 0.999999);
    let nx = -zx;
    let ny = -zy;
    let nza = -za;
    let p0 = dfAdd(dfAdd(nx, ny, g), nza, g);
    let p1 = dfAdd(dfAdd(zx, zy, g), nza, g);
    let p2 = dfAdd(dfAdd(nx, zy, g), za, g);
    let p3 = dfAdd(dfAdd(zx, ny, g), za, g);
    let m01 = select(p1, p0, p0.x > p1.x || (p0.x == p1.x && p0.y > p1.y));
    let m23 = select(p3, p2, p2.x > p3.x || (p2.x == p3.x && p2.y > p3.y));
    let mMax = select(m23, m01, m01.x > m23.x || (m01.x == m23.x && m01.y > m23.y));
    let mSub = dfSubF32(mMax, 1.0, g);
    let tet = (mSub.x + mSub.y) * invTetNorm;
    let zLen = df3Length(df3(vec3<f32>(zx.x, zy.x, zz.x), vec3<f32>(zx.y, zy.y, zz.y)), g);
    let sph = (zLen.x + zLen.y) - rAttr;
    return max(0.0, max(tet, sph));
  }

  fn getSierpinskiDf64Ray(pt: df3, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, kCone: f32, preA: vec4<f32>, preB: vec4<f32>, preC: vec4<f32>, preD: vec4<f32>, g: u32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    let sA = vec2<f32>(preA.x, preA.y);
    let cA = vec2<f32>(preA.z, preA.w);
    let kD = vec2<f32>(preB.x, preB.y);
    let scaleM1 = vec2<f32>(preB.z, preB.w);
    let offZ = vec2<f32>(preC.x, preC.y);
    let invEffApex = preC.z;
    let invTetNorm = preC.w;
    let rAttr = preD.x;
    let log2SafeScale = preD.y;
    let log2ThirdKCone = preD.z;
    let hasConeCut = coneWorld > 0.0 && kCone > 0.0;
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 3.0), coneWorld > 0.0);
    let hasRot = abs(twist) > 1e-6;
    var minR2: f32 = 1e10;
    var wFolds: f32 = 0.0;
    var wSum: f32 = 0.0;
    var fbWeight: f32 = 1.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var log2S: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

    var hasBlend = false;
    var bailedEarly = false;
    var blendW = sf;
    var prevZx = zx;
    var prevZy = zy;
    var prevZz = zz;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevMinR2 = minR2;
    var prevWFolds = wFolds;
    var prevWSum = wSum;

    if (coneWorld > 0.0 && dot(pt.hi, pt.hi) > 9.0) {
      return vec2<f32>(max(0.0, length(pt.hi + pt.lo) - rAttr) * zoomScale, 0.0);
    }

    for (var i: i32 = 0; i < 256; i = i + 1) {
      let zHi = vec3<f32>(zx.x, zy.x, zz.x);
      if (dot(zHi, zHi) > bailR2) { bailedEarly = true; break; }
      if (i == n && sf < 1e-5) { break; }

      prevZx = zx;
      prevZy = zy;
      prevZz = zz;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevMinR2 = minR2;
      prevWFolds = wFolds;
      prevWSum = wSum;

      log2S = log2S + log2SafeScale;
      let log2Cr = select(-20.0, log2S - log2Zoom + log2ConeWorld, coneWorld > 0.0);
      let needTrap = coneWorld <= 0.0 || (log2Cr > -11.5 && log2Cr < -4.5);

      var smoothFold: f32 = 0.0;
      if (needTrap) {
        let fastXY = zx.x + zy.x;
        let sf1 = 1.0 - smoothstep(-0.45, 0.45, fastXY);
        var negXY = fastXY < 0.0;
        if (abs(fastXY) <= 1e-5 * (abs(zx.x) + abs(zy.x)) + 1e-30) {
          let sxy = dfAdd(zx, zy, g);
          negXY = sxy.x < 0.0 || (sxy.x == 0.0 && sxy.y < 0.0);
        }
        if (negXY) {
          let tmp = -zx;
          zx = -zy;
          zy = tmp;
        }
        let fastXZ = zx.x + zz.x;
        let sf2 = 1.0 - smoothstep(-0.45, 0.45, fastXZ);
        var negXZ = fastXZ < 0.0;
        if (abs(fastXZ) <= 1e-5 * (abs(zx.x) + abs(zz.x)) + 1e-30) {
          let sxz = dfAdd(zx, zz, g);
          negXZ = sxz.x < 0.0 || (sxz.x == 0.0 && sxz.y < 0.0);
        }
        if (negXZ) {
          let tmp = -zx;
          zx = -zz;
          zz = tmp;
        }
        let fastYZ = zy.x + zz.x;
        let sf3 = 1.0 - smoothstep(-0.45, 0.45, fastYZ);
        var negYZ = fastYZ < 0.0;
        if (abs(fastYZ) <= 1e-5 * (abs(zy.x) + abs(zz.x)) + 1e-30) {
          let syz = dfAdd(zy, zz, g);
          negYZ = syz.x < 0.0 || (syz.x == 0.0 && syz.y < 0.0);
        }
        if (negYZ) {
          let tmp = -zy;
          zy = -zz;
          zz = tmp;
        }
        smoothFold = (sf1 + sf2 + sf3) * 0.5555556;
      } else {
        let fastXY = zx.x + zy.x;
        var negXY = fastXY < 0.0;
        if (abs(fastXY) <= 1e-5 * (abs(zx.x) + abs(zy.x)) + 1e-30) {
          let sxy = dfAdd(zx, zy, g);
          negXY = sxy.x < 0.0 || (sxy.x == 0.0 && sxy.y < 0.0);
        }
        if (negXY) {
          let tmp = -zx;
          zx = -zy;
          zy = tmp;
        }
        let fastXZ = zx.x + zz.x;
        var negXZ = fastXZ < 0.0;
        if (abs(fastXZ) <= 1e-5 * (abs(zx.x) + abs(zz.x)) + 1e-30) {
          let sxz = dfAdd(zx, zz, g);
          negXZ = sxz.x < 0.0 || (sxz.x == 0.0 && sxz.y < 0.0);
        }
        if (negXZ) {
          let tmp = -zx;
          zx = -zz;
          zz = tmp;
        }
        let fastYZ = zy.x + zz.x;
        var negYZ = fastYZ < 0.0;
        if (abs(fastYZ) <= 1e-5 * (abs(zy.x) + abs(zz.x)) + 1e-30) {
          let syz = dfAdd(zy, zz, g);
          negYZ = syz.x < 0.0 || (syz.x == 0.0 && syz.y < 0.0);
        }
        if (negYZ) {
          let tmp = -zy;
          zy = -zz;
          zz = tmp;
        }
      }

      if (hasRot) {
        let dS = dfMul(dfAdd(dfAdd(zx, zy, g), zz, g), kD, g);
        let nx = dfAdd(dfAdd(dfMul(zx, cA, g), dfMul(dfSub(zz, zy, g), sA, g), g), dS, g);
        let ny = dfAdd(dfAdd(dfMul(zy, cA, g), dfMul(dfSub(zx, zz, g), sA, g), g), dS, g);
        let nz = dfAdd(dfAdd(dfMul(zz, cA, g), dfMul(dfSub(zy, zx, g), sA, g), g), dS, g);
        zx = nx;
        zy = ny;
        zz = nz;
      }

      zx = dfSub(dfMulF32(zx, safeScale, g), scaleM1, g);
      zy = dfSub(dfMulF32(zy, safeScale, g), scaleM1, g);
      zz = dfSub(dfMulF32(zz, safeScale, g), offZ, g);
      if (scaleFactor > 1e18) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * safeScale;

      let zHiPost = vec3<f32>(zx.x, zy.x, zz.x);
      let r2Post = dot(zHiPost, zHiPost);
      if (coneWorld > 0.0) {
        if (needTrap) {
          let trapW = smoothstep(-11.5, -8.5, log2Cr) * (1.0 - smoothstep(-7.5, -4.5, log2Cr));
          wFolds = wFolds + smoothFold * trapW;
          wSum = wSum + trapW;
        }
        if (log2Cr < -3.5) {
          minR2 = min(minR2, r2Post);
        }
      } else {
        let trapW = fbWeight;
        fbWeight = fbWeight * 0.55;
        minR2 = min(minR2, r2Post);
        wFolds = wFolds + smoothFold * trapW;
        wSum = wSum + trapW;
      }

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (hasConeCut && i >= 4 && r2Post <= 4.0 && log2Cr >= log2ThirdKCone) {
        let coneRatio = exp2(min(20.0, log2Cr));
        hasBlend = true;
        blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
        break;
      }
    }

    var dCurr: f32 = 0.0;
    var trapCurr: f32 = 0.0;
    if (!hasBlend || blendW > 1e-5) {
      var effLen: f32 = 0.0;
      if (bailedEarly) {
        let rawLen = length(vec3<f32>(zx.x + zx.y, zy.x + zy.y, zz.x + zz.y));
        effLen = max(0.0, rawLen - rAttr);
      } else {
        effLen = dfTetLeaf(zx, zy, zz, invEffApex, invTetNorm, rAttr, g);
      }
      let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
      dCurr = effLen / max(1e-30, scaleFactor) * currZoomScale;
      let sbCurr = clamp(wFolds / max(1e-4, wSum), 0.0, 1.0);
      let rtCurr = clamp(1.0 - sqrt(max(0.0, minR2)) * 0.55, 0.0, 1.0);
      trapCurr = clamp((0.72 * sbCurr + 0.28 * rtCurr - 0.38) * 1.65, 0.0, 1.0);
    }
    if (hasBlend) {
      if (blendW >= 1.0 - 1e-5) {
        return vec2<f32>(dCurr, trapCurr);
      }
      let prevLen = dfTetLeaf(prevZx, prevZy, prevZz, invEffApex, invTetNorm, rAttr, g);
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = prevLen / max(1e-30, prevScale) * prevZoomScale;
      let sbPrev = clamp(prevWFolds / max(1e-4, prevWSum), 0.0, 1.0);
      let rtPrev = clamp(1.0 - sqrt(max(0.0, prevMinR2)) * 0.55, 0.0, 1.0);
      let trapPrev = clamp((0.72 * sbPrev + 0.28 * rtPrev - 0.38) * 1.65, 0.0, 1.0);
      if (blendW <= 1e-5) {
        return vec2<f32>(dPrev, trapPrev);
      }
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiDf64(pt: df3, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let scaleM1 = dfTwoSum(safeScale, -1.0, g);
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = dfMulF32(scaleM1, clampedApex, g);
    let invEffApex = 1.0 / max(1.0, clampedApex);
    let invTetNorm = 1.0 / sqrt(2.0 + invEffApex * invEffApex);
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    var cA = vec2<f32>(1.0, 0.0);
    var sA = vec2<f32>(0.0, 0.0);
    var kD = vec2<f32>(0.0, 0.0);
    if (abs(twist) > 1e-6) {
      let sc = dfSinCos(vec2<f32>(twist, 0.0), g);
      cA = vec2<f32>(sc.z, sc.w);
      sA = dfMul(vec2<f32>(sc.x, sc.y), vec2<f32>(0.5773502588272095, 1.0362416702491828e-8), g);
      kD = dfMul(dfSub(vec2<f32>(1.0, 0.0), cA, g), vec2<f32>(0.3333333432674408, -9.934107758624577e-9), g);
    }
    let log2ThirdKCone = select(0.0, log2(max(1e-30, 0.33 * kCone)), kCone > 0.0);
    return getSierpinskiDf64Ray(
      pt,
      scale,
      twist,
      apexStretch,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      kCone,
      vec4<f32>(sA.x, sA.y, cA.x, cA.y),
      vec4<f32>(kD.x, kD.y, scaleM1.x, scaleM1.y),
      vec4<f32>(offZ.x, offZ.y, invEffApex, invTetNorm),
      vec4<f32>(rAttr, log2(safeScale), log2ThirdKCone, 0.0),
      g
    );
  }
`,
};
