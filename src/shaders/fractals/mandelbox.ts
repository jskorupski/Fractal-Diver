/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[4];

/**
 * Mandelbox (`id = 4`) WGSL distance estimators (`f32` & `df64`) and shader policy.
 */
export const MANDELBOX_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  itersPerOctaveWgsl: `return 0.85;`,
  df64IterCapWgsl: `maxIterCap = mix(clamp(32.0 + uniformLog2Zoom * 0.95, 36.0, 76.0), 80.0, effectiveSettle);`,
  preMinLipWgsl: `let mboxScaleAbs = abs(uniformParameters.y);
    let mboxMinLip = clamp(((mboxScaleAbs - 1.0) / (mboxScaleAbs + 1.0)) * 1.35, 0.45, 1.0);`,
  minLipWgsl: `mboxMinLip`,
  f32DispatchCallWgsl: `getMandelboxF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox)`,
  df64DispatchCallWgsl: `getMandelboxDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox, zeroMask)`,
  f32KernelWgsl: `
  fn getMandelboxF32(point: vec3<f32>, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let safeMinR2 = max(1e-12, minRadius * minRadius);
    let fixR2 = max(safeMinR2, fixedRadius * fixedRadius);
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var didIter = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }
      didIter = true;

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      z = clamp(z, vec3<f32>(-1.0), vec3<f32>(1.0)) * 2.0 - z;
      let r2 = dot(z, z);
      if (r2 < safeMinR2) {
        let k = fixR2 / safeMinR2;
        z = z * k;
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * k;
      } else if (r2 < fixR2) {
        let k = fixR2 / max(1e-30, r2);
        z = z * k;
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * k;
      }

      z = z * scale + point;
      if (scaleFactor > 1e15) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleBias = scaleBias * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * abs(scale) + scaleBias;
      orbitTrap = min(orbitTrap, r2);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 5 && dot(z, z) <= 16.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        let coneRatio = exp2(min(20.0, log2ConeRatio));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let lenD = length(z) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let dCurr = select(max(0.0, lenD - 20.0 * exp2(log2Zoom)), lenD, didIter);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = length(prevZ) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
  df64KernelWgsl: `
  fn dfBoxFold1(c: vec2<f32>, g: u32) -> vec2<f32> {
    if (c.x > 1.0 || (c.x == 1.0 && c.y > 0.0)) { return dfSub(vec2<f32>(2.0, 0.0), c, g); }
    if (c.x < -1.0 || (c.x == -1.0 && c.y < 0.0)) { return dfSub(vec2<f32>(-2.0, 0.0), c, g); }
    return c;
  }

  fn getMandelboxDf64(pt: df3, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let minR2Raw = dfTwoSqr(minRadius, g);
    let minR2 = select(minR2Raw, vec2<f32>(1e-12, 0.0), minR2Raw.x < 1e-12);
    let fixR2Raw = dfTwoSqr(fixedRadius, g);
    let fixR2 = select(fixR2Raw, minR2, fixR2Raw.x < minR2.x || (fixR2Raw.x == minR2.x && fixR2Raw.y < minR2.y));
    let fixOverMin = dfDiv(fixR2, minR2, g);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var didIter = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z.hi, z.hi) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }
      didIter = true;

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      let bx = dfBoxFold1(vec2<f32>(z.hi.x, z.lo.x), g);
      let by = dfBoxFold1(vec2<f32>(z.hi.y, z.lo.y), g);
      let bz = dfBoxFold1(vec2<f32>(z.hi.z, z.lo.z), g);
      z = df3(vec3<f32>(bx.x, by.x, bz.x), vec3<f32>(bx.y, by.y, bz.y));

      let r2 = df3DotSelf(z, g);
      let ltMin = r2.x < minR2.x || (r2.x == minR2.x && r2.y < minR2.y);
      let ltFix = r2.x < fixR2.x || (r2.x == fixR2.x && r2.y < fixR2.y);
      if (ltMin) {
        z = df3MulDf(z, fixOverMin, g);
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * (fixOverMin.x + fixOverMin.y);
      } else if (ltFix) {
        let safeR2 = select(r2, vec2<f32>(1e-30, 0.0), r2.x <= 1e-30);
        let k = dfDiv(fixR2, safeR2, g);
        z = df3MulDf(z, k, g);
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * (k.x + k.y);
      }

      z = df3Add(df3MulF32(z, scale, g), pt, g);
      if (scaleFactor > 1e15) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleBias = scaleBias * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * abs(scale) + scaleBias;
      orbitTrap = min(orbitTrap, r2.x);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 5 && dot(z.hi, z.hi) <= 16.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2(coneWorld);
        let coneRatio = exp2(min(20.0, log2ConeRatio));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let zLen = df3Length(z, g);
    let lenD = (zLen.x + zLen.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let dCurr = select(max(0.0, lenD - 20.0 * exp2(log2Zoom)), lenD, didIter);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let pLen = df3Length(prevZ, g);
      let dPrev = (pLen.x + pLen.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
};
