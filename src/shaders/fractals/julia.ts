/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[2];

/**
 * 3D Quaternion Julia Set (`id = 2`) WGSL distance estimators (`f32` & `df64`) and shader policy.
 */
export const JULIA_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  itersPerOctaveWgsl: `return 10.0;`,
  df64IterCapWgsl: `maxIterCap = mix(clamp(192.0 + uniformLog2Zoom * 10.0, 280.0, 560.0), 560.0, effectiveSettle);`,
  minLipWgsl: `0.38`,
  f32DispatchCallWgsl: `getJuliaF32(pt, vec3<f32>(params.z, params.w, params.y), iterFloat, log2Zoom, coneWorld, kEscape)`,
  df64DispatchCallWgsl: `getJuliaDf64(ptDf, vec3<f32>(params.z, params.w, params.y), iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroMask)`,
  f32KernelWgsl: `
  fn getJuliaF32(point: vec3<f32>, constant: vec3<f32>, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32) -> vec2<f32> {
    var z = point;
    var zx2 = z.x * z.x;
    var zy2 = z.y * z.y;
    var zz2 = z.z * z.z;
    var r2 = zx2 + zy2 + zz2;
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var orbitTrap = r2;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(point);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 392; i = i + 1) {
      if (r2 > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2 > 4.0) {
        let log2DerivWorld = log2(max(1e-30, derivative)) + derivLog2 - log2Zoom;
        if (log2DerivWorld + log2(coneWorld) > log2(max(1e-6, kEscape))) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = hubbardDouadyDist(sqrt(r2), 0.0, derivative, derivLog2, pLen, log2Zoom, 0.5, 0.2, 2.0, 1.8, 0u);
        trapPrev = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * sqrt(r2) * derivative);
      let twoZx = 2.0 * z.x;
      z = vec3<f32>(
        zx2 - zy2 - zz2,
        twoZx * z.y,
        twoZx * z.z
      ) + constant;

      zx2 = z.x * z.x;
      zy2 = z.y * z.y;
      zz2 = z.z * z.z;
      r2 = zx2 + zy2 + zz2;
      orbitTrap = min(orbitTrap, r2);
      if (i == n) { break; }
    }

    let dCurr = hubbardDouadyDist(sqrt(r2), 0.0, derivative, derivLog2, pLen, log2Zoom, 0.5, 0.2, 2.0, 1.8, 0u);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
  df64KernelWgsl: `
  fn getJuliaDf64(pt: df3, constant: vec3<f32>, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: u32) -> vec2<f32> {
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    var zx2 = dfSqr(zx, g);
    var zy2 = dfSqr(zy, g);
    var zz2 = dfSqr(zz, g);
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var r2Approx = max(0.0, (zx2.x + zy2.x) + zz2.x);
    var orbitTrap: f32 = r2Approx;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(pt.hi);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 568; i = i + 1) {
      if (r2Approx > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2Approx > 4.0) {
        let log2DerivWorld = log2(max(1e-30, derivative)) + derivLog2 - log2Zoom;
        if (log2DerivWorld + log2(coneWorld) > log2(max(1e-6, kEscape))) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        let prevRDf = dfSqrt(dfAdd(dfAdd(zx2, zy2, g), zz2, g), g);
        dPrev = hubbardDouadyDist(prevRDf.x, prevRDf.y, derivative, derivLog2, pLen, log2Zoom, 0.5, 0.2, 2.0, 1.8, g);
        trapPrev = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * sqrt(r2Approx) * derivative);
      let nx = dfAddF32(dfSub(dfSub(zx2, zy2, g), zz2, g), constant.x, g);
      let ny = dfAddF32(dfMul(zx, zy, g) * 2.0, constant.y, g);
      let nz = dfAddF32(dfMul(zx, zz, g) * 2.0, constant.z, g);
      zx = nx;
      zy = ny;
      zz = nz;
      zx2 = dfSqr(zx, g);
      zy2 = dfSqr(zy, g);
      zz2 = dfSqr(zz, g);

      r2Approx = max(0.0, (zx2.x + zy2.x) + zz2.x);
      orbitTrap = min(orbitTrap, r2Approx);
      if (i == n) { break; }
    }

    let rDf = dfSqrt(dfAdd(dfAdd(zx2, zy2, g), zz2, g), g);
    let dCurr = hubbardDouadyDist(rDf.x, rDf.y, derivative, derivLog2, pLen, log2Zoom, 0.5, 0.2, 2.0, 1.8, g);
    let trapCurr = clamp(sqrt(max(0.0, orbitTrap)) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`,
};
