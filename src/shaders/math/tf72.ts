/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * 72-bit Triple-Float (`tf`) WGSL primitives and modular range-reduced folding
 * for deep-zoom Menger Sponge rendering up to `10^13x`.
 */
const WGSL_TF72_HEAD = `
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
`;

const WGSL_TF72_MUL_SPLIT = `
  fn tfMulF32(a: tf, b: f32, g: u32) -> tf {
    let bh = bitcast<f32>(bitcast<u32>(b) & 0xfffff000u);
    let bl = dfBarrier(b - bh, g);

    let p0x = dfBarrier(a.x * b, g);
    let ah0 = bitcast<f32>(bitcast<u32>(a.x) & 0xfffff000u);
    let al0 = dfBarrier(a.x - ah0, g);
    let e10 = dfBarrier(ah0 * bh - p0x, g);
    let e20 = dfBarrier(e10 + ah0 * bl, g);
    let e30 = dfBarrier(e20 + al0 * bh, g);
    let p0y = dfBarrier(e30 + al0 * bl, g);

    let p1x = dfBarrier(a.y * b, g);
    let ah1 = bitcast<f32>(bitcast<u32>(a.y) & 0xfffff000u);
    let al1 = dfBarrier(a.y - ah1, g);
    let e11 = dfBarrier(ah1 * bh - p1x, g);
    let e21 = dfBarrier(e11 + ah1 * bl, g);
    let e31 = dfBarrier(e21 + al1 * bh, g);
    let p1y = dfBarrier(e31 + al1 * bl, g);

    let p2 = dfBarrier(a.z * b, g);
    let t0 = dfTwoSum(p0y, p1x, g);
    let t1 = dfBarrier(t0.y + dfBarrier(p1y + p2, g), g);
    let r0 = dfTwoSum(p0x, t0.x, g);
    let r1 = dfTwoSum(r0.y, t1, g);
    return tf(r0.x, r1.x, r1.y);
  }
`;

const WGSL_TF72_MUL_FMA = `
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
`;

const WGSL_TF72_FOLD_SPLIT = `
  fn tfSplitScale(s: tf, g: u32) -> df3 {
    let shx = bitcast<f32>(bitcast<u32>(s.x) & 0xfffff000u);
    let shy = bitcast<f32>(bitcast<u32>(s.y) & 0xfffff000u);
    let shz = bitcast<f32>(bitcast<u32>(s.z) & 0xfffff000u);
    return df3(
      vec3<f32>(shx, shy, shz),
      vec3<f32>(dfBarrier(s.x - shx, g), dfBarrier(s.y - shy, g), dfBarrier(s.z - shz, g))
    );
  }

  fn dfTwoProdPreSplit(a: f32, b: f32, bh: f32, bl: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    let al = dfBarrier(a - ah, g);
    let e1 = dfBarrier(ah * bh - p, g);
    let e2 = dfBarrier(e1 + ah * bl, g);
    let e3 = dfBarrier(e2 + al * bh, g);
    return vec2<f32>(p, dfBarrier(e3 + al * bl, g));
  }

  fn tfMengerFoldCoordPre(p: tf, s: tf, sSp: df3, scale: f32, basePhase: f32, g: u32) -> f32 {
    let hx = p.x * 0.5;
    let hy = p.y * 0.5;
    let hz = p.z * 0.5;
    if (s.x < 4.0e6) {
      let p0 = dfTwoProdPreSplit(hx, s.x, sSp.hi.x, sSp.lo.x, g);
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
    let p0 = dfTwoProdPreSplit(hx, s.x, sSp.hi.x, sSp.lo.x, g);
    let p1 = dfTwoProdPreSplit(hy, s.x, sSp.hi.x, sSp.lo.x, g);
    let p2 = dfTwoProdPreSplit(hx, s.y, sSp.hi.y, sSp.lo.y, g);
    let p3 = dfTwoProdPreSplit(hz, s.x, sSp.hi.x, sSp.lo.x, g);
    let p4 = dfTwoProdPreSplit(hy, s.y, sSp.hi.y, sSp.lo.y, g);
    let p5 = dfTwoProdPreSplit(hx, s.z, sSp.hi.z, sSp.lo.z, g);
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

  fn tfMengerFoldCoord(p: tf, s: tf, scale: f32, basePhase: f32, g: u32) -> f32 {
    return tfMengerFoldCoordPre(p, s, tfSplitScale(s, g), scale, basePhase, g);
  }
`;

const WGSL_TF72_FOLD_FMA = `
  fn tfSplitScale(s: tf, g: u32) -> df3 {
    return df3(vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 0.0));
  }

  fn tfMengerFoldCoordPre(p: tf, s: tf, sSp: df3, scale: f32, basePhase: f32, g: u32) -> f32 {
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

  fn tfMengerFoldCoord(p: tf, s: tf, scale: f32, basePhase: f32, g: u32) -> f32 {
    return tfMengerFoldCoordPre(p, s, tfSplitScale(s, g), scale, basePhase, g);
  }
`;

/** Builds 72-bit `tf` helpers, hoisting the scalar `b` split in `SPLIT` mode. */
export function buildTf72Helpers(useFma: boolean): string {
  return (
    WGSL_TF72_HEAD +
    (useFma ? WGSL_TF72_MUL_FMA + WGSL_TF72_FOLD_FMA : WGSL_TF72_MUL_SPLIT + WGSL_TF72_FOLD_SPLIT)
  );
}

export const WGSL_TF72_HELPERS = buildTf72Helpers(false);
