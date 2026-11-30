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
  itersPerOctaveWgsl: `return 1.0 / max(0.3, log2(max(1.25, param1)));`,
  df64IterCapWgsl: `let sIterScale = 1.0 / max(0.32, log2(max(1.25, uniformParameters.y)));
        let sSettledCap = clamp(64.0 * sIterScale, 64.0, 160.0);
        maxIterCap = mix(clamp(24.0 + uniformLog2Zoom * sIterScale, 32.0, sSettledCap), sSettledCap, effectiveSettle);`,
  f32DispatchCallWgsl: `getSierpinskiF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierp)`,
  df64DispatchCallWgsl: `getSierpinskiDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierpDf, zeroMask)`,
  f32KernelWgsl: `
  fn f32TetLeaf(z: vec3<f32>, invEffApex: f32, invTetNorm: f32, rAttr: f32) -> f32 {
    let za = z.z * invEffApex;
    let m = max(max(-z.x - z.y - za, z.x + z.y - za), max(-z.x + z.y + za, z.x - z.y + za));
    let tet = (m - 1.0) * invTetNorm;
    let sph = length(z) - rAttr;
    return max(0.0, max(tet, sph));
  }

  fn getSierpinskiF32(point: vec3<f32>, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let hasRot = abs(twist) > 1e-6;
    let cA = cos(twist);
    let sA = sin(twist) * 0.57735027;
    let kD = (1.0 - cA) * 0.33333334;
    let offXY = safeScale - 1.0;
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = offXY * clampedApex;
    let effApex = max(1.0, clampedApex);
    let invEffApex = 1.0 / effApex;
    let invTetNorm = 1.0 / sqrt(2.0 + invEffApex * invEffApex);
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 3.0), coneWorld > 0.0);
    var z = point;
    var minR2: f32 = 1e10;
    var wFolds: f32 = 0.0;
    var wSum: f32 = 0.0;
    var fbWeight: f32 = 1.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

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
      return vec2<f32>(max(0.0, length(z) - rAttr) * exp2(log2Zoom), 0.0);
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

      let sf1 = 1.0 - smoothstep(-0.45, 0.45, z.x + z.y);
      if (z.x + z.y < 0.0) { z = vec3<f32>(-z.y, -z.x, z.z); }
      let sf2 = 1.0 - smoothstep(-0.45, 0.45, z.x + z.z);
      if (z.x + z.z < 0.0) { z = vec3<f32>(-z.z, z.y, -z.x); }
      let sf3 = 1.0 - smoothstep(-0.45, 0.45, z.y + z.z);
      if (z.y + z.z < 0.0) { z = vec3<f32>(z.x, -z.z, -z.y); }
      let smoothFold = (sf1 + sf2 + sf3) * 0.5555556;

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
      var log2Cr: f32 = -20.0;
      var trapW = fbWeight;
      fbWeight = fbWeight * 0.55;
      if (coneWorld > 0.0) {
        log2Cr = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        trapW = smoothstep(-11.5, -8.5, log2Cr) * (1.0 - smoothstep(-7.5, -4.5, log2Cr));
        if (log2Cr < -3.5) {
          minR2 = min(minR2, r2Post);
        }
      } else {
        minR2 = min(minR2, r2Post);
      }
      wFolds = wFolds + smoothFold * trapW;
      wSum = wSum + trapW;

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && r2Post <= 4.0) {
        let coneRatio = exp2(min(20.0, log2Cr));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let rawLen = length(z);
    let effLen = select(f32TetLeaf(z, invEffApex, invTetNorm, rAttr), max(0.0, rawLen - rAttr), bailedEarly);
    let dCurr = effLen / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let sbCurr = clamp(wFolds / max(1e-4, wSum), 0.0, 1.0);
    let rtCurr = clamp(1.0 - sqrt(max(0.0, minR2)) * 0.55, 0.0, 1.0);
    let trapCurr = clamp((0.72 * sbCurr + 0.28 * rtCurr - 0.38) * 1.65, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = f32TetLeaf(prevZ, invEffApex, invTetNorm, rAttr) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let sbPrev = clamp(prevWFolds / max(1e-4, prevWSum), 0.0, 1.0);
      let rtPrev = clamp(1.0 - sqrt(max(0.0, prevMinR2)) * 0.55, 0.0, 1.0);
      let trapPrev = clamp((0.72 * sbPrev + 0.28 * rtPrev - 0.38) * 1.65, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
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

  fn getSierpinskiDf64(pt: df3, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    let scaleM1 = dfTwoSum(safeScale, -1.0, g);
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = dfMulF32(scaleM1, clampedApex, g);
    let effApex = max(1.0, clampedApex);
    let invEffApex = 1.0 / effApex;
    let invTetNorm = 1.0 / sqrt(2.0 + invEffApex * invEffApex);
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 3.0), coneWorld > 0.0);
    let hasRot = abs(twist) > 1e-6;
    var cA = vec2<f32>(1.0, 0.0);
    var sA = vec2<f32>(0.0, 0.0);
    var kD = vec2<f32>(0.0, 0.0);
    if (hasRot) {
      let sc = dfSinCos(vec2<f32>(twist, 0.0), g);
      cA = vec2<f32>(sc.z, sc.w);
      sA = dfMul(vec2<f32>(sc.x, sc.y), vec2<f32>(0.5773502588272095, 1.0362416702491828e-8), g);
      kD = dfMul(dfSub(vec2<f32>(1.0, 0.0), cA, g), vec2<f32>(0.3333333432674408, -9.934107758624577e-9), g);
    }
    var minR2: f32 = 1e10;
    var wFolds: f32 = 0.0;
    var wSum: f32 = 0.0;
    var fbWeight: f32 = 1.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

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
      let farLen = df3Length(pt, g);
      return vec2<f32>(max(0.0, (farLen.x + farLen.y) - rAttr) * exp2(log2Zoom), 0.0);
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

      let sf1 = 1.0 - smoothstep(-0.45, 0.45, zx.x + zy.x);
      let sxy = dfAdd(zx, zy, g);
      if (sxy.x < 0.0 || (sxy.x == 0.0 && sxy.y < 0.0)) {
        let tmp = -zx;
        zx = -zy;
        zy = tmp;
      }
      let sf2 = 1.0 - smoothstep(-0.45, 0.45, zx.x + zz.x);
      let sxz = dfAdd(zx, zz, g);
      if (sxz.x < 0.0 || (sxz.x == 0.0 && sxz.y < 0.0)) {
        let tmp = -zx;
        zx = -zz;
        zz = tmp;
      }
      let sf3 = 1.0 - smoothstep(-0.45, 0.45, zy.x + zz.x);
      let syz = dfAdd(zy, zz, g);
      if (syz.x < 0.0 || (syz.x == 0.0 && syz.y < 0.0)) {
        let tmp = -zy;
        zy = -zz;
        zz = tmp;
      }
      let smoothFold = (sf1 + sf2 + sf3) * 0.5555556;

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
      var log2Cr: f32 = -20.0;
      var trapW = fbWeight;
      fbWeight = fbWeight * 0.55;
      if (coneWorld > 0.0) {
        log2Cr = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        trapW = smoothstep(-11.5, -8.5, log2Cr) * (1.0 - smoothstep(-7.5, -4.5, log2Cr));
        if (log2Cr < -3.5) {
          minR2 = min(minR2, r2Post);
        }
      } else {
        minR2 = min(minR2, r2Post);
      }
      wFolds = wFolds + smoothFold * trapW;
      wSum = wSum + trapW;

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && r2Post <= 4.0) {
        let coneRatio = exp2(min(20.0, log2Cr));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let zCurr = df3(vec3<f32>(zx.x, zy.x, zz.x), vec3<f32>(zx.y, zy.y, zz.y));
    let zLen = df3Length(zCurr, g);
    let rawLen = zLen.x + zLen.y;
    var effLen: f32 = 0.0;
    if (bailedEarly) {
      effLen = max(0.0, rawLen - rAttr);
    } else {
      effLen = dfTetLeaf(zx, zy, zz, invEffApex, invTetNorm, rAttr, g);
    }
    let dCurr = effLen / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let sbCurr = clamp(wFolds / max(1e-4, wSum), 0.0, 1.0);
    let rtCurr = clamp(1.0 - sqrt(max(0.0, minR2)) * 0.55, 0.0, 1.0);
    let trapCurr = clamp((0.72 * sbCurr + 0.28 * rtCurr - 0.38) * 1.65, 0.0, 1.0);
    if (hasBlend) {
      let prevLen = dfTetLeaf(prevZx, prevZy, prevZz, invEffApex, invTetNorm, rAttr, g);
      let dPrev = prevLen / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let sbPrev = clamp(prevWFolds / max(1e-4, prevWSum), 0.0, 1.0);
      let rtPrev = clamp(1.0 - sqrt(max(0.0, prevMinR2)) * 0.55, 0.0, 1.0);
      let trapPrev = clamp((0.72 * sbPrev + 0.28 * rtPrev - 0.38) * 1.65, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
};
