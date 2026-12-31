/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { wgslFn } from 'three/tsl';
import { assembleDf64Shader, assembleDualShader, assembleF32Shader } from './assemble.ts';
import { FRACTAL_SHADER_MODULES } from './fractals/index.ts';

/**
 * Core WebGPU Shading Language (WGSL) raymarching engine compiled via Three.js TSL.
 * Thin `wgslFn` wrapper around modular pure-TS WGSL assembly in `src/shaders/assemble.ts`.
 */
export const renderFractal = /*#__PURE__*/ (() => wgslFn(assembleDualShader()))();

/**
 * Slim pure-f32 variant of `renderFractal` with identical 35-parameter signature and zero
 * `df64`/`72-bit tf` register pressure for `precisionMode == 0` and `forceInteractiveF32`.
 */
export const renderFractalF32 = /*#__PURE__*/ (() => wgslFn(assembleF32Shader()))();

/**
 * Slim pure-df64/tf variant of `renderFractal` with identical 35-parameter signature and zero
 * dead `f32` kernels for deep-zoom `precisionMode == 1` (portable bitwise-split `dfTwoProd`/`dfTwoSqr`).
 */
export const renderFractalDf64 = /*#__PURE__*/ (() => wgslFn(assembleDf64Shader(false)))();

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

const specializedF32Cache = new Map<number, typeof renderFractalF32>();
const specializedDf64Cache = new Map<number, typeof renderFractalDf64>();
const specializedDf64FmaCache = new Map<number, typeof renderFractalDf64>();

function normalizeFractalId(fractalType: number): number {
  const id = Math.floor(fractalType);
  return FRACTAL_SHADER_MODULES.some((m) => m.id === id) ? id : FRACTAL_SHADER_MODULES[0].id;
}

/**
 * Lazily compiles and caches a fractal-specialized pure-`f32` WGSL `wgslFn` node
 * (zero dead kernels from the other 5 fractals → minimal GPU register pressure).
 */
export function getRenderFractalF32ForType(fractalType: number): typeof renderFractalF32 {
  const id = normalizeFractalId(fractalType);
  let node = specializedF32Cache.get(id);
  if (!node) {
    const fnName = `${'renderFractalF32'}_${id}`;
    node = wgslFn(
      assembleF32Shader(fnName, id),
    ) as unknown as typeof renderFractalF32;
    specializedF32Cache.set(id, node);
  }
  return node;
}

/**
 * Lazily compiles and caches a fractal-specialized `df64` (or `tf` for Menger) WGSL
 * `wgslFn` node (`SPLIT` or hardware `FMA`) with zero dead kernels from unrelated fractals.
 */
export function getRenderFractalDf64ForType(
  fractalType: number,
  useFma: boolean,
): typeof renderFractalDf64 {
  const id = normalizeFractalId(fractalType);
  const cache = useFma ? specializedDf64FmaCache : specializedDf64Cache;
  let node = cache.get(id);
  if (!node) {
    const fnName = `${useFma ? 'renderFractalDf64Fma' : 'renderFractalDf64'}_${id}`;
    node = wgslFn(
      assembleDf64Shader(useFma, fnName, id),
    ) as unknown as typeof renderFractalDf64;
    cache.set(id, node);
  }
  return node;
}
