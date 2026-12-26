/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { FractalShaderModule } from '../fractals/types.ts';

/**
 * Double-float (`df64`) WGSL types, fast-math barrier primitives, selectable
 * bitwise-split (`SPLIT`) vs single-rounded hardware `FMA` product kernels,
 * vector-3 `df3` arithmetic, and high-precision transcendentals.
 */
export const WGSL_DF64_TYPES_HEAD = `
  struct df3 {
    hi: vec3<f32>,
    lo: vec3<f32>,
  }

  const PI_2_HI: f32 = 1.5707963705062866;
  const PI_2_LO: f32 = -4.371138828673793e-8;
  const PI_4_HI: f32 = 0.7853981852531433;
  const PI_4_LO: f32 = -2.1855694143368964e-8;
  const INV_SQRT2_HI: f32 = 0.7071067690849304;
  const INV_SQRT2_LO: f32 = 1.2101617485882343e-8;
  const LN2_HI: f32 = 0.6931471824645996;
  const LN2_LO: f32 = -1.9046542121259336e-9;

  // --- Fast-Math Barriered Double-Float (df64) Primitives ---
  // g = bitcast<u32>(abs(uniformZeroGuard)) is hoisted once per evaluation so dfBarrier
  // (in WGSL_SHARED_CONSTANTS) compiles to a single integer XOR that blocks -ffast-math folding.

  fn dfQuickTwoSum(a: f32, b: f32, g: u32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    return vec2<f32>(s, dfBarrier(b - v, g));
  }

  fn dfTwoSum(a: f32, b: f32, g: u32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    let sv = dfBarrier(s - v, g);
    let e1 = dfBarrier(a - sv, g);
    let e2 = dfBarrier(b - v, g);
    return vec2<f32>(s, dfBarrier(e1 + e2, g));
  }
`;

// Lean 4/3-barrier bitwise-split dfTwoProd/dfTwoSqr (default safe path for all GPUs,
// including mobile Vulkan drivers where WGSL fma() double-rounds). Each 12x12-bit partial
// product is exact in IEEE-754 f32, allowing the GPU compiler to fuse into mad.f32.
export const WGSL_DF64_TWO_PROD_SPLIT = `
  fn dfTwoProd(a: f32, b: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    let al = dfBarrier(a - ah, g);
    let bh = bitcast<f32>(bitcast<u32>(b) & 0xfffff000u);
    let bl = dfBarrier(b - bh, g);
    let e1 = dfBarrier(ah * bh - p, g);
    let e2 = dfBarrier(e1 + ah * bl, g);
    let e3 = dfBarrier(e2 + al * bh, g);
    return vec2<f32>(p, dfBarrier(e3 + al * bl, g));
  }

  fn dfTwoSqr(a: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * a, g);
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    let al = dfBarrier(a - ah, g);
    let e1 = dfBarrier(ah * ah - p, g);
    let e2 = dfBarrier(e1 + (2.0 * ah) * al, g);
    return vec2<f32>(p, dfBarrier(e2 + al * al, g));
  }

  fn dfSplitScalar(a: f32, g: u32) -> vec2<f32> {
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    return vec2<f32>(ah, dfBarrier(a - ah, g));
  }

  fn dfMulPreSplit(a: vec2<f32>, ah: f32, al: f32, b: vec2<f32>, g: u32) -> vec2<f32> {
    let p = dfBarrier(a.x * b.x, g);
    let bh = bitcast<f32>(bitcast<u32>(b.x) & 0xfffff000u);
    let bl = dfBarrier(b.x - bh, g);
    let e1 = dfBarrier(ah * bh - p, g);
    let e2 = dfBarrier(e1 + ah * bl, g);
    let e3 = dfBarrier(e2 + al * bh, g);
    let plo = dfBarrier(e3 + al * bl, g);
    return dfQuickTwoSum(p, dfBarrier(plo + (a.x * b.y + a.y * b.x), g), g);
  }

  fn dfSqrPreSplit(a: vec2<f32>, ah: f32, al: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a.x * a.x, g);
    let e1 = dfBarrier(ah * ah - p, g);
    let e2 = dfBarrier(e1 + (2.0 * ah) * al, g);
    let plo = dfBarrier(e2 + al * al, g);
    return dfQuickTwoSum(p, dfBarrier(plo + (2.0 * a.x) * a.y, g), g);
  }

  fn df3MulF32(a: df3, b: f32, g: u32) -> df3 {
    let p = dfBarrier3(a.hi * b, g);
    let ah = vec3<f32>(
      bitcast<f32>(bitcast<u32>(a.hi.x) & 0xfffff000u),
      bitcast<f32>(bitcast<u32>(a.hi.y) & 0xfffff000u),
      bitcast<f32>(bitcast<u32>(a.hi.z) & 0xfffff000u)
    );
    let al = dfBarrier3(a.hi - ah, g);
    let bh = bitcast<f32>(bitcast<u32>(b) & 0xfffff000u);
    let bl = dfBarrier(b - bh, g);
    let e1 = dfBarrier3(ah * bh - p, g);
    let e2 = dfBarrier3(e1 + ah * bl, g);
    let e3 = dfBarrier3(e2 + al * bh, g);
    let plo = dfBarrier3(e3 + al * bl, g);
    return dfQuickTwoSum3(p, dfBarrier3(plo + a.lo * b, g), g);
  }

  fn df3MulDf(a: df3, b: vec2<f32>, g: u32) -> df3 {
    let p = dfBarrier3(a.hi * b.x, g);
    let ah = vec3<f32>(
      bitcast<f32>(bitcast<u32>(a.hi.x) & 0xfffff000u),
      bitcast<f32>(bitcast<u32>(a.hi.y) & 0xfffff000u),
      bitcast<f32>(bitcast<u32>(a.hi.z) & 0xfffff000u)
    );
    let al = dfBarrier3(a.hi - ah, g);
    let bh = bitcast<f32>(bitcast<u32>(b.x) & 0xfffff000u);
    let bl = dfBarrier(b.x - bh, g);
    let e1 = dfBarrier3(ah * bh - p, g);
    let e2 = dfBarrier3(e1 + ah * bl, g);
    let e3 = dfBarrier3(e2 + al * bh, g);
    let plo = dfBarrier3(e3 + al * bl, g);
    return dfQuickTwoSum3(p, dfBarrier3(plo + (a.hi * b.y + a.lo * b.x), g), g);
  }
`;

// Hardware single-rounded FMA fast path, enabled lazily via getRenderFractalDf64(true)
// only after probeHardwareFmaKernel(device) verifies exact p + r == a * b on the active GPU.
export const WGSL_DF64_TWO_PROD_FMA = `
  fn dfTwoProd(a: f32, b: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    return vec2<f32>(p, dfBarrier(fma(a, b, -p), g));
  }

  fn dfTwoSqr(a: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * a, g);
    return vec2<f32>(p, dfBarrier(fma(a, a, -p), g));
  }

  fn dfSplitScalar(a: f32, g: u32) -> vec2<f32> {
    return vec2<f32>(0.0, 0.0);
  }

  fn dfMulPreSplit(a: vec2<f32>, ah: f32, al: f32, b: vec2<f32>, g: u32) -> vec2<f32> {
    return dfMul(a, b, g);
  }

  fn dfSqrPreSplit(a: vec2<f32>, ah: f32, al: f32, g: u32) -> vec2<f32> {
    return dfSqr(a, g);
  }

  fn df3MulF32(a: df3, b: f32, g: u32) -> df3 {
    let p = dfBarrier3(a.hi * b, g);
    let plo = dfBarrier3(fma(a.hi, vec3<f32>(b), -p), g);
    return dfQuickTwoSum3(p, dfBarrier3(plo + a.lo * b, g), g);
  }

  fn df3MulDf(a: df3, b: vec2<f32>, g: u32) -> df3 {
    let p = dfBarrier3(a.hi * b.x, g);
    let plo = dfBarrier3(fma(a.hi, vec3<f32>(b.x), -p), g);
    return dfQuickTwoSum3(p, dfBarrier3(plo + (a.hi * b.y + a.lo * b.x), g), g);
  }
`;

export const WGSL_DF64_TYPES_TAIL = `
  // Hida/Li/Bailey (QD) sloppyAdd: 1x dfTwoSum + 1x dfQuickTwoSum (7 barriers vs 16).
  fn dfAdd(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b.x, g);
    return dfQuickTwoSum(s.x, dfBarrier(s.y + (a.y + b.y), g), g);
  }

  fn dfAddF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b, g);
    return dfQuickTwoSum(s.x, dfBarrier(s.y + a.y, g), g);
  }

  fn dfSub(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    return dfAdd(a, -b, g);
  }

  fn dfSubF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    return dfAddF32(a, -b, g);
  }

  fn dfMul(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b.x, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + (a.x * b.y + a.y * b.x), g), g);
  }

  fn dfMulF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + a.y * b, g), g);
  }

  fn dfSqr(a: vec2<f32>, g: u32) -> vec2<f32> {
    let p = dfTwoSqr(a.x, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + (2.0 * a.x) * a.y, g), g);
  }

  fn dfDiv(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    if (abs(b.x) < 1e-37) { return vec2<f32>(0.0, 0.0); }
    let invB = 1.0 / b.x;
    let q1 = dfBarrier(a.x * invB, g);
    let r = dfSub(a, dfMulF32(b, q1, g), g);
    return dfQuickTwoSum(q1, dfBarrier((r.x + r.y) * invB, g), g);
  }

  fn dfSqrt(a: vec2<f32>, g: u32) -> vec2<f32> {
    if (a.x <= 0.0) { return vec2<f32>(0.0, 0.0); }
    let x = dfBarrier(sqrt(a.x), g);
    let x2 = dfTwoSqr(x, g);
    let diff = dfSub(a, x2, g);
    let dx = dfBarrier((diff.x + diff.y) / (2.0 * x), g);
    return dfQuickTwoSum(x, dx, g);
  }

  fn dfInvSqrt(a: vec2<f32>, g: u32) -> vec2<f32> {
    if (a.x < 1e-36) { return vec2<f32>(0.0, 0.0); }
    let y = dfBarrier(inverseSqrt(a.x), g);
    let ay2 = dfMul(a, dfTwoSqr(y, g), g);
    let diff = dfAddF32(-ay2, 1.0, g);
    return dfQuickTwoSum(y, dfBarrier((diff.x + diff.y) * (0.5 * y), g), g);
  }

  fn dfFract(t: vec2<f32>, g: u32) -> vec2<f32> {
    let fh = dfBarrier(t.x - trunc(t.x), g);
    let fy = dfBarrier(t.y - trunc(t.y), g);
    var r = dfTwoSum(fh, fy, g);
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    if (r.x < 0.0 || (r.x == 0.0 && r.y < 0.0)) { r = dfAddF32(r, 1.0, g); }
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    return r;
  }

  fn dfTwoSum3(a: vec3<f32>, b: vec3<f32>, g: u32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    let sv = dfBarrier3(s - v, g);
    let e1 = dfBarrier3(a - sv, g);
    let e2 = dfBarrier3(b - v, g);
    return df3(s, dfBarrier3(e1 + e2, g));
  }

  fn dfQuickTwoSum3(a: vec3<f32>, b: vec3<f32>, g: u32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    return df3(s, dfBarrier3(b - v, g));
  }

  fn df3Add(a: df3, b: df3, g: u32) -> df3 {
    let s = dfTwoSum3(a.hi, b.hi, g);
    return dfQuickTwoSum3(s.hi, dfBarrier3(s.lo + (a.lo + b.lo), g), g);
  }

  fn df3DotSelf(a: df3, g: u32) -> vec2<f32> {
    let xx = dfSqr(vec2<f32>(a.hi.x, a.lo.x), g);
    let yy = dfSqr(vec2<f32>(a.hi.y, a.lo.y), g);
    let zz = dfSqr(vec2<f32>(a.hi.z, a.lo.z), g);
    return dfAdd(dfAdd(xx, yy, g), zz, g);
  }

  fn df3Length(a: df3, g: u32) -> vec2<f32> {
    return dfSqrt(df3DotSelf(a, g), g);
  }
`;

export const WGSL_DF64_MAKE_POINT = `
  fn makePointDf(originHi: vec3<f32>, originLo: vec3<f32>, originSub: vec3<f32>, deltaFrac: vec3<f32>, g: u32) -> df3 {
    let subDelta = dfTwoSum3(originSub, deltaFrac, g);
    let loPart = df3Add(df3(originLo, vec3<f32>(0.0, 0.0, 0.0)), subDelta, g);
    return df3Add(df3(originHi, vec3<f32>(0.0, 0.0, 0.0)), loPart, g);
  }
`;

export const WGSL_DF64_COMPLEX_POW = `
  // --- Double-Float Transcendentals & Complex Power ---

  fn dfComplexPowInt(cr: vec2<f32>, ci: vec2<f32>, expInt: i32, g: u32) -> vec4<f32> {
    if (expInt == 8) {
      let r1 = dfSub(dfSqr(cr, g), dfSqr(ci, g), g);
      let i1 = dfMul(cr, ci, g) * 2.0;
      let r2 = dfSub(dfSqr(r1, g), dfSqr(i1, g), g);
      let i2 = dfMul(r1, i1, g) * 2.0;
      let r3 = dfSub(dfSqr(r2, g), dfSqr(i2, g), g);
      let i3 = dfMul(r2, i2, g) * 2.0;
      return vec4<f32>(r3.x, r3.y, i3.x, i3.y);
    }
    var resR = vec2<f32>(1.0, 0.0);
    var resI = vec2<f32>(0.0, 0.0);
    var baseR = cr;
    var baseI = ci;
    var e = expInt;
    for (var bit: i32 = 0; bit < 6; bit = bit + 1) {
      if (e <= 0) { break; }
      if ((e % 2) != 0) {
        let nr = dfSub(dfMul(resR, baseR, g), dfMul(resI, baseI, g), g);
        let ni = dfAdd(dfMul(resR, baseI, g), dfMul(resI, baseR, g), g);
        resR = nr;
        resI = ni;
      }
      e = i32(e / 2);
      if (e > 0) {
        let br = dfSub(dfSqr(baseR, g), dfSqr(baseI, g), g);
        let bi = dfMul(baseR, baseI, g) * 2.0;
        baseR = br;
        baseI = bi;
      }
    }
    return vec4<f32>(resR.x, resR.y, resI.x, resI.y);
  }
`;

export const WGSL_DF64_SINCOS = `
  fn dfSinCos(x: vec2<f32>, g: u32) -> vec4<f32> {
    let k = round(x.x / PI_4_HI);
    let q = ((i32(k) % 8) + 8) % 8;
    let r = dfSub(x, dfMulF32(vec2<f32>(PI_4_HI, PI_4_LO), k, g), g);
    let r2 = dfSqr(r, g);

    var sPoly = vec2<f32>(0.0000027557318844628753 - 2.5052107943679403e-8 * r2.x, 3.793571224297229e-14);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(-0.00019841270113829523, 2.725596874933456e-12), g);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(0.008333333767950535, -4.34617203337595e-10), g);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(-0.1666666716337204, 4.967053879312289e-9), g);
    let sinR = dfAdd(r, dfMul(dfMul(r, r2, g), sPoly, g), g);

    var cPoly = vec2<f32>(0.000024801587642286904 - 2.755731998149713e-7 * r2.x, -3.40699609366682e-13);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(-0.0013888889225199819, 3.3631094437103215e-11), g);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(0.0416666679084301, -1.2417634698280722e-9), g);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(-0.5, 0.0), g);
    let cosR = dfAddF32(dfMul(r2, cPoly, g), 1.0, g);

    if (q == 0) {
      return vec4<f32>(sinR.x, sinR.y, cosR.x, cosR.y);
    } else if (q == 2) {
      return vec4<f32>(cosR.x, cosR.y, -sinR.x, -sinR.y);
    } else if (q == 4) {
      return vec4<f32>(-sinR.x, -sinR.y, -cosR.x, -cosR.y);
    } else if (q == 6) {
      return vec4<f32>(-cosR.x, -cosR.y, sinR.x, sinR.y);
    }
    let invSqrt2 = vec2<f32>(INV_SQRT2_HI, INV_SQRT2_LO);
    let sumSC = dfMul(dfAdd(cosR, sinR, g), invSqrt2, g);
    let diffSC = dfMul(dfSub(cosR, sinR, g), invSqrt2, g);
    if (q == 1) {
      return vec4<f32>(sumSC.x, sumSC.y, diffSC.x, diffSC.y);
    } else if (q == 3) {
      return vec4<f32>(diffSC.x, diffSC.y, -sumSC.x, -sumSC.y);
    } else if (q == 5) {
      return vec4<f32>(-sumSC.x, -sumSC.y, -diffSC.x, -diffSC.y);
    }
    return vec4<f32>(-diffSC.x, -diffSC.y, sumSC.x, sumSC.y);
  }
`;

export const WGSL_DF64_POLAR_TRANSCENDENTALS = `
  fn dfAtan2(y: vec2<f32>, x: vec2<f32>, g: u32) -> vec2<f32> {
    if (abs(x.x) + abs(y.x) < 1e-18) { return vec2<f32>(0.0, 0.0); }
    let invM = 1.0 / max(abs(x.x), abs(y.x));
    let xs = dfMulF32(x, invM, g);
    let ys = dfMulF32(y, invM, g);
    let a = dfBarrier(atan2(ys.x, xs.x), g);
    let sc = dfSinCos(vec2<f32>(a, 0.0), g);
    let s = vec2<f32>(sc.x, sc.y);
    let c = vec2<f32>(sc.z, sc.w);
    let num = dfSub(dfMul(ys, c, g), dfMul(xs, s, g), g);
    let den = dfAdd(dfMul(xs, c, g), dfMul(ys, s, g), g);
    let q = dfDiv(num, den, g);
    let q2 = dfBarrier(q.x * q.x, g);
    let qCorr = dfAddF32(q, -(q2 * q.x) * 0.33333334, g);
    return dfAddF32(qCorr, a, g);
  }

  fn dfExp(x: vec2<f32>, g: u32) -> vec2<f32> {
    if (x.x < -100.0) { return vec2<f32>(0.0, 0.0); }
    if (x.x > 88.0) { return vec2<f32>(3.4e38, 0.0); }
    let k = round(x.x / LN2_HI);
    let r = dfSub(x, dfMulF32(vec2<f32>(LN2_HI, LN2_LO), k, g), g);
    let tail = ((2.5052107943679403e-8 * r.x + 2.755731998149713e-7) * r.x + 0.0000027557318844628753) * r.x + 0.000024801587642286904;
    var poly = vec2<f32>(tail, -3.40699609366682e-13);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.00019841270113829523, -2.725596874933456e-12), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.0013888889225199819, -3.3631094437103215e-11), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.008333333767950535, -4.34617203337595e-10), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.0416666679084301, -1.2417634698280722e-9), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.1666666716337204, -4.967053879312289e-9), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.5, 0.0), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(1.0, 0.0), g);
    let expR = dfAddF32(dfMul(poly, r, g), 1.0, g);
    let ki = i32(k);
    let k1 = i32(ki / 2);
    let k2 = ki - k1;
    let s1 = bitcast<f32>(u32(k1 + 127) << 23u);
    let s2 = bitcast<f32>(u32(k2 + 127) << 23u);
    return vec2<f32>(dfBarrier(dfBarrier(expR.x * s1, g) * s2, g), dfBarrier(dfBarrier(expR.y * s1, g) * s2, g));
  }

  fn dfLog(x: vec2<f32>, g: u32) -> vec2<f32> {
    if (x.x < 1.1754944e-38) { return vec2<f32>(-100.0, 0.0); }
    var ef = floor(log2(x.x));
    let ei = i32(ef);
    let eHalf = i32(ei / 2);
    let s1 = bitcast<f32>(u32(127 - eHalf) << 23u);
    let s2 = bitcast<f32>(u32(127 - (ei - eHalf)) << 23u);
    var m = vec2<f32>(dfBarrier(dfBarrier(x.x * s1, g) * s2, g), dfBarrier(dfBarrier(x.y * s1, g) * s2, g));
    if (m.x >= 2.0) {
      m = m * 0.5;
      ef = ef + 1.0;
    } else if (m.x < 1.0) {
      m = m * 2.0;
      ef = ef - 1.0;
    }
    let a = dfBarrier(log(m.x), g);
    let ea = dfExp(vec2<f32>(a, 0.0), g);
    let u = dfDiv(dfSub(m, ea, g), dfAdd(m, ea, g), g);
    let u2 = dfBarrier(u.x * u.x, g);
    let lnCorr = dfMulF32(dfAddF32(u, (u2 * u.x) * 0.33333334, g), 2.0, g);
    let lnM = dfAddF32(lnCorr, a, g);
    return dfAdd(lnM, dfMulF32(vec2<f32>(LN2_HI, LN2_LO), ef, g), g);
  }
`;

export const WGSL_DF64_TRANSCENDENTALS =
  WGSL_DF64_COMPLEX_POW + WGSL_DF64_SINCOS + WGSL_DF64_POLAR_TRANSCENDENTALS;

/**
 * Builds the WGSL `df64` helper library for either lean `SPLIT` or hardware `FMA`,
 * optionally pruning dead transcendentals (`dfSinCos`, `dfAtan2`/`dfExp`/`dfLog`,
 * `dfComplexPowInt`) and `makePointDf` when assembling a single-fractal shader.
 */
export function buildDf64Helpers(useFma: boolean, modules?: readonly FractalShaderModule[]): string {
  const needsMandelbulb = !modules || modules.some((m) => m.id === 0);
  const needsSinCos = !modules || modules.some((m) => m.id === 0 || m.id === 3 || m.id === 5);
  const needsMakePoint = !modules || modules.some((m) => !m.usesTripleFloatOrigin);
  return (
    WGSL_DF64_TYPES_HEAD +
    WGSL_DF64_TYPES_TAIL +
    (needsMakePoint ? WGSL_DF64_MAKE_POINT : ``) +
    (useFma ? WGSL_DF64_TWO_PROD_FMA : WGSL_DF64_TWO_PROD_SPLIT) +
    (needsMandelbulb ? WGSL_DF64_COMPLEX_POW : ``) +
    (needsSinCos ? WGSL_DF64_SINCOS : ``) +
    (needsMandelbulb ? WGSL_DF64_POLAR_TRANSCENDENTALS : ``)
  );
}
