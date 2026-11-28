/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { MANDELBULB_SHADER } from './mandelbulb.ts';
import { MENGER_SHADER } from './menger.ts';
import { JULIA_SHADER } from './julia.ts';
import { SIERPINSKI_SHADER } from './sierpinski.ts';
import { MANDELBOX_SHADER } from './mandelbox.ts';
import { APOLLONIAN_SHADER } from './apollonian.ts';
import type { FractalShaderModule } from './types.ts';

/**
 * Ordered registry of all WGSL fractal modules (`0..5`), aligned with `FRACTAL_DEFINITIONS`.
 */
export const FRACTAL_SHADER_MODULES: readonly FractalShaderModule[] = [
  MANDELBULB_SHADER,
  MENGER_SHADER,
  JULIA_SHADER,
  SIERPINSKI_SHADER,
  MANDELBOX_SHADER,
  APOLLONIAN_SHADER,
];

export type { FractalShaderModule, ShaderRegime } from './types.ts';
