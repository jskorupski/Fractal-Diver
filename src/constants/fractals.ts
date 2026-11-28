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
    minInteractiveIterations: 8,
    defaultInteractiveIterations: 10,
    maxInteractiveIterations: 18,
    minSettledIterations: 10,
    defaultSettledIterations: 10,
    maxSettledIterations: 22,
    minInteractiveSteps: 64,
    interactiveSteps: 120,
    settledSteps: 800,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0009,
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
    minInteractiveIterations: 8,
    defaultInteractiveIterations: 10,
    maxInteractiveIterations: 24,
    minSettledIterations: 10,
    defaultSettledIterations: 14,
    maxSettledIterations: 32,
    minInteractiveSteps: 64,
    interactiveSteps: 120,
    settledSteps: 800,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.0009,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0015,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 3.48, param2: 1.0, param3: 0, baseColor: "#598e91", accentColor: "#1a7bbc" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "2": { // Julia Set
    zoom: 1.2, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0, 0, 0),
    minInteractiveIterations: 88,
    defaultInteractiveIterations: 104,
    maxInteractiveIterations: 144,
    minSettledIterations: 104,
    defaultSettledIterations: 120,
    maxSettledIterations: 168,
    minInteractiveSteps: 72,
    interactiveSteps: 96,
    settledSteps: 320,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.00035,
    maxInteractiveEpsilon: 0.00045,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0015,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 0.1, param2: -0.8, param3: 0.156, baseColor: "#c27ae1", accentColor: "#1c0c22" },
    slicer: { enabled: true, offset: 0, axis: 2 }
  },
  "3": { // Sierpinski Tetrahedron
    zoom: 1.0, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.4, 0.8, 0),
    minInteractiveIterations: 14,
    defaultInteractiveIterations: 18,
    maxInteractiveIterations: 36,
    minSettledIterations: 14,
    defaultSettledIterations: 20,
    maxSettledIterations: 48,
    minInteractiveSteps: 56,
    interactiveSteps: 80,
    settledSteps: 400,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.0005,
    maxInteractiveEpsilon: 0.00085,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0001,
    maxSettledEpsilon: 0.0018,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 1.75, param2: 0, param3: 1.0, baseColor: "#41d2b5", accentColor: "#01231c" },
    slicer: { enabled: false, offset: 0, axis: 2 }
  },
  "4": { // Mandelbox
    zoom: 0.15, 
    offset: [0, 0, 0], 
    rotation: new THREE.Euler(0.2, 0.4, 0),
    minInteractiveIterations: 22,
    defaultInteractiveIterations: 28,
    maxInteractiveIterations: 64,
    minSettledIterations: 24,
    defaultSettledIterations: 36,
    maxSettledIterations: 80,
    minInteractiveSteps: 72,
    interactiveSteps: 100,
    settledSteps: 600,
    minInteractiveEpsilon: 0.0001,
    defaultInteractiveEpsilon: 0.00055,
    maxInteractiveEpsilon: 0.00095,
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
    minInteractiveIterations: 8,
    defaultInteractiveIterations: 12,
    maxInteractiveIterations: 32,
    minSettledIterations: 10,
    defaultSettledIterations: 14,
    maxSettledIterations: 48,
    minInteractiveSteps: 72,
    interactiveSteps: 96,
    settledSteps: 300,
    minInteractiveEpsilon: 0.0003,
    defaultInteractiveEpsilon: 0.00045,
    maxInteractiveEpsilon: 0.00085,
    minSettledEpsilon: 0.00005,
    defaultSettledEpsilon: 0.0003,
    maxSettledEpsilon: 0.002,
    panSensitivityMultiplier: 1.0,
    rotSensitivityMultiplier: 1.0,
    parameters: { param1: 1.0, param2: 0, param3: 0, baseColor: "#c7b2a3", accentColor: "#f99858" },
    slicer: { enabled: true, offset: 0, axis: 2 }
  }
};

export type FractalParamKey = 'param1' | 'param2' | 'param3';

/**
 * UI slider & shader validation metadata for one curated fractal parameter knob.
 */
export interface FractalParamSpec {
  key: FractalParamKey;
  label: string;
  min: number;
  max: number;
  step: number;
}

/**
 * Single source of truth for per-fractal curated UI parameter sliders and safe domain bounds.
 * Ranges are chosen so all slider corners stay bounded, finite, and visually rich without
 * explosion or blank-screen collapse.
 */
export const FRACTAL_PARAM_SPECS: Record<string, readonly FractalParamSpec[]> = {
  "0": [
    { key: 'param1', label: 'Power', min: 1.5, max: 24.0, step: 0.05 },
    { key: 'param2', label: '3D Tilt', min: -3.14, max: 3.14, step: 0.01 },
    { key: 'param3', label: 'Julia Morph', min: -1.0, max: 1.0, step: 0.01 },
  ],
  "1": [
    { key: 'param1', label: 'Scale', min: 3.0, max: 8.0, step: 0.01 },
    { key: 'param2', label: 'Carve', min: 0.0, max: 1.45, step: 0.01 },
    { key: 'param3', label: 'Phase Shift', min: -0.5, max: 0.5, step: 0.01 },
  ],
  "2": [
    { key: 'param1', label: 'C Depth', min: -0.45, max: 0.45, step: 0.005 },
    { key: 'param2', label: 'C Real', min: -0.9, max: 0.55, step: 0.005 },
    { key: 'param3', label: 'C Imag', min: -0.5, max: 0.5, step: 0.001 },
  ],
  "3": [
    { key: 'param1', label: 'Scale', min: 1.25, max: 2.15, step: 0.01 },
    { key: 'param2', label: 'Spiral Twist', min: -3.14, max: 3.14, step: 0.01 },
    { key: 'param3', label: 'Apex Stretch', min: 0.5, max: 1.35, step: 0.01 },
  ],
  "4": [
    { key: 'param1', label: 'Scale', min: 1.65, max: 3.8, step: 0.01 },
    { key: 'param2', label: 'Min Radius', min: 0.01, max: 1.1, step: 0.005 },
    { key: 'param3', label: 'Fixed Radius', min: 0.5, max: 1.65, step: 0.01 },
  ],
  "5": [
    { key: 'param1', label: 'Scale', min: 0.75, max: 1.85, step: 0.01 },
    { key: 'param2', label: 'Lattice Twist', min: -1.0, max: 1.0, step: 0.01 },
    { key: 'param3', label: 'Cell Shift', min: -1.0, max: 1.0, step: 0.01 },
  ],
};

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
  })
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
  const key = String(fractalType);
  const cfg = FRACTAL_CONFIGS[key] ?? FRACTAL_CONFIGS["0"];
  const bounds = FRACTAL_PARAM_BOUNDS[key] ?? FRACTAL_PARAM_BOUNDS["0"];
  return {
    param1: clampParamValue(params?.param1, bounds.param1, cfg.parameters.param1),
    param2: clampParamValue(params?.param2, bounds.param2, cfg.parameters.param2),
    param3: clampParamValue(params?.param3, bounds.param3, cfg.parameters.param3),
  };
}
