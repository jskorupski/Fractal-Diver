/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * 72-bit Triple-Float (`tf`) WGSL primitives and modular range-reduced folding
 * for deep-zoom Menger Sponge rendering up to `10^13x`.
 */
export const WGSL_TF72_HELPERS = `
  // --- Triple-Float (72-bit) Helpers for Menger Sponge ---

  struct tf {
    x: f32,
    y: f32,
    z: f32,
  }

  fn tfAddF32(a: tf, b: f32, g: u32) -> tf {
    let s0 = dfTwoSum(a.x, b, g);
    let s1 = dfTwoSum(a.y, s0.y, g);
    let s2 = dfBarrier(a.z + s1.y, g);
    let r1 = dfTwoSum(s0.x, s1.x, g);
    let r2 = dfTwoSum(r1.y, s2, g);
    return tf(r1.x, r2.x, r2.y);
  }

  fn tfMulF32(a: tf, b: f32, g: u32) -> tf {
    let p0 = dfTwoProd(a.x, b, g);
    let p1 = dfTwoProd(a.y, b, g);
    let p2 = dfBarrier(a.z * b, g);
    let t0 = dfTwoSum(p0.y, p1.x, g);
    let t1 = dfBarrier(t0.y + dfBarrier(p1.y + p2, g), g);
    let r0 = dfTwoSum(p0.x, t0.x, g);
    let r1 = dfTwoSum(r0.y, t1, g);
    return tf(r0.x, r1.x, r1.y);
  }

  fn tfMengerFoldCoord(p: tf, s: tf, scale: f32, basePhase: f32, g: u32) -> f32 {
    let hx = p.x * 0.5;
    let hy = p.y * 0.5;
    let hz = p.z * 0.5;
    if (s.x < 4.0e6) {
      let p0 = dfTwoProd(hx, s.x, g);
      let f0 = dfBarrier(p0.x - trunc(p0.x), g);
      let s1 = dfTwoSum(basePhase, f0, g);
      let lo = dfBarrier(s1.y + dfBarrier(p0.y + hy * s.x + hx * s.y + hz * s.x, g), g);
      let uDf = dfQuickTwoSum(s1.x, lo, g);
      let fl = floor(uDf.x);
      let uRem = dfAddF32(uDf, -fl, g);
      var u = dfBarrier(uRem.x + uRem.y, g);
      u = u - floor(u);
      u = select(u, 0.0, u >= 1.0 || u < 0.0);
      return scale * abs(u * 2.0 - 1.0) - 1.0;
    }
    let p0 = dfTwoProd(hx, s.x, g);
    let p1 = dfTwoProd(hy, s.x, g);
    let p2 = dfTwoProd(hx, s.y, g);
    let p3 = dfTwoProd(hz, s.x, g);
    let p4 = dfTwoProd(hy, s.y, g);
    let p5 = dfTwoProd(hx, s.z, g);
    let f0x = dfBarrier(p0.x - trunc(p0.x), g);
    let f0y = dfBarrier(p0.y - trunc(p0.y), g);
    let f1x = dfBarrier(p1.x - trunc(p1.x), g);
    let f1y = dfBarrier(p1.y - trunc(p1.y), g);
    let f2x = dfBarrier(p2.x - trunc(p2.x), g);
    let f2y = dfBarrier(p2.y - trunc(p2.y), g);
    let f3x = dfBarrier(p3.x - trunc(p3.x), g);
    let f4x = dfBarrier(p4.x - trunc(p4.x), g);
    let f5x = dfBarrier(p5.x - trunc(p5.x), g);
    let tail = dfBarrier(dfBarrier(p3.y + p4.y + p5.y, g) + dfBarrier(hy * s.z + hz * s.y, g), g);
    let a01 = dfAdd(dfTwoSum(f0x, f1x, g), dfTwoSum(f2x, f3x, g), g);
    let a45 = dfAdd(dfTwoSum(f4x, f5x, g), dfTwoSum(basePhase, f0y, g), g);
    let aLo = dfTwoSum(dfBarrier(f1y + f2y, g), tail, g);
    let total = dfAdd(dfAdd(a01, a45, g), aLo, g);
    let fl = floor(total.x);
    let rem = dfAddF32(total, -fl, g);
    var u = dfBarrier(rem.x + rem.y, g);
    u = u - floor(u);
    u = select(u, 0.0, u >= 1.0 || u < 0.0);
    return scale * abs(u * 2.0 - 1.0) - 1.0;
  }
`;
