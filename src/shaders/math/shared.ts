/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Core WGSL mathematical constants and fast-math XOR barriers shared across all fractals.
 */
export const WGSL_SHARED_BASE = `
  const POW2_NEG60: f32 = 8.673617379884035e-19;

  fn dfBarrier(x: f32, g: u32) -> f32 {
    return bitcast<f32>(bitcast<u32>(x) ^ g);
  }

  fn dfBarrier3(v: vec3<f32>, g: u32) -> vec3<f32> {
    return vec3<f32>(dfBarrier(v.x, g), dfBarrier(v.y, g), dfBarrier(v.z, g));
  }
`;

/**
 * Deduplicated Hubbard-Douady radial distance estimator used across both `f32` and `df64`
 * Mandelbulb (`0`) and Julia (`2`) kernels.
 */
export const WGSL_HUBBARD_DOUADY = `
  fn hubbardDouadyDistWithScale(
    radius: f32,
    rLo: f32,
    derivative: f32,
    derivLog2: f32,
    pLen: f32,
    log2Zoom: f32,
    zoomScale: f32,
    extFactor: f32,
    intFactor: f32,
    clampExtent: f32,
    boundRadius: f32,
    g: u32
  ) -> f32 {
    let safeR = select(radius, max(0.25, radius), radius < 1.0);
    let nearUnit = abs(radius - 1.0) < 0.25 && radius >= 0.25;
    let dx = dfBarrier(radius - 1.0, g) + rLo;
    let t = dx / (2.0 + dx);
    let t2 = t * t;
    let logNear = 2.0 * t * (1.0 + t2 * (0.33333334 + 0.2 * t2));
    let logR = select(log(safeR), logNear, nearUnit);
    let isInside = radius < 1.0 || (radius == 1.0 && rLo < 0.0);
    let factor = select(extFactor, intFactor, isInside);
    let scaleMult = select(exp2(log2Zoom - derivLog2), zoomScale, derivLog2 == 0.0);
    let rawDist = factor * safeR * logR / max(1e-30, derivative) * scaleMult;
    return select(
      max(-2.0 * zoomScale, min(rawDist, (pLen - boundRadius) * zoomScale)),
      clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale),
      pLen <= clampExtent
    );
  }

  fn hubbardDouadyDist(
    radius: f32,
    rLo: f32,
    derivative: f32,
    derivLog2: f32,
    pLen: f32,
    log2Zoom: f32,
    extFactor: f32,
    intFactor: f32,
    clampExtent: f32,
    boundRadius: f32,
    g: u32
  ) -> f32 {
    return hubbardDouadyDistWithScale(
      radius,
      rLo,
      derivative,
      derivLog2,
      pLen,
      log2Zoom,
      exp2(log2Zoom),
      extFactor,
      intFactor,
      clampExtent,
      boundRadius,
      g
    );
  }
`;

/**
 * Shared WGSL mathematical constants and deduplicated Hubbard-Douady radial distance
 * estimator used across both `f32` and `df64` Mandelbulb and Julia kernels.
 */
export const WGSL_SHARED_CONSTANTS = WGSL_SHARED_BASE + WGSL_HUBBARD_DOUADY;
