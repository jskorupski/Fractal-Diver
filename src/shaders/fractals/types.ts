/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { FractalDefinition, FractalSlug } from '../../fractals/catalog.ts';

export type ShaderRegime = 'dual' | 'f32' | 'df64';

/**
 * Self-contained WGSL shader module for a registered fractal type (`0..5`),
 * pairing shared policy metadata from `FRACTAL_DEF_BY_ID` with its `f32` and
 * `df64`/`tf` WGSL distance estimators and dispatch invocations.
 */
export interface FractalShaderModule {
  id: number;
  slug: FractalSlug;
  def: FractalDefinition;
  usesTripleFloatOrigin: boolean;
  boundRadiusWgsl?: string;
  itersPerOctaveWgsl: string;
  df64IterCapWgsl: string;
  preMinLipWgsl?: string;
  minLipWgsl?: string;
  baseOmegaWgsl?: string;
  f32RayPrecompWgsl?: string;
  df64RayPrecompWgsl?: string;
  f32KernelWgsl: string;
  df64KernelWgsl: string;
  f32DispatchCallWgsl: string;
  df64DispatchCallWgsl: string;
  f32RayDispatchCallWgsl: string;
  df64RayDispatchCallWgsl: string;
}
