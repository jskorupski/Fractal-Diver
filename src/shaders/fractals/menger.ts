/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { FRACTAL_DEF_BY_ID } from '../../fractals/catalog.ts';
import type { FractalShaderModule } from './types.ts';

const def = FRACTAL_DEF_BY_ID[1];

/**
 * Menger Sponge (`id = 1`) WGSL distance estimators (`f32` & 72-bit `tf`) and shader policy.
 */
export const MENGER_SHADER: FractalShaderModule = {
  id: def.id,
  slug: def.slug,
  def,
  usesTripleFloatOrigin: def.capabilities.usesTripleFloatOrigin,
  itersPerOctaveWgsl: `return 1.0 / max(0.5, log2(max(1.5, param1)));`,
  df64IterCapWgsl: `maxIterCap = mix(clamp(10.0 + uniformLog2Zoom * 0.65, 24.0, 36.0), 36.0, effectiveSettle);`,
  f32DispatchCallWgsl: `getMengerSpongeF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kCone)`,
  df64DispatchCallWgsl: `getMengerSpongeTf(originHi, originLo, originSub, deltaFrac, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeDf, zeroMask)`,
  f32KernelWgsl: `
  fn getMengerSpongeF32(point: vec3<f32>, scale: f32, carve: f32, phaseShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0));
    let z = point;
    let zoomScale = exp2(log2Zoom);
    var d = (max(abs(z.x), max(abs(z.y), abs(z.z))) - 1.0) * zoomScale;
    var s: f32 = 1.0;
    var orbitTrap: f32 = 1.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    for (var i: i32 = 0; i < 128; i = i + 1) {
      if (i > n || (i == n && sf < 1e-5)) { break; }
      if (s > 1e17) { break; }

      let a = safeScale * abs(fract((z * s + 1.0) * 0.5 + phaseShift) * 2.0 - 1.0) - 1.0;
      s = s * safeScale;

      let da = max(a.x, a.y);
      let db = max(a.y, a.z);
      let dc = max(a.z, a.x);
      let dFrac = effCarve - min(da, min(db, dc));
      let c = dFrac * (zoomScale / s);

      var coneFade = 1.0;
      var coneRatio = 0.0;
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 2) {
        coneRatio = exp2(min(20.0, log2(max(1e-30, s)) - log2Zoom + log2(coneWorld)));
        coneFade = 1.0 - smoothstep(0.5 * kCone, kCone, coneRatio);
      }
      let stepWeight = min(select(1.0, sf, i == n), coneFade);

      let nextD = max(d, c);
      if (nextD > d) {
        d = mix(d, nextD, stepWeight);
        let nextTrap = (f32(i) + (da + db + dc) * 0.1) / max(1.0, iterFloat);
        orbitTrap = mix(orbitTrap, nextTrap, stepWeight);
      }

      if (i == n || (coneWorld > 0.0 && kCone > 0.0 && i >= 2 && coneRatio >= kCone)) { break; }
    }
    return vec2<f32>(d, orbitTrap);
  }
`,
  df64KernelWgsl: `
  fn getMengerSpongeTf(
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    scale: f32,
    carve: f32,
    phaseShift: f32,
    iterFloat: f32,
    log2Zoom: f32,
    coneWorld: f32,
    kCone: f32,
    g: u32
  ) -> vec2<f32> {
    let zx = tfAddF32(tf(originHi.x, originLo.x, originSub.x), deltaFrac.x, g);
    let zy = tfAddF32(tf(originHi.y, originLo.y, originSub.y), deltaFrac.y, g);
    let zz = tfAddF32(tf(originHi.z, originLo.z, originSub.z), deltaFrac.z, g);

    let zoomScale = exp2(log2Zoom);
    let axBase = select(vec2<f32>(zx.x, zx.y), vec2<f32>(-zx.x, -zx.y), zx.x < 0.0 || (zx.x == 0.0 && zx.y < 0.0));
    let ayBase = select(vec2<f32>(zy.x, zy.y), vec2<f32>(-zy.x, -zy.y), zy.x < 0.0 || (zy.x == 0.0 && zy.y < 0.0));
    let azBase = select(vec2<f32>(zz.x, zz.y), vec2<f32>(-zz.x, -zz.y), zz.x < 0.0 || (zz.x == 0.0 && zz.y < 0.0));
    let bx = dfSubF32(axBase, 1.0, g);
    let by = dfSubF32(ayBase, 1.0, g);
    let bz = dfSubF32(azBase, 1.0, g);
    var d = max(bx.x + bx.y, max(by.x + by.y, bz.x + bz.y)) * zoomScale;

    var sTf = tf(1.0, 0.0, 0.0);
    var orbitTrap: f32 = 1.0;

    let safeScale = max(1.0, scale);
    let effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0));
    let basePhase = dfBarrier(0.5 + phaseShift, g);
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    for (var i: i32 = 0; i < 128; i = i + 1) {
      if (i > n || (i == n && sf < 1e-5)) { break; }
      if (sTf.x > 1e17) { break; }

      let fx = tfMengerFoldCoord(zx, sTf, safeScale, basePhase, g);
      let fy = tfMengerFoldCoord(zy, sTf, safeScale, basePhase, g);
      let fz = tfMengerFoldCoord(zz, sTf, safeScale, basePhase, g);
      sTf = tfMulF32(sTf, safeScale, g);

      let da = max(fx, fy);
      let db = max(fy, fz);
      let dc = max(fz, fx);
      let dFrac = effCarve - min(da, min(db, dc));
      let c = dFrac * (zoomScale / sTf.x);

      var coneFade = 1.0;
      var coneRatio = 0.0;
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 2) {
        coneRatio = exp2(min(20.0, log2(max(1e-30, sTf.x)) - log2Zoom + log2(coneWorld)));
        coneFade = 1.0 - smoothstep(0.5 * kCone, kCone, coneRatio);
      }
      let stepWeight = min(select(1.0, sf, i == n), coneFade);

      let nextD = max(d, c);
      if (nextD > d) {
        d = mix(d, nextD, stepWeight);
        let nextTrap = (f32(i) + (da + db + dc) * 0.1) / max(1.0, iterFloat);
        orbitTrap = mix(orbitTrap, nextTrap, stepWeight);
      }

      if (i == n || (coneWorld > 0.0 && kCone > 0.0 && i >= 2 && coneRatio >= kCone)) { break; }
    }
    return vec2<f32>(d, orbitTrap);
  }
`,
};
