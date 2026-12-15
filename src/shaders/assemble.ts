/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { WGSL_HUBBARD_DOUADY, WGSL_SHARED_BASE } from './math/shared.ts';
import { WGSL_F32_MATH } from './math/f32.ts';
import { buildDf64Helpers } from './math/df64.ts';
import { buildTf72Helpers } from './math/tf72.ts';
import { WGSL_IGN_AO_HELPER } from './core/shading.ts';
import {
  buildGetFractalDataDf64,
  buildGetFractalDataF32,
  buildItersPerOctave,
  WGSL_GET_FRACTAL_DATA_DUAL,
} from './core/dispatch.ts';
import { buildRenderFractalEntry } from './core/raymarcher.ts';
import { FRACTAL_SHADER_MODULES, type FractalShaderModule, type ShaderRegime } from './fractals/index.ts';

export interface AssembleShaderOptions {
  regime: ShaderRegime;
  useFma?: boolean;
  fnName?: string;
  fractalId?: number;
}

/**
 * Resolves the subset of fractal shader modules to assemble: all 6 fractals when
 * `fractalId` is omitted, or a single matching fractal module (fallback `id = 0`).
 */
export function resolveShaderModules(fractalId?: number): readonly FractalShaderModule[] {
  if (fractalId === undefined) return FRACTAL_SHADER_MODULES;
  const id = Math.floor(fractalId);
  const found = FRACTAL_SHADER_MODULES.find((m) => m.id === id) ?? FRACTAL_SHADER_MODULES[0];
  return [found];
}

function assembleSharedHeader(modules: readonly FractalShaderModule[] = FRACTAL_SHADER_MODULES): string {
  const needsHubbardDouady = modules.some((m) => m.id === 0 || m.id === 2);
  return (
    WGSL_SHARED_BASE +
    (needsHubbardDouady ? WGSL_HUBBARD_DOUADY : ``) +
    buildItersPerOctave(modules) +
    WGSL_IGN_AO_HELPER
  );
}

/** Assembles the pure-`f32` WGSL shader (`renderFractalF32` or per-fractal specialization). */
export function assembleF32Shader(
  fnName = 'renderFractalF32',
  fractalId?: number,
  includeTestHelpers = false,
): string {
  const modules = resolveShaderModules(fractalId);
  const entry = buildRenderFractalEntry(
    fnName,
    `getFractalDataF32Ray`,
    'f32',
    modules,
  );
  const f32Math = modules.some((m) => m.id === 0) ? WGSL_F32_MATH : ``;
  const f32Kernels = modules.map((m) => m.f32KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader(modules) +
    f32Math +
    f32Kernels +
    buildGetFractalDataF32(modules, includeTestHelpers)
  );
}

/** Assembles the pure-`df64`/72-bit `tf` WGSL shader (`renderFractalDf64`, `FMA`, or per-fractal specialization). */
export function assembleDf64Shader(
  useFma = false,
  fnName?: string,
  fractalId?: number,
  includeTestHelpers = false,
): string {
  const modules = resolveShaderModules(fractalId);
  const resolvedName = fnName ?? (useFma ? 'renderFractalDf64Fma' : 'renderFractalDf64');
  const entry = buildRenderFractalEntry(
    resolvedName,
    `getFractalDataDf64Ray`,
    'df64',
    modules,
  );
  const tfHelpers = modules.some((m) => m.usesTripleFloatOrigin) ? buildTf72Helpers(useFma) : ``;
  const df64Kernels = modules.map((m) => m.df64KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader(modules) +
    buildDf64Helpers(useFma, modules) +
    tfHelpers +
    df64Kernels +
    buildGetFractalDataDf64(modules, includeTestHelpers)
  );
}

/** Assembles the full dual-regime (`f32` + `df64`/`tf`) WGSL shader (`renderFractal` or per-fractal). */
export function assembleDualShader(useFma = false, fnName = 'renderFractal', fractalId?: number): string {
  const modules = resolveShaderModules(fractalId);
  const entry = buildRenderFractalEntry(
    fnName,
    `getFractalDataRay`,
    'dual',
    modules,
  );
  const f32Math = modules.some((m) => m.id === 0) ? WGSL_F32_MATH : ``;
  const tfHelpers = modules.some((m) => m.usesTripleFloatOrigin) ? buildTf72Helpers(useFma) : ``;
  const f32Kernels = modules.map((m) => m.f32KernelWgsl).join('');
  const df64Kernels = modules.map((m) => m.df64KernelWgsl).join('');
  return (
    entry +
    assembleSharedHeader(modules) +
    buildDf64Helpers(useFma, modules) +
    tfHelpers +
    f32Math +
    f32Kernels +
    buildGetFractalDataF32(modules, true) +
    df64Kernels +
    buildGetFractalDataDf64(modules, true) +
    WGSL_GET_FRACTAL_DATA_DUAL
  );
}

/**
 * Pure TypeScript WGSL assembler (zero `three/tsl` imports) that composes complete
 * WGSL raymarching shaders for `'dual'`, `'f32'`, or `'df64'` (`SPLIT` / `FMA`) regimes,
 * either across all 6 fractals or specialized to a single `fractalId`.
 */
export function assembleFractalShader(options: AssembleShaderOptions): string {
  const { regime, useFma = false, fnName, fractalId } = options;
  if (regime === 'f32') return assembleF32Shader(fnName, fractalId);
  if (regime === 'df64') return assembleDf64Shader(useFma, fnName, fractalId);
  return assembleDualShader(useFma, fnName, fractalId);
}

export type { ShaderRegime };
