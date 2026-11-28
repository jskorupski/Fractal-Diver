/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { WGSL_SHARED_CONSTANTS } from './math/shared.ts';
import { WGSL_F32_MATH } from './math/f32.ts';
import { buildDf64Helpers } from './math/df64.ts';
import { WGSL_TF72_HELPERS } from './math/tf72.ts';
import { WGSL_IGN_AO_HELPER } from './core/shading.ts';
import {
  buildGetFractalDataDf64,
  buildGetFractalDataF32,
  buildItersPerOctave,
  WGSL_GET_FRACTAL_DATA_DUAL,
} from './core/dispatch.ts';
import { buildRenderFractalEntry } from './core/raymarcher.ts';
import { FRACTAL_SHADER_MODULES, type ShaderRegime } from './fractals/index.ts';

export interface AssembleShaderOptions {
  regime: ShaderRegime;
  useFma?: boolean;
  fnName?: string;
}

function assembleSharedHeader(): string {
  return WGSL_SHARED_CONSTANTS + buildItersPerOctave(FRACTAL_SHADER_MODULES) + WGSL_IGN_AO_HELPER;
}

/** Assembles the pure-`f32` WGSL shader (`renderFractalF32`). */
export function assembleF32Shader(fnName = 'renderFractalF32'): string {
  const entry = buildRenderFractalEntry(
    fnName,
    `getFractalDataF32`,
    'f32',
    FRACTAL_SHADER_MODULES,
  );
  const f32Kernels = FRACTAL_SHADER_MODULES.map((m) => m.f32KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader() +
    WGSL_F32_MATH +
    f32Kernels +
    buildGetFractalDataF32(FRACTAL_SHADER_MODULES)
  );
}

/** Assembles the pure-`df64`/72-bit `tf` WGSL shader (`renderFractalDf64` or `renderFractalDf64Fma`). */
export function assembleDf64Shader(useFma = false, fnName?: string): string {
  const resolvedName = fnName ?? (useFma ? 'renderFractalDf64Fma' : 'renderFractalDf64');
  const entry = buildRenderFractalEntry(
    resolvedName,
    `getFractalDataDf64`,
    'df64',
    FRACTAL_SHADER_MODULES,
  );
  const df64Kernels = FRACTAL_SHADER_MODULES.map((m) => m.df64KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader() +
    buildDf64Helpers(useFma) +
    WGSL_TF72_HELPERS +
    df64Kernels +
    buildGetFractalDataDf64(FRACTAL_SHADER_MODULES)
  );
}

/** Assembles the full dual-regime (`f32` + `df64`/`tf`) WGSL shader (`renderFractal`). */
export function assembleDualShader(useFma = false, fnName = 'renderFractal'): string {
  const entry = buildRenderFractalEntry(
    fnName,
    `getFractalData`,
    'dual',
    FRACTAL_SHADER_MODULES,
  );
  const f32Kernels = FRACTAL_SHADER_MODULES.map((m) => m.f32KernelWgsl).join('');
  const df64Kernels = FRACTAL_SHADER_MODULES.map((m) => m.df64KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader() +
    buildDf64Helpers(useFma) +
    WGSL_TF72_HELPERS +
    WGSL_F32_MATH +
    f32Kernels +
    buildGetFractalDataF32(FRACTAL_SHADER_MODULES) +
    df64Kernels +
    buildGetFractalDataDf64(FRACTAL_SHADER_MODULES) +
    WGSL_GET_FRACTAL_DATA_DUAL
  );
}

/**
 * Pure TypeScript WGSL assembler (zero `three/tsl` imports) that composes complete
 * WGSL raymarching shaders for `'dual'`, `'f32'`, or `'df64'` (`SPLIT` / `FMA`) regimes.
 */
export function assembleFractalShader(options: AssembleShaderOptions): string {
  const { regime, useFma = false, fnName } = options;
  if (regime === 'f32') return assembleF32Shader(fnName);
  if (regime === 'df64') return assembleDf64Shader(useFma, fnName);
  return assembleDualShader(useFma, fnName);
}

export type { ShaderRegime };
