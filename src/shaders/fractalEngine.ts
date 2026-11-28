/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { wgslFn } from 'three/tsl';
import { assembleDf64Shader, assembleDualShader, assembleF32Shader } from './assemble.ts';

/**
 * Core WebGPU Shading Language (WGSL) raymarching engine compiled via Three.js TSL.
 * Thin `wgslFn` wrapper around modular pure-TS WGSL assembly in `src/shaders/assemble.ts`.
 */
export const renderFractal = /*#__PURE__*/ (() => wgslFn(assembleDualShader()))();

/**
 * Slim pure-f32 variant of `renderFractal` with identical 28-parameter signature and zero
 * `df64`/`72-bit tf` register pressure for `precisionMode == 0` and `forceInteractiveF32`.
 */
export const renderFractalF32 = /*#__PURE__*/ wgslFn(assembleF32Shader());

/**
 * Slim pure-df64/tf variant of `renderFractal` with identical 28-parameter signature and zero
 * dead `f32` kernels for deep-zoom `precisionMode == 1` (portable bitwise-split `dfTwoProd`/`dfTwoSqr`).
 */
export const renderFractalDf64 = /*#__PURE__*/ wgslFn(assembleDf64Shader(false));

let cachedRenderFractalDf64Fma: typeof renderFractalDf64 | undefined;

/**
 * Returns the deep-zoom `df64`/`72-bit tf` shader node: lazily builds and caches the
 * hardware-`fma` 2-op `dfTwoProd`/`dfTwoSqr` variant once `probeHardwareFma` verifies
 * single-rounded IEEE-754 `fma` on the active GPU, or returns the portable bitwise-split
 * `renderFractalDf64` fallback otherwise.
 */
export function getRenderFractalDf64(useFma: boolean): typeof renderFractalDf64 {
  if (!useFma) return renderFractalDf64;
  if (!cachedRenderFractalDf64Fma) {
    cachedRenderFractalDf64Fma = wgslFn(
      assembleDf64Shader(true),
    ) as unknown as typeof renderFractalDf64;
  }
  return cachedRenderFractalDf64Fma;
}
