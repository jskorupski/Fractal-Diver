/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Fast single-precision (`f32`) WGSL math helpers for Regime 0 camera-relative kernels.
 */
export const WGSL_F32_MATH = `
  // --- Regime 0: Fast f32 Camera-Relative Helpers ---

  fn f32ComplexPowInt(cr: f32, ci: f32, expInt: i32) -> vec2<f32> {
    if (expInt == 8) {
      let r1 = cr * cr - ci * ci;
      let i1 = 2.0 * cr * ci;
      let r2 = r1 * r1 - i1 * i1;
      let i2 = 2.0 * r1 * i1;
      return vec2<f32>(r2 * r2 - i2 * i2, 2.0 * r2 * i2);
    }
    var resR: f32 = 1.0;
    var resI: f32 = 0.0;
    var baseR = cr;
    var baseI = ci;
    var e: u32 = u32(max(0, expInt));
    for (var bit: u32 = 0u; bit < 6u; bit = bit + 1u) {
      if (e == 0u) { break; }
      if ((e & 1u) != 0u) {
        let nr = resR * baseR - resI * baseI;
        let ni = resR * baseI + resI * baseR;
        resR = nr;
        resI = ni;
      }
      e = e >> 1u;
      if (e != 0u) {
        let br = baseR * baseR - baseI * baseI;
        let bi = 2.0 * baseR * baseI;
        baseR = br;
        baseI = bi;
      }
    }
    return vec2<f32>(resR, resI);
  }
`;
