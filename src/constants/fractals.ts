/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';

/**
 * Human-readable names for each fractal type.
 * Used for UI display in the selection menu.
 */
export const FRACTAL_NAMES: Record<string, string> = {
  "0": "Mandelbulb",
  "1": "Menger Sponge",
  "2": "Julia Set",
  "3": "Sierpinski",
  "4": "Mandelbox",
  "5": "Apollonian"
};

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
 * Default view and adaptive quality configurations for each fractal type.
 * Iteration limits provide deep-zoom headroom without overflowing single-step raymarching
 * budgets, paired with shader-side continuous pixel-cone LOD and exponent rescaling.
 */
export const FRACTAL_CONFIGS: Record<string, FractalConfig> = {
  "0": { // Mandelbulb
    zoom: 1.2, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0, 0, 0),
    minInteractiveIterations: 6,
    defaultInteractiveIterations: 8,
    maxInteractiveIterations: 16,
    minSettledIterations: 8,
    defaultSettledIterations: 10,
    maxSettledIterations: 22,
    minInteractiveSteps: 64,
    interactiveSteps: 120,
    settledSteps: 800,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0015,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0015,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 8.0, param2: 0, param3: 0, baseColor: "#cba17c", accentColor: "#b37229" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "1": { // Menger Sponge
    zoom: 1.0, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.5, 0.5, 0),
    minInteractiveIterations: 4,
    defaultInteractiveIterations: 8,
    maxInteractiveIterations: 24,
    minSettledIterations: 8,
    defaultSettledIterations: 14,
    maxSettledIterations: 32,
    minInteractiveSteps: 64,
    interactiveSteps: 120,
    settledSteps: 800,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0015,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0015,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 3.48, param2: 0, param3: 0, baseColor: "#598e91", accentColor: "#1a7bbc" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "2": { // Julia Set
    zoom: 1.2, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0, 0, 0),
    minInteractiveIterations: 24,
    defaultInteractiveIterations: 32,
    maxInteractiveIterations: 96,
    minSettledIterations: 24,
    defaultSettledIterations: 64,
    maxSettledIterations: 128,
    minInteractiveSteps: 48,
    interactiveSteps: 80,
    settledSteps: 600,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0015,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0015,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 0, param2: -0.8, param3: 0.156, baseColor: "#c27ae1", accentColor: "#1c0c22" },
    slicer: { enabled: true, offset: 0, axis: 2 }
  },
  "3": { // Sierpinski Tetrahedron
    zoom: 1.0, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.4, 0.8, 0),
    minInteractiveIterations: 8,
    defaultInteractiveIterations: 12,
    maxInteractiveIterations: 36,
    minSettledIterations: 12,
    defaultSettledIterations: 20,
    maxSettledIterations: 48,
    minInteractiveSteps: 40,
    interactiveSteps: 60,
    settledSteps: 400,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0006,
    maxInteractiveEpsilon: 0.0018,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0018,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 1.75, param2: 0, param3: 0, baseColor: "#41d2b5", accentColor: "#01231c" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "4": { // Mandelbox
    zoom: 0.15, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.2, 0.4, 0),
    minInteractiveIterations: 16,
    defaultInteractiveIterations: 24,
    maxInteractiveIterations: 64,
    minSettledIterations: 24,
    defaultSettledIterations: 36,
    maxSettledIterations: 80,
    minInteractiveSteps: 56,
    interactiveSteps: 100,
    settledSteps: 600,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0015,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.001,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 2.0, param2: 0.135, param3: 1.0, baseColor: "#e4d1e6", accentColor: "#d987c7" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "5": { // Apollonian
    zoom: 1.5, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.5, 0.5, 0.5),
    minInteractiveIterations: 4,
    defaultInteractiveIterations: 8,
    maxInteractiveIterations: 32,
    minSettledIterations: 8,
    defaultSettledIterations: 14,
    maxSettledIterations: 48,
    minInteractiveSteps: 40,
    interactiveSteps: 60,
    settledSteps: 300,
    minInteractiveEpsilon: 0.0003,
    defaultInteractiveEpsilon: 0.0008,
    maxInteractiveEpsilon: 0.002,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0003,
    maxSettledEpsilon: 0.002,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 1.0, param2: 0, param3: 0, baseColor: "#c7b2a3", accentColor: "#f99858" },
    slicer: { enabled: true, offset: 0, axis: 2 }
  }
};

export interface FractalParamBounds {
  param1: readonly [number, number];
  param2: readonly [number, number];
  param3: readonly [number, number];
}

/**
 * Valid per-fractal parameter domains matching `ParameterControls.tsx` UI sliders
 * to prevent degenerate zero/negative divisors or discontinuity glitches in shaders.
 */
export const FRACTAL_PARAM_BOUNDS: Record<string, FractalParamBounds> = {
  "0": { param1: [2, 20], param2: [-10, 25], param3: [-10, 25] },
  "1": { param1: [1, 12], param2: [-10, 25], param3: [-10, 25] },
  "2": { param1: [-10, 25], param2: [-2, 2], param3: [-2, 2] },
  "3": { param1: [1, 5], param2: [-10, 25], param3: [-10, 25] },
  "4": { param1: [1, 5], param2: [0.01, 2], param3: [0.1, 3] },
  "5": { param1: [1, 5], param2: [-10, 25], param3: [-10, 25] },
};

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
  const key = String(fractalType);
  const cfg = FRACTAL_CONFIGS[key] ?? FRACTAL_CONFIGS["0"];
  const bounds = FRACTAL_PARAM_BOUNDS[key] ?? FRACTAL_PARAM_BOUNDS["0"];
  return {
    param1: clampParamValue(params?.param1, bounds.param1, cfg.parameters.param1),
    param2: clampParamValue(params?.param2, bounds.param2, cfg.parameters.param2),
    param3: clampParamValue(params?.param3, bounds.param3, cfg.parameters.param3),
  };
}
