/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  FRACTAL_DEFINITIONS,
  getFractalDefinition,
  type FractalParamKey,
  type FractalParamSpec,
} from '../fractals/catalog';

export type { FractalParamKey, FractalParamSpec };

/**
 * Human-readable names for each fractal type.
 * Used for UI display in the selection menu.
 */
export const FRACTAL_NAMES: Record<string, string> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [def.key, def.name]),
);

/**
 * Interface for fractal configuration.
 * Defines the initial camera state, adaptive performance bounds (iterations, raymarch steps,
 * and surface epsilon thresholds), interaction sensitivities, and default shader parameters.
 */
export interface FractalConfig {
  zoom: number;
  offset: [number, number, number];
  rotation: THREE.Euler;
  minInteractiveIterations: number;
  defaultInteractiveIterations: number;
  maxInteractiveIterations: number;
  minSettledIterations: number;
  defaultSettledIterations: number;
  maxSettledIterations: number;
  minInteractiveSteps: number;
  interactiveSteps: number;
  settledSteps: number;
  minInteractiveEpsilon: number;
  defaultInteractiveEpsilon: number;
  maxInteractiveEpsilon: number;
  minSettledEpsilon: number;
  defaultSettledEpsilon: number;
  maxSettledEpsilon: number;
  panSensitivityMultiplier: number;
  rotSensitivityMultiplier: number;
  parameters: {
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicer: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
}

/**
 * Default view and adaptive quality configurations for each fractal type,
 * derived directly from `FRACTAL_DEFINITIONS`.
 */
export const FRACTAL_CONFIGS: Record<string, FractalConfig> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [
    def.key,
    {
      zoom: def.defaults.zoom,
      offset: [...def.defaults.offset] as [number, number, number],
      rotation: new THREE.Euler(...def.defaults.rotationTuple),
      ...def.perfProfile.quality,
      parameters: { ...def.defaults.parameters },
      slicer: { ...def.defaults.slicer },
    },
  ]),
);

/**
 * Single source of truth for per-fractal curated UI parameter sliders and safe domain bounds,
 * derived directly from `FRACTAL_DEFINITIONS`.
 */
export const FRACTAL_PARAM_SPECS: Record<string, readonly FractalParamSpec[]> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [def.key, def.paramSpecs]),
);

export interface FractalParamBounds {
  param1: readonly [number, number];
  param2: readonly [number, number];
  param3: readonly [number, number];
}

/**
 * Valid per-fractal parameter domains derived directly from `FRACTAL_PARAM_SPECS`
 * so slider constraints and URL/shader clamping cannot diverge.
 */
export const FRACTAL_PARAM_BOUNDS: Record<string, FractalParamBounds> = Object.fromEntries(
  Object.entries(FRACTAL_PARAM_SPECS).map(([id, specs]) => {
    const byKey = Object.fromEntries(specs.map((s) => [s.key, [s.min, s.max] as const]));
    return [id, byKey as unknown as FractalParamBounds];
  }),
);

function clampParamValue(val: unknown, bounds: readonly [number, number], fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(bounds[0], Math.min(bounds[1], val));
}

/**
 * Clamps numeric fractal parameters (`param1`..`param3`) to safe fractal-specific bounds.
 */
export function clampFractalParams(
  fractalType: number,
  params: { param1?: unknown; param2?: unknown; param3?: unknown } | undefined
): { param1: number; param2: number; param3: number } {
  const def = getFractalDefinition(fractalType);
  const out = {
    param1: def.defaults.parameters.param1,
    param2: def.defaults.parameters.param2,
    param3: def.defaults.parameters.param3,
  };
  for (const spec of def.paramSpecs) {
    out[spec.key] = clampParamValue(
      params?.[spec.key],
      [spec.min, spec.max],
      def.defaults.parameters[spec.key],
    );
  }
  return out;
}
