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
  fn getSierpinskiF32(point: vec3<f32>, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let hasRot = abs(twist) > 1e-6;
    let cA = cos(twist);
    let sA = sin(twist) * 0.57735027;
    let kD = (1.0 - cA) * 0.33333334;
    let offXY = safeScale - 1.0;
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = offXY * clampedApex;
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 12.0), coneWorld > 0.0);
    var z = point;
    var folds: f32 = 0.0;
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
    var prevFolds = folds;
    var prevCount = 1.0;
    var stepsDone: f32 = 0.0;

    if (coneWorld > 0.0 && dot(z, z) > 9.0) {
      return vec2<f32>(max(0.0, length(z) - rAttr) * exp2(log2Zoom), 0.0);
    }

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > bailR2) { bailedEarly = true; break; }
      if (i == n && sf < 1e-5) { break; }

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevFolds = folds;
      prevCount = max(1.0, f32(i));

      if (z.x + z.y < 0.0) { z = vec3<f32>(-z.y, -z.x, z.z); folds = folds + 1.0; }
      if (z.x + z.z < 0.0) { z = vec3<f32>(-z.z, z.y, -z.x); folds = folds + 1.0; }
      if (z.y + z.z < 0.0) { z = vec3<f32>(z.x, -z.z, -z.y); folds = folds + 1.0; }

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
      stepsDone = f32(i + 1);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && dot(z, z) <= 4.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        let coneRatio = exp2(min(20.0, log2ConeRatio));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let rawLen = length(z);
    let effLen = select(rawLen, max(0.0, rawLen - rAttr), bailedEarly);
    let dCurr = effLen / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(folds / (1.5 * max(1.0, stepsDone)), 0.0, 1.0);
    if (hasBlend) {
      let dPrev = length(prevZ) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(prevFolds / (1.5 * prevCount), 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
  df64KernelWgsl: `
  fn getSierpinskiDf64(pt: df3, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    let scaleM1 = dfTwoSum(safeScale, -1.0, g);
    let clampedApex = clamp(apexStretch, 0.5, 1.5);
    let offZ = dfMulF32(scaleM1, clampedApex, g);
    let rAttr = sqrt(2.0 + clampedApex * clampedApex);
    let bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 12.0), coneWorld > 0.0);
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
    var folds: f32 = 0.0;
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
    var prevFolds = folds;
    var prevCount = 1.0;
    var stepsDone: f32 = 0.0;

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
      prevFolds = folds;
      prevCount = max(1.0, f32(i));

      let sxy = dfAdd(zx, zy, g);
      if (sxy.x < 0.0 || (sxy.x == 0.0 && sxy.y < 0.0)) {
        let tmp = -zx;
        zx = -zy;
        zy = tmp;
        folds = folds + 1.0;
      }
      let sxz = dfAdd(zx, zz, g);
      if (sxz.x < 0.0 || (sxz.x == 0.0 && sxz.y < 0.0)) {
        let tmp = -zx;
        zx = -zz;
        zz = tmp;
        folds = folds + 1.0;
      }
      let syz = dfAdd(zy, zz, g);
      if (syz.x < 0.0 || (syz.x == 0.0 && syz.y < 0.0)) {
        let tmp = -zy;
        zy = -zz;
        zz = tmp;
        folds = folds + 1.0;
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
      stepsDone = f32(i + 1);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      let zHiPost = vec3<f32>(zx.x, zy.x, zz.x);
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && dot(zHiPost, zHiPost) <= 4.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        let coneRatio = exp2(min(20.0, log2ConeRatio));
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
    let effLen = select(rawLen, max(0.0, rawLen - rAttr), bailedEarly);
    let dCurr = effLen / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(folds / (1.5 * max(1.0, stepsDone)), 0.0, 1.0);
    if (hasBlend) {
      let zPrev = df3(vec3<f32>(prevZx.x, prevZy.x, prevZz.x), vec3<f32>(prevZx.y, prevZy.y, prevZz.y));
      let pLen = df3Length(zPrev, g);
      let dPrev = (pLen.x + pLen.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(prevFolds / (1.5 * prevCount), 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
};
