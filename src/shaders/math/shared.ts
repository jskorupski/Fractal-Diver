/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Shared WGSL mathematical constants and deduplicated Hubbard-Douady radial distance
 * estimator used across both `f32` and `df64` Mandelbulb and Julia kernels.
 */
export const WGSL_SHARED_CONSTANTS = `
  const POW2_NEG60: f32 = 8.673617379884035e-19;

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
    boundRadius: f32
  ) -> f32 {
    let safeR = select(radius, max(0.25, radius), radius < 1.0);
    let nearUnit = abs(radius - 1.0) < 1e-4 && radius >= 0.25;
    let dx = (radius - 1.0) + rLo;
    let logR = select(log(safeR), dx - 0.5 * dx * dx, nearUnit);
    let isInside = radius < 1.0 || (radius == 1.0 && rLo < 0.0);
    let factor = select(extFactor, intFactor, isInside);
    let rawDist = factor * safeR * logR / max(1e-30, derivative) * exp2(log2Zoom - derivLog2);
    let zoomScale = exp2(log2Zoom);
    return select(
      max(-2.0 * zoomScale, min(rawDist, (pLen - boundRadius) * zoomScale)),
      clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale),
      pLen <= clampExtent
    );
  }
`;
