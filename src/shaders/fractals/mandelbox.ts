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
  boundRadiusWgsl: `15.0`,
  itersPerOctaveWgsl: `return 0.85;`,
  df64IterCapWgsl: `maxIterCap = mix(clamp(32.0 + uniformLog2Zoom * 0.95, 36.0, 76.0), 80.0, effectiveSettle);`,
  preMinLipWgsl: `let mboxScaleAbs = abs(uniformParameters.y);
    let mboxMinLip = clamp(((mboxScaleAbs - 1.0) / (mboxScaleAbs + 1.0)) * 1.35, 0.45, 1.0);`,
  minLipWgsl: `mboxMinLip`,
  f32RayPrecompWgsl: `let mbxMinR2 = max(1e-12, uniformParameters.z * uniformParameters.z);
        let mbxFixR2 = max(mbxMinR2, uniformParameters.w * uniformParameters.w);
        let mbxLog2Third = log2(max(1e-30, 0.33 * rayKVal));
        preA = vec4<f32>(mbxMinR2, mbxFixR2, mbxFixR2 / mbxMinR2, mbxLog2Third);`,
  df64RayPrecompWgsl: `let mbxMinR2Raw = dfTwoSqr(uniformParameters.z, zeroMask);
        let mbxMinR2 = select(mbxMinR2Raw, vec2<f32>(1e-12, 0.0), mbxMinR2Raw.x < 1e-12);
        let mbxFixR2Raw = dfTwoSqr(uniformParameters.w, zeroMask);
        let mbxFixR2 = select(mbxFixR2Raw, mbxMinR2, mbxFixR2Raw.x < mbxMinR2.x || (mbxFixR2Raw.x == mbxMinR2.x && mbxFixR2Raw.y < mbxMinR2.y));
        let mbxFixOverMin = dfDiv(mbxFixR2, mbxMinR2, zeroMask);
        let mbxLog2Third = log2(max(1e-30, 0.33 * rayKVal));
        preA = vec4<f32>(mbxMinR2.x, mbxMinR2.y, mbxFixR2.x, mbxFixR2.y);
        preB = vec4<f32>(mbxFixOverMin.x, mbxFixOverMin.y, mbxLog2Third, 0.0);`,
  f32DispatchCallWgsl: `getMandelboxF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox)`,
  df64DispatchCallWgsl: `getMandelboxDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox, zeroMask)`,
  f32RayDispatchCallWgsl: `getMandelboxF32Ray(pt, params.y, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA)`,
  df64RayDispatchCallWgsl: `getMandelboxDf64Ray(ptDf, params.y, iterFloat, log2Zoom, zoomScale, coneWorld, rayKVal, preA, preB, zeroMask)`,
  f32KernelWgsl: `
  fn getMandelboxF32Ray(point: vec3<f32>, scale: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, kCone: f32, preA: vec4<f32>) -> vec2<f32> {
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let safeMinR2 = preA.x;
    let fixR2 = preA.y;
    let fixOverMin = preA.z;
    let log2ThirdKCone = preA.w;
    let hasConeCut = coneWorld > 0.0 && kCone > 0.0;
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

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
        z = z * fixOverMin;
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * fixOverMin;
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
      if (hasConeCut && i >= 5 && dot(z, z) <= 16.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2ConeWorld;
        if (log2ConeRatio >= log2ThirdKCone) {
          let coneRatio = exp2(min(20.0, log2ConeRatio));
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    var dCurr: f32 = 0.0;
    var trapCurr: f32 = 0.0;
    if (!hasBlend || blendW > 1e-5) {
      let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
      let lenD = length(z) / max(1e-30, scaleFactor) * currZoomScale;
      dCurr = select(max(0.0, lenD - 20.0 * zoomScale), lenD, didIter);
      trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 2.0, 0.0, 1.0);
    }
    if (hasBlend) {
      if (blendW >= 1.0 - 1e-5) {
        return vec2<f32>(dCurr, trapCurr);
      }
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = length(prevZ) / max(1e-30, prevScale) * prevZoomScale;
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 2.0, 0.0, 1.0);
      if (blendW <= 1e-5) {
        return vec2<f32>(dPrev, trapPrev);
      }
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMandelboxF32(point: vec3<f32>, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeMinR2 = max(1e-12, minRadius * minRadius);
    let fixR2 = max(safeMinR2, fixedRadius * fixedRadius);
    let log2ThirdKCone = select(0.0, log2(max(1e-30, 0.33 * kCone)), kCone > 0.0);
    return getMandelboxF32Ray(
      point,
      scale,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      kCone,
      vec4<f32>(safeMinR2, fixR2, fixR2 / safeMinR2, log2ThirdKCone)
    );
  }
`,
  df64KernelWgsl: `
  fn dfBoxFold1(c: vec2<f32>, g: u32) -> vec2<f32> {
    let gt1 = c.x > 1.0 || (c.x == 1.0 && c.y > 0.0);
    let ltM1 = c.x < -1.0 || (c.x == -1.0 && c.y < 0.0);
    if (!gt1 && !ltM1) { return c; }
    return dfAddF32(-c, select(-2.0, 2.0, gt1), g);
  }

  fn getMandelboxDf64Ray(pt: df3, scale: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, coneWorld: f32, kCone: f32, preA: vec4<f32>, preB: vec4<f32>, g: u32) -> vec2<f32> {
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let minR2 = vec2<f32>(preA.x, preA.y);
    let fixR2 = vec2<f32>(preA.z, preA.w);
    let fixOverMin = vec2<f32>(preB.x, preB.y);
    let log2ThirdKCone = preB.z;
    let hasConeCut = coneWorld > 0.0 && kCone > 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let log2ConeWorld = select(0.0, log2(max(1e-30, coneWorld)), coneWorld > 0.0);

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

      let r2Hi = dot(z.hi, z.hi);
      var r2Trap = r2Hi;
      var r2 = vec2<f32>(r2Hi, 0.0);
      var ltMin = r2Hi < minR2.x * 0.98 - 1e-5;
      var ltFix = false;
      if (!ltMin && r2Hi <= fixR2.x * 1.02 + 1e-5) {
        r2 = df3DotSelf(z, g);
        r2Trap = r2.x;
        ltMin = r2.x < minR2.x || (r2.x == minR2.x && r2.y < minR2.y);
        ltFix = r2.x < fixR2.x || (r2.x == fixR2.x && r2.y < fixR2.y);
      }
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
      orbitTrap = min(orbitTrap, r2Trap);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (hasConeCut && i >= 5 && dot(z.hi, z.hi) <= 16.0) {
        let log2ConeRatio = log2(max(1e-30, scaleFactor)) + scaleLog2 - log2Zoom + log2ConeWorld;
        if (log2ConeRatio >= log2ThirdKCone) {
          let coneRatio = exp2(min(20.0, log2ConeRatio));
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    var dCurr: f32 = 0.0;
    var trapCurr: f32 = 0.0;
    if (!hasBlend || blendW > 1e-5) {
      let zLenF = length(z.hi + z.lo);
      let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
      let lenD = zLenF / max(1e-30, scaleFactor) * currZoomScale;
      dCurr = select(max(0.0, lenD - 20.0 * zoomScale), lenD, didIter);
      trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 2.0, 0.0, 1.0);
    }
    if (hasBlend) {
      if (blendW >= 1.0 - 1e-5) {
        return vec2<f32>(dCurr, trapCurr);
      }
      let pLenF = length(prevZ.hi + prevZ.lo);
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = pLenF / max(1e-30, prevScale) * prevZoomScale;
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 2.0, 0.0, 1.0);
      if (blendW <= 1e-5) {
        return vec2<f32>(dPrev, trapPrev);
      }
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMandelboxDf64(pt: df3, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let minR2Raw = dfTwoSqr(minRadius, g);
    let minR2 = select(minR2Raw, vec2<f32>(1e-12, 0.0), minR2Raw.x < 1e-12);
    let fixR2Raw = dfTwoSqr(fixedRadius, g);
    let fixR2 = select(fixR2Raw, minR2, fixR2Raw.x < minR2.x || (fixR2Raw.x == minR2.x && fixR2Raw.y < minR2.y));
    let fixOverMin = dfDiv(fixR2, minR2, g);
    let log2ThirdKCone = select(0.0, log2(max(1e-30, 0.33 * kCone)), kCone > 0.0);
    return getMandelboxDf64Ray(
      pt,
      scale,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      coneWorld,
      kCone,
      vec4<f32>(minR2.x, minR2.y, fixR2.x, fixR2.y),
      vec4<f32>(fixOverMin.x, fixOverMin.y, log2ThirdKCone, 0.0),
      g
    );
  }
`,
};
