/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[5];

/**
 * Apollonian Gasket (`id = 5`) WGSL distance estimators (`f32` & `df64`) and shader policy.
 */
export const APOLLONIAN_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  itersPerOctaveWgsl: `return 0.75;`,
  df64IterCapWgsl: `maxIterCap = mix(clamp(12.0 + uniformLog2Zoom * 0.8, 28.0, 48.0), 56.0, effectiveSettle);`,
  baseOmegaWgsl: `0.72 / (1.0 + 0.65 * abs(uniformParameters.z) + 0.55 * abs(uniformParameters.w))`,
  f32RayPrecompWgsl: `var apCT: f32 = 1.0;
        var apST: f32 = 0.0;
        if (abs(uniformParameters.z) > 1e-6) {
          apCT = cos(uniformParameters.z);
          apST = sin(uniformParameters.z);
        }
        preA = vec4<f32>(apCT, apST, 0.5 + 0.5 * uniformParameters.w, max(0.05, abs(uniformParameters.y)));`,
  df64RayPrecompWgsl: `if (abs(uniformParameters.z) > 1e-6) {
          preA = dfSinCos(vec2<f32>(uniformParameters.z, 0.0), zeroMask);
        } else {
          preA = vec4<f32>(0.0, 0.0, 1.0, 0.0);
        }
        preB = vec4<f32>(dfBarrier(0.5 + 0.5 * uniformParameters.w, zeroMask), max(0.05, abs(uniformParameters.y)), 0.0, 0.0);`,
  f32DispatchCallWgsl: `getApollonianF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kCone)`,
  df64DispatchCallWgsl: `getApollonianDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeDf, zeroMask)`,
  f32RayDispatchCallWgsl: `getApollonianF32Ray(pt, params.z, params.w, iterFloat, log2Zoom, zoomScale, preA)`,
  df64RayDispatchCallWgsl: `getApollonianDf64Ray(ptDf, params.z, params.w, iterFloat, log2Zoom, zoomScale, preA, preB, zeroMask)`,
  f32KernelWgsl: `
  fn getApollonianF32Ray(point: vec3<f32>, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, preA: vec4<f32>) -> vec2<f32> {
    let hasTwist = abs(twist) > 1e-6;
    let hasShift = abs(cellShift) > 1e-6;
    let canPeriod2 = !hasTwist && !hasShift;
    let cT = preA.x;
    let sT = preA.y;
    let hSh = preA.z;
    let safeScale = preA.w;
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let clampedIter = clamp(iterFloat, 1.0, 56.0);
    let n = i32(floor(clampedIter));
    let sf = smoothstep(0.0, 1.0, fract(clampedIter));

    var hasBlend = false;
    var blendW = sf;
    var prevZy = z.y;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 57; i = i + 1) {
      if (i == n && sf < 1e-5) { break; }

      prevZy = z.y;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      z = -1.0 + 2.0 * fract(0.5 * z + vec3<f32>(hSh, 0.5, hSh));
      let maxFolded = max(abs(z.x), max(abs(z.y), abs(z.z)));
      let r2 = max(1e-30, dot(z, z));
      var k = safeScale / r2;
      z = z * k;
      if (hasTwist) {
        let ny = z.y * cT - z.z * sT;
        let nz = z.y * sT + z.z * cT;
        z.y = ny;
        z.z = nz;
      }
      if (k > 1e15) {
        k = k * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * k;
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      orbitTrap = min(orbitTrap, r2);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (canPeriod2 && i < n - 1 && maxFolded < 0.9995) {
        let maxInv = max(abs(z.x), max(abs(z.y), abs(z.z)));
        if (maxInv < 0.9995) {
          orbitTrap = min(orbitTrap, (safeScale * safeScale) / r2);
          break;
        }
      }
    }

    let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
    let dCurr = 0.25 * abs(z.y) / max(1e-30, scaleFactor) * currZoomScale;
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 1.5, 0.0, 1.0);
    if (hasBlend) {
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = 0.25 * abs(prevZy) / max(1e-30, prevScale) * prevZoomScale;
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 1.5, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianF32(point: vec3<f32>, scale: f32, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    var cT: f32 = 1.0;
    var sT: f32 = 0.0;
    if (abs(twist) > 1e-6) {
      cT = cos(twist);
      sT = sin(twist);
    }
    return getApollonianF32Ray(
      point,
      twist,
      cellShift,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      vec4<f32>(cT, sT, 0.5 + 0.5 * cellShift, max(0.05, abs(scale)))
    );
  }
`,
  df64KernelWgsl: `
  fn getApollonianDf64Ray(pt: df3, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, zoomScale: f32, preA: vec4<f32>, preB: vec4<f32>, g: u32) -> vec2<f32> {
    let hasTwist = abs(twist) > 1e-6;
    let hasShift = abs(cellShift) > 1e-6;
    let canPeriod2 = !hasTwist && !hasShift;
    let sTDf = vec2<f32>(preA.x, preA.y);
    let cTDf = vec2<f32>(preA.z, preA.w);
    let hSh = preB.x;
    let safeScale = preB.y;
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let clampedIter = clamp(iterFloat, 1.0, 64.0);
    let n = i32(floor(clampedIter));
    let sf = smoothstep(0.0, 1.0, fract(clampedIter));

    var hasBlend = false;
    var blendW = sf;
    var prevZy = vec2<f32>(z.hi.y, z.lo.y);
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 65; i = i + 1) {
      if (i == n && sf < 1e-5) { break; }

      prevZy = vec2<f32>(z.hi.y, z.lo.y);
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      let ux = dfFract(dfAddF32(vec2<f32>(z.hi.x, z.lo.x) * 0.5, hSh, g), g);
      let uy = dfFract(dfAddF32(vec2<f32>(z.hi.y, z.lo.y) * 0.5, 0.5, g), g);
      let uz = dfFract(dfAddF32(vec2<f32>(z.hi.z, z.lo.z) * 0.5, hSh, g), g);
      let fx = dfAddF32(ux * 2.0, -1.0, g);
      let fy = dfAddF32(uy * 2.0, -1.0, g);
      let fz = dfAddF32(uz * 2.0, -1.0, g);
      z = df3(vec3<f32>(fx.x, fy.x, fz.x), vec3<f32>(fx.y, fy.y, fz.y));
      let maxFolded = max(abs(z.hi.x), max(abs(z.hi.y), abs(z.hi.z)));

      let r2 = df3DotSelf(z, g);
      let safeR2 = select(r2, vec2<f32>(1e-30, 0.0), r2.x < 1e-30);
      let kDf = dfDiv(vec2<f32>(safeScale, 0.0), safeR2, g);
      z = df3MulDf(z, kDf, g);
      if (hasTwist) {
        let zy = vec2<f32>(z.hi.y, z.lo.y);
        let zz = vec2<f32>(z.hi.z, z.lo.z);
        let ny = dfSub(dfMul(zy, cTDf, g), dfMul(zz, sTDf, g), g);
        let nz = dfAdd(dfMul(zy, sTDf, g), dfMul(zz, cTDf, g), g);
        z.hi.y = ny.x;
        z.lo.y = ny.y;
        z.hi.z = nz.x;
        z.lo.z = nz.y;
      }

      var kVal = kDf.x + kDf.y;
      if (kVal > 1e15) {
        kVal = kVal * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * kVal;
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      orbitTrap = min(orbitTrap, r2.x);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (canPeriod2 && i < n - 1 && maxFolded < 0.9995) {
        let maxInv = max(abs(z.hi.x), max(abs(z.hi.y), abs(z.hi.z)));
        if (maxInv < 0.9995) {
          orbitTrap = min(orbitTrap, (safeScale * safeScale) / max(1e-30, r2.x));
          break;
        }
      }
    }

    let currZoomScale = select(exp2(log2Zoom - scaleLog2), zoomScale, scaleLog2 == 0.0);
    let dCurr = 0.25 * abs(z.hi.y + z.lo.y) / max(1e-30, scaleFactor) * currZoomScale;
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) * 1.5, 0.0, 1.0);
    if (hasBlend) {
      let prevZoomScale = select(exp2(log2Zoom - prevScaleLog2), zoomScale, prevScaleLog2 == 0.0);
      let dPrev = 0.25 * abs(prevZy.x + prevZy.y) / max(1e-30, prevScale) * prevZoomScale;
      let trapPrev = clamp(sqrt(max(0.0, prevTrap)) * 1.5, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianDf64(pt: df3, scale: f32, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    var scTilt = vec4<f32>(0.0, 0.0, 1.0, 0.0);
    if (abs(twist) > 1e-6) {
      scTilt = dfSinCos(vec2<f32>(twist, 0.0), g);
    }
    return getApollonianDf64Ray(
      pt,
      twist,
      cellShift,
      iterFloat,
      log2Zoom,
      exp2(log2Zoom),
      scTilt,
      vec4<f32>(dfBarrier(0.5 + 0.5 * cellShift, g), max(0.05, abs(scale)), 0.0, 0.0),
      g
    );
  }
`,
};
