/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Pure, framework-free single-source fractal catalog.
 * Zero imports from Three.js, React, shaders, hooks, or UI components.
 */

export type SpecimenLayer = readonly [
  d: string,
  fill: number,
  fillOpacity: number,
  stroke: number,
  strokeWidth?: number,
  strokeOpacity?: number,
  transform?: string,
  plateOnly?: 1,
];

export type FractalParamKey = 'param1' | 'param2' | 'param3';

export type FractalSlug =
  | 'mandelbulb'
  | 'menger'
  | 'julia'
  | 'sierpinski'
  | 'mandelbox'
  | 'apollonian';

export interface FractalParamSpec {
  key: FractalParamKey;
  label: string;
  min: number;
  max: number;
  step: number;
}

export interface FractalVisualMeta {
  index: string;
  tag: string;
  accent: string;
  accentRgb: string;
  hue: number;
  brightBackdrop?: boolean;
  defaultBaseColor: string;
  defaultAccentColor: string;
}

export interface FractalCapabilities {
  finite: boolean;
  boundRadius: number;
  shellType: 'solid' | 'hollow-signed';
  supportsOctantEnclosure: boolean;
  supportsMacroTurntable: boolean;
  deepZoomRegime: 'DF64' | 'TF72';
  usesTripleFloatOrigin: boolean;
}

export interface FractalDf64TileFloor {
  default: { desktop: number; mobile: number };
  highZoom: { desktop: number; mobile: number };
  highZoomThreshold: number;
}

export interface FractalQualityProfile {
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
}

export interface FractalPerfProfile {
  heavyF32PreSplit: boolean;
  allowDeepInteractiveF32: boolean;
  df64TileFloor: FractalDf64TileFloor;
  deepZoomSettledStepCap: { base: number; floor: number };
  quality: FractalQualityProfile;
}

export interface FractalMarchPolicy {
  df64StepCap: { interactive: number; settled: number };
  excludeFromDf64MinCone: boolean;
  stepper: { kind: 'exact' | 'conservative'; baseOmega: number };
}

export interface FractalDefaults {
  zoom: number;
  offset: readonly [number, number, number];
  rotationTuple: readonly [number, number, number];
  parameters: {
    param1: number;
    param2: number;
    param3: number;
    baseColor: string;
    accentColor: string;
  };
  slicer: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
}

export interface FractalDefinition {
  id: number;
  key: string;
  slug: FractalSlug;
  name: string;
  visual: FractalVisualMeta;
  specimenLayers: readonly SpecimenLayer[];
  paramSpecs: readonly FractalParamSpec[];
  defaults: FractalDefaults;
  capabilities: FractalCapabilities;
  perfProfile: FractalPerfProfile;
  marchPolicy: FractalMarchPolicy;
}

const c = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;

const BULB_PATH =
  'M57.1 32.9Q73.5 40 57.1 47.1Q63.7 63.7 47.1 57.1Q40 73.5 32.9 57.1Q16.3 63.7 22.9 47.1Q6.5 40 22.9 32.9Q16.3 16.3 32.9 22.9Q40 6.5 47.1 22.9Q63.7 16.3 57.1 32.9Z';
const JULIA_PATH =
  'M52 24C42 12 20 14 16 29C13 40 21 47 29 45C23 50 22 57 28 56C38 68 60 66 64 51C67 40 59 33 51 35C57 30 58 23 52 24Z';

const hexToRgbTuple = (h: string): string =>
  `${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)}`;

function createVisualMeta(
  index: string,
  tag: string,
  accent: string,
  hue: number,
  defaultBaseColor: string,
  defaultAccentColor: string,
  brightBackdrop?: boolean,
): FractalVisualMeta {
  return {
    index,
    tag,
    accent,
    accentRgb: hexToRgbTuple(accent),
    hue,
    ...(brightBackdrop ? { brightBackdrop } : {}),
    defaultBaseColor,
    defaultAccentColor,
  };
}

const STANDARD_DF64_TILE_FLOOR: FractalDf64TileFloor = {
  default: { desktop: 8, mobile: 16 },
  highZoom: { desktop: 16, mobile: 32 },
  highZoomThreshold: 1e5,
};

const ALWAYS_HIGH_DF64_TILE_FLOOR: FractalDf64TileFloor = {
  default: { desktop: 16, mobile: 32 },
  highZoom: { desktop: 16, mobile: 32 },
  highZoomThreshold: 0,
};

const STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP = { base: 180, floor: 96 } as const;

/**
 * Ordered catalog of all fractal worlds (`0..5`).
 * Single source of truth for identity, defaults, parameters, visual metadata,
 * SVG specimen layers, capabilities, adaptive performance profiles, and raymarching policy.
 */
export const FRACTAL_DEFINITIONS: readonly FractalDefinition[] = [
  {
    id: 0,
    key: '0',
    slug: 'mandelbulb',
    name: 'Mandelbulb',
    visual: createVisualMeta('01', 'Organic Bulb', '#E2B887', 68, '#cba17c', '#b37229'),
    specimenLayers: [
      [BULB_PATH, 4, 0.84, 1, 1.4],
      [BULB_PATH, 0, 1, 3, 0.7, 0.2],
      [BULB_PATH, 2, 0.78, 1, 1.8, 1, 'translate(40 40) rotate(22.5) scale(.6) translate(-40 -40)'],
      [c(40, 40, 7.2), 3, 1, 1, 1.25],
      [c(40, 40, 2.7), 5, 1, 1, 1],
    ],
    paramSpecs: [
      { key: 'param1', label: 'Power', min: 1.5, max: 24.0, step: 0.05 },
      { key: 'param2', label: '3D Tilt', min: -3.14, max: 3.14, step: 0.01 },
      { key: 'param3', label: 'Julia Morph', min: -1.0, max: 1.0, step: 0.01 },
    ],
    defaults: {
      zoom: 1.2,
      offset: [0, 0, 0],
      rotationTuple: [0, 0, 0],
      parameters: { param1: 8.0, param2: 0, param3: 0, baseColor: '#cba17c', accentColor: '#b37229' },
      slicer: { enabled: false, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: true,
      boundRadius: 1.55,
      shellType: 'hollow-signed',
      supportsOctantEnclosure: false,
      supportsMacroTurntable: true,
      deepZoomRegime: 'DF64',
      usesTripleFloatOrigin: false,
    },
    perfProfile: {
      heavyF32PreSplit: false,
      allowDeepInteractiveF32: true,
      df64TileFloor: STANDARD_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
        minInteractiveIterations: 12,
        defaultInteractiveIterations: 14,
        maxInteractiveIterations: 20,
        minSettledIterations: 14,
        defaultSettledIterations: 14,
        maxSettledIterations: 22,
        minInteractiveSteps: 52,
        interactiveSteps: 120,
        settledSteps: 800,
        minInteractiveEpsilon: 0.0001,
        defaultInteractiveEpsilon: 0.0005,
        maxInteractiveEpsilon: 0.0011,
        minSettledEpsilon: 0.00005,
        defaultSettledEpsilon: 0.0001,
        maxSettledEpsilon: 0.0015,
        panSensitivityMultiplier: 1.0,
        rotSensitivityMultiplier: 1.0,
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 64, settled: 180 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    },
  },
  {
    id: 1,
    key: '1',
    slug: 'menger',
    name: 'Menger Sponge',
    visual: createVisualMeta('02', 'Cubic Lattice', '#7BB7BF', 200, '#598e91', '#1a7bbc'),
    specimenLayers: [
      ['M40 14 62.5 27 40 40 17.5 27Z', 1, 0.82, 3, 0.7, 0.22],
      ['M17.5 27 40 40v26L17.5 53Z', 3, 0.76, 0],
      ['M62.5 27 40 40v26l22.5-13Z', 2, 0.86, 0],
      ['M40 14 62.5 27v26L40 66 17.5 53V27ZM17.5 27 40 40l22.5-13M40 40v26', 0, 1, 1, 1.35],
      ['M40 22.7 47.5 27 40 31.3 32.5 27ZM25 40l7.5 4.3V53L25 48.7ZM47.5 44.3 55 40v8.7L47.5 53Z', 5, 1, 1, 1.1],
      ['M40 27v4.3M28.8 46.5l3.7-2.2M51.2 46.5l-3.7-2.2', 0, 1, 2, 0.9, 0.75, undefined, 1],
    ],
    paramSpecs: [
      { key: 'param1', label: 'Scale', min: 3.0, max: 8.0, step: 0.01 },
      { key: 'param2', label: 'Carve', min: 0.0, max: 1.45, step: 0.01 },
      { key: 'param3', label: 'Phase Shift', min: -0.5, max: 0.5, step: 0.01 },
    ],
    defaults: {
      zoom: 1.0,
      offset: [0, 0, 0],
      rotationTuple: [0.5, 0.5, 0],
      parameters: { param1: 3.48, param2: 1.0, param3: 0, baseColor: '#598e91', accentColor: '#1a7bbc' },
      slicer: { enabled: false, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: true,
      boundRadius: 1.95,
      shellType: 'solid',
      supportsOctantEnclosure: true,
      supportsMacroTurntable: true,
      deepZoomRegime: 'TF72',
      usesTripleFloatOrigin: true,
    },
    perfProfile: {
      heavyF32PreSplit: true,
      allowDeepInteractiveF32: true,
      df64TileFloor: STANDARD_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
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
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 80, settled: 240 },
      excludeFromDf64MinCone: true,
      stepper: { kind: 'exact', baseOmega: 1.35 },
    },
  },
  {
    id: 2,
    key: '2',
    slug: 'julia',
    name: 'Julia Set',
    visual: createVisualMeta('03', '4D Section', '#D59BF0', 308, '#c27ae1', '#1c0c22'),
    specimenLayers: [
      [JULIA_PATH, 4, 0.84, 1, 1.45],
      [JULIA_PATH, 0, 1, 3, 0.7, 0.22],
      [JULIA_PATH, 2, 0.9, 1, 1.7, 1, 'translate(40 40) scale(.64) translate(-40 -40)'],
      ['M40 40c-5-8-15-12-16-5-1 5 6 6 7 1M40 40c5 8 15 12 16 5 1-5-6-6-7-1', 0, 1, 1, 1.4],
      [`${c(28.5, 35.5, 2.2)}${c(51.5, 44.5, 2.2)}`, 1, 1, 0],
    ],
    paramSpecs: [
      { key: 'param1', label: 'C Depth', min: -0.45, max: 0.45, step: 0.005 },
      { key: 'param2', label: 'C Real', min: -0.9, max: 0.55, step: 0.005 },
      { key: 'param3', label: 'C Imag', min: -0.5, max: 0.5, step: 0.001 },
    ],
    defaults: {
      zoom: 1.2,
      offset: [0, 0, 0],
      rotationTuple: [0, 0, 0],
      parameters: { param1: 0.1, param2: -0.8, param3: 0.156, baseColor: '#c27ae1', accentColor: '#1c0c22' },
      slicer: { enabled: true, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: true,
      boundRadius: 1.85,
      shellType: 'hollow-signed',
      supportsOctantEnclosure: false,
      supportsMacroTurntable: true,
      deepZoomRegime: 'DF64',
      usesTripleFloatOrigin: false,
    },
    perfProfile: {
      heavyF32PreSplit: true,
      allowDeepInteractiveF32: false,
      df64TileFloor: ALWAYS_HIGH_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
        minInteractiveIterations: 96,
        defaultInteractiveIterations: 152,
        maxInteractiveIterations: 168,
        minSettledIterations: 148,
        defaultSettledIterations: 152,
        maxSettledIterations: 168,
        minInteractiveSteps: 56,
        interactiveSteps: 96,
        settledSteps: 320,
        minInteractiveEpsilon: 0.0001,
        defaultInteractiveEpsilon: 0.00035,
        maxInteractiveEpsilon: 0.0011,
        minSettledEpsilon: 0.00005,
        defaultSettledEpsilon: 0.0001,
        maxSettledEpsilon: 0.0015,
        panSensitivityMultiplier: 1.0,
        rotSensitivityMultiplier: 1.0,
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 72, settled: 192 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    },
  },
  {
    id: 3,
    key: '3',
    slug: 'sierpinski',
    name: 'Sierpinski',
    visual: createVisualMeta('04', 'Tetrahedral IFS', '#6FE3C8', 168, '#41d2b5', '#14665c'),
    specimenLayers: [
      ['M40 14v45H14Z', 1, 0.82, 0],
      ['M40 14 66 59H40Z', 3, 0.86, 0],
      ['M27 36.5h26L40 59Z', 5, 1, 1, 1.2],
      ['M33.5 25.3h13L40 36.5ZM20.5 47.8h13L27 59ZM46.5 47.8h13L53 59Z', 5, 1, 1, 0.95, 0.78],
      ['M40 14 66 59H14Z', 0, 1, 1, 1.45],
      ['M40 14 66 59H14Z', 0, 1, 3, 0.7, 0.22],
    ],
    paramSpecs: [
      { key: 'param1', label: 'Scale', min: 1.25, max: 2.15, step: 0.01 },
      { key: 'param2', label: 'Spiral Twist', min: -3.14, max: 3.14, step: 0.01 },
      { key: 'param3', label: 'Apex Stretch', min: 0.5, max: 1.35, step: 0.01 },
    ],
    defaults: {
      zoom: 1.0,
      offset: [0, 0, 0],
      rotationTuple: [0.4, 0.8, 0],
      parameters: { param1: 1.75, param2: 0, param3: 1.0, baseColor: '#41d2b5', accentColor: '#14665c' },
      slicer: { enabled: false, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: true,
      boundRadius: 1.95,
      shellType: 'solid',
      supportsOctantEnclosure: true,
      supportsMacroTurntable: true,
      deepZoomRegime: 'DF64',
      usesTripleFloatOrigin: false,
    },
    perfProfile: {
      heavyF32PreSplit: true,
      allowDeepInteractiveF32: true,
      df64TileFloor: STANDARD_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
        minInteractiveIterations: 10,
        defaultInteractiveIterations: 14,
        maxInteractiveIterations: 28,
        minSettledIterations: 14,
        defaultSettledIterations: 20,
        maxSettledIterations: 32,
        minInteractiveSteps: 48,
        interactiveSteps: 80,
        settledSteps: 400,
        minInteractiveEpsilon: 0.0001,
        defaultInteractiveEpsilon: 0.0005,
        maxInteractiveEpsilon: 0.0011,
        minSettledEpsilon: 0.00005,
        defaultSettledEpsilon: 0.0001,
        maxSettledEpsilon: 0.0018,
        panSensitivityMultiplier: 1.0,
        rotSensitivityMultiplier: 1.0,
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 64, settled: 240 },
      excludeFromDf64MinCone: true,
      stepper: { kind: 'exact', baseOmega: 1.5 },
    },
  },
  {
    id: 4,
    key: '4',
    slug: 'mandelbox',
    name: 'Mandelbox',
    visual: createVisualMeta('05', 'Box Fold', '#E8B8E0', 322, '#e4d1e6', '#d987c7'),
    specimenLayers: [
      ['M16 16h48v48H16Z', 3, 0.48, 1, 1.45],
      ['M16 16h12v12H16ZM52 16h12v12H52ZM16 52h12v12H16ZM52 52h12v12H52Z', 1, 0.74, 2, 1],
      ['M23 23h34v34H23Z', 5, 1, 2, 1.15],
      ['M28 28h24v24H28Z', 2, 0.62, 1, 1.25],
      ['M16 16l12 12M64 16 52 28M16 64l12-12M64 64 52 52', 0, 1, 1, 0.9, 0.45],
      [c(40, 40, 7.5), 5, 1, 1, 1.4],
      [c(40, 40, 2.8), 1, 1, 0],
    ],
    paramSpecs: [
      { key: 'param1', label: 'Scale', min: 1.65, max: 3.8, step: 0.01 },
      { key: 'param2', label: 'Min Radius', min: 0.01, max: 1.1, step: 0.005 },
      { key: 'param3', label: 'Fixed Radius', min: 0.5, max: 1.65, step: 0.01 },
    ],
    defaults: {
      zoom: 0.15,
      offset: [0, 0, 0],
      rotationTuple: [0.2, 0.4, 0],
      parameters: { param1: 2.0, param2: 0.135, param3: 1.0, baseColor: '#e4d1e6', accentColor: '#d987c7' },
      slicer: { enabled: false, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: true,
      boundRadius: 11.0,
      shellType: 'solid',
      supportsOctantEnclosure: true,
      supportsMacroTurntable: true,
      deepZoomRegime: 'DF64',
      usesTripleFloatOrigin: false,
    },
    perfProfile: {
      heavyF32PreSplit: true,
      allowDeepInteractiveF32: true,
      df64TileFloor: STANDARD_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
        minInteractiveIterations: 18,
        defaultInteractiveIterations: 26,
        maxInteractiveIterations: 64,
        minSettledIterations: 24,
        defaultSettledIterations: 36,
        maxSettledIterations: 80,
        minInteractiveSteps: 56,
        interactiveSteps: 100,
        settledSteps: 600,
        minInteractiveEpsilon: 0.0001,
        defaultInteractiveEpsilon: 0.00055,
        maxInteractiveEpsilon: 0.0011,
        minSettledEpsilon: 0.00005,
        defaultSettledEpsilon: 0.0001,
        maxSettledEpsilon: 0.001,
        panSensitivityMultiplier: 1.0,
        rotSensitivityMultiplier: 1.0,
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 64, settled: 180 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    },
  },
  {
    id: 5,
    key: '5',
    slug: 'apollonian',
    name: 'Apollonian',
    visual: createVisualMeta('06', 'Sphere Packing', '#F4AE7A', 54, '#c7b2a3', '#f99858', true),
    specimenLayers: [
      [c(40, 40, 25.5), 5, 1, 1, 1.45],
      [c(40, 40, 25.5), 0, 1, 3, 0.7, 0.2],
      [`${c(40, 25.9, 11.4)}${c(52.2, 47.1, 11.4)}${c(27.8, 47.1, 11.4)}`, 4, 0.84, 1, 1.2],
      [`${c(40, 59.6, 5.3)}${c(57, 30.2, 5.3)}${c(23, 30.2, 5.3)}${c(40, 40, 2.5)}`, 2, 0.9, 1, 1.05],
      ['M35.5 20.8a6.8 6.8 0 0 1 6.5-1.2M47.8 42a6.8 6.8 0 0 1 6.5-1.2M23.4 42a6.8 6.8 0 0 1 6.5-1.2', 0, 1, 3, 0.85, 0.24, undefined, 1],
    ],
    paramSpecs: [
      { key: 'param1', label: 'Scale', min: 0.75, max: 1.85, step: 0.01 },
      { key: 'param2', label: 'Lattice Twist', min: -1.0, max: 1.0, step: 0.01 },
      { key: 'param3', label: 'Cell Shift', min: -1.0, max: 1.0, step: 0.01 },
    ],
    defaults: {
      zoom: 1.5,
      offset: [0, 0, 0],
      rotationTuple: [0.5, 0.5, 0.5],
      parameters: { param1: 1.0, param2: 0, param3: 0, baseColor: '#c7b2a3', accentColor: '#f99858' },
      slicer: { enabled: true, offset: 0, axis: 2 },
    },
    capabilities: {
      finite: false,
      boundRadius: Infinity,
      shellType: 'solid',
      supportsOctantEnclosure: false,
      supportsMacroTurntable: false,
      deepZoomRegime: 'DF64',
      usesTripleFloatOrigin: false,
    },
    perfProfile: {
      heavyF32PreSplit: true,
      allowDeepInteractiveF32: true,
      df64TileFloor: STANDARD_DF64_TILE_FLOOR,
      deepZoomSettledStepCap: STANDARD_DEEP_ZOOM_SETTLED_STEP_CAP,
      quality: {
        minInteractiveIterations: 8,
        defaultInteractiveIterations: 12,
        maxInteractiveIterations: 32,
        minSettledIterations: 10,
        defaultSettledIterations: 14,
        maxSettledIterations: 48,
        minInteractiveSteps: 84,
        interactiveSteps: 128,
        settledSteps: 400,
        minInteractiveEpsilon: 0.0003,
        defaultInteractiveEpsilon: 0.00045,
        maxInteractiveEpsilon: 0.00085,
        minSettledEpsilon: 0.00005,
        defaultSettledEpsilon: 0.0003,
        maxSettledEpsilon: 0.002,
        panSensitivityMultiplier: 1.0,
        rotSensitivityMultiplier: 1.0,
      },
    },
    marchPolicy: {
      df64StepCap: { interactive: 96, settled: 220 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'exact', baseOmega: 0.72 },
    },
  },
];

export const FRACTAL_IDS: readonly number[] = FRACTAL_DEFINITIONS.map((def) => def.id);

export const FRACTAL_DEF_BY_ID: Readonly<Record<number, FractalDefinition>> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [def.id, def]),
);

export const FRACTAL_DEF_BY_KEY: Readonly<Record<string, FractalDefinition>> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [def.key, def]),
);

export const FRACTAL_DEF_BY_SLUG: Readonly<Record<FractalSlug, FractalDefinition>> = Object.fromEntries(
  FRACTAL_DEFINITIONS.map((def) => [def.slug, def]),
) as Readonly<Record<FractalSlug, FractalDefinition>>;

const DEFAULT_FRACTAL_DEFINITION = FRACTAL_DEFINITIONS[0];

/**
 * Type guard verifying whether `value` is a valid registered numeric fractal ID.
 */
export function isValidFractalId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    Object.prototype.hasOwnProperty.call(FRACTAL_DEF_BY_ID, value)
  );
}

/**
 * Resolves a fractal definition by numeric ID, string key (`"0"`..`"5"`), or slug
 * (`"mandelbulb"`..`"apollonian"`), falling back cleanly to Mandelbulb (`"0"`).
 */
export function getFractalDefinition(idOrKeyOrSlug: number | string | null | undefined): FractalDefinition {
  if (typeof idOrKeyOrSlug === 'number') {
    return isValidFractalId(idOrKeyOrSlug) ? FRACTAL_DEF_BY_ID[idOrKeyOrSlug] : DEFAULT_FRACTAL_DEFINITION;
  }
  if (typeof idOrKeyOrSlug === 'string') {
    const trimmed = idOrKeyOrSlug.trim();
    if (Object.prototype.hasOwnProperty.call(FRACTAL_DEF_BY_KEY, trimmed)) {
      return FRACTAL_DEF_BY_KEY[trimmed];
    }
    const lower = trimmed.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(FRACTAL_DEF_BY_SLUG, lower)) {
      return FRACTAL_DEF_BY_SLUG[lower as FractalSlug];
    }
  }
  return DEFAULT_FRACTAL_DEFINITION;
}
