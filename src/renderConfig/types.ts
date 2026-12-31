/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Pure, framework-free typed schema for per-view rendering appearance (`RenderConfig`).
 * Baseline defaults match `src/shaders/fractalEngine.ts` bit-for-bit.
 */

export type Vec3 = readonly [number, number, number];

export interface RenderLightingConfig {
  keyDir: Vec3;
  keyIntensity: number;
  fillIntensity: number;
  ambient: number;
  specPower: number;
  specStrength: number;
  rimStrength: number;
}

export interface RenderMaterialConfig {
  exposure: number;
  trapBias: number;
  variationMix: number;
  /** Reserved/unwired: not yet read by WGSL shaders or packed into uniforms (excluded from `accumSig`). */
  paletteMode: number;
}

export interface RenderAtmosphereConfig {
  fogDensity: number;
  fogStart: number;
  fogScaleExp: number;
  aoStrength: number;
  fogColor: string;
  skyColor: string;
}

export interface RenderFlagsConfig {
  aoEnabled: boolean;
  fogEnabled: boolean;
  slicerInvert: boolean;
}

export interface RenderConfig {
  lighting: RenderLightingConfig;
  material: RenderMaterialConfig;
  atmosphere: RenderAtmosphereConfig;
  flags: RenderFlagsConfig;
}

export interface RenderConfigInput {
  lighting?: Partial<RenderLightingConfig>;
  material?: Partial<RenderMaterialConfig>;
  atmosphere?: Partial<RenderAtmosphereConfig>;
  flags?: Partial<RenderFlagsConfig>;
}

export type RenderConfigDiff = {
  lighting?: Partial<RenderLightingConfig>;
  material?: Partial<RenderMaterialConfig>;
  atmosphere?: Partial<RenderAtmosphereConfig>;
  flags?: Partial<RenderFlagsConfig>;
};

const KEY_DIR_NORM = Math.hypot(0.8, 1.2, -0.8);

export const DEFAULT_RENDER_CONFIG: RenderConfig = {
  lighting: {
    keyDir: [0.8 / KEY_DIR_NORM, 1.2 / KEY_DIR_NORM, -0.8 / KEY_DIR_NORM],
    keyIntensity: 0.65,
    fillIntensity: 0.22,
    ambient: 0.13,
    specPower: 32,
    specStrength: 0.12,
    rimStrength: 0.15,
  },
  material: {
    exposure: 1.35,
    trapBias: 0.0,
    variationMix: 0.06,
    paletteMode: 0,
  },
  atmosphere: {
    fogDensity: 0.25,
    fogStart: 5.5,
    fogScaleExp: 0.88,
    aoStrength: 1.0,
    fogColor: '#000000',
    skyColor: '#000000',
  },
  flags: {
    aoEnabled: true,
    fogEnabled: true,
    slicerInvert: false,
  },
};

export const RENDER_CONFIG_BOUNDS = {
  lighting: {
    keyIntensity: [0, 4] as const,
    fillIntensity: [0, 4] as const,
    ambient: [0, 2] as const,
    specPower: [1, 256] as const,
    specStrength: [0, 2] as const,
    rimStrength: [0, 2] as const,
  },
  material: {
    exposure: [0.1, 4] as const,
    trapBias: [-1, 1] as const,
    variationMix: [0, 1] as const,
    paletteMode: [0, 4] as const,
  },
  atmosphere: {
    fogDensity: [0, 2] as const,
    fogStart: [0, 50] as const,
    fogScaleExp: [0, 1.5] as const,
    aoStrength: [0, 2] as const,
  },
} as const;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const VEC3_EPS = 1e-6;

function clampNumber(val: unknown, bounds: readonly [number, number], fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(bounds[0], Math.min(bounds[1], val));
}

function clampInt(val: unknown, bounds: readonly [number, number], fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(bounds[0], Math.min(bounds[1], Math.round(val)));
}

function clampHexColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function clampBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function vec3Equals(a: Vec3, b: Vec3): boolean {
  return (
    Math.abs(a[0] - b[0]) <= VEC3_EPS &&
    Math.abs(a[1] - b[1]) <= VEC3_EPS &&
    Math.abs(a[2] - b[2]) <= VEC3_EPS
  );
}

function clampUnitVec3(val: unknown, fallback: Vec3): Vec3 {
  if (!Array.isArray(val) || val.length !== 3) return [fallback[0], fallback[1], fallback[2]];
  const [x, y, z] = val;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-8) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const normalized: Vec3 = [x / len, y / len, z / len];
  return vec3Equals(normalized, fallback) ? [fallback[0], fallback[1], fallback[2]] : normalized;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/**
 * Validates and clamps a partial or untrusted `RenderConfig` input against `RENDER_CONFIG_BOUNDS`.
 */
export function clampRenderConfig(input?: RenderConfigInput | unknown): RenderConfig {
  const src = isPlainRecord(input) ? input : {};
  const lighting = isPlainRecord(src.lighting) ? src.lighting : {};
  const material = isPlainRecord(src.material) ? src.material : {};
  const atmosphere = isPlainRecord(src.atmosphere) ? src.atmosphere : {};
  const flags = isPlainRecord(src.flags) ? src.flags : {};

  const defL = DEFAULT_RENDER_CONFIG.lighting;
  const defM = DEFAULT_RENDER_CONFIG.material;
  const defA = DEFAULT_RENDER_CONFIG.atmosphere;
  const defF = DEFAULT_RENDER_CONFIG.flags;

  return {
    lighting: {
      keyDir: clampUnitVec3(lighting.keyDir, defL.keyDir),
      keyIntensity: clampNumber(lighting.keyIntensity, RENDER_CONFIG_BOUNDS.lighting.keyIntensity, defL.keyIntensity),
      fillIntensity: clampNumber(lighting.fillIntensity, RENDER_CONFIG_BOUNDS.lighting.fillIntensity, defL.fillIntensity),
      ambient: clampNumber(lighting.ambient, RENDER_CONFIG_BOUNDS.lighting.ambient, defL.ambient),
      specPower: clampNumber(lighting.specPower, RENDER_CONFIG_BOUNDS.lighting.specPower, defL.specPower),
      specStrength: clampNumber(lighting.specStrength, RENDER_CONFIG_BOUNDS.lighting.specStrength, defL.specStrength),
      rimStrength: clampNumber(lighting.rimStrength, RENDER_CONFIG_BOUNDS.lighting.rimStrength, defL.rimStrength),
    },
    material: {
      exposure: clampNumber(material.exposure, RENDER_CONFIG_BOUNDS.material.exposure, defM.exposure),
      trapBias: clampNumber(material.trapBias, RENDER_CONFIG_BOUNDS.material.trapBias, defM.trapBias),
      variationMix: clampNumber(material.variationMix, RENDER_CONFIG_BOUNDS.material.variationMix, defM.variationMix),
      paletteMode: clampInt(material.paletteMode, RENDER_CONFIG_BOUNDS.material.paletteMode, defM.paletteMode),
    },
    atmosphere: {
      fogDensity: clampNumber(atmosphere.fogDensity, RENDER_CONFIG_BOUNDS.atmosphere.fogDensity, defA.fogDensity),
      fogStart: clampNumber(atmosphere.fogStart, RENDER_CONFIG_BOUNDS.atmosphere.fogStart, defA.fogStart),
      fogScaleExp: clampNumber(atmosphere.fogScaleExp, RENDER_CONFIG_BOUNDS.atmosphere.fogScaleExp, defA.fogScaleExp),
      aoStrength: clampNumber(atmosphere.aoStrength, RENDER_CONFIG_BOUNDS.atmosphere.aoStrength, defA.aoStrength),
      fogColor: clampHexColor(atmosphere.fogColor, defA.fogColor),
      skyColor: clampHexColor(atmosphere.skyColor, defA.skyColor),
    },
    flags: {
      aoEnabled: clampBool(flags.aoEnabled, defF.aoEnabled),
      fogEnabled: clampBool(flags.fogEnabled, defF.fogEnabled),
      slicerInvert: clampBool(flags.slicerInvert, defF.slicerInvert),
    },
  };
}

/**
 * Compares two normalized or raw `RenderConfig` values for semantic equality.
 */
export function renderConfigEquals(a: RenderConfig, b: RenderConfig): boolean {
  return (
    vec3Equals(a.lighting.keyDir, b.lighting.keyDir) &&
    a.lighting.keyIntensity === b.lighting.keyIntensity &&
    a.lighting.fillIntensity === b.lighting.fillIntensity &&
    a.lighting.ambient === b.lighting.ambient &&
    a.lighting.specPower === b.lighting.specPower &&
    a.lighting.specStrength === b.lighting.specStrength &&
    a.lighting.rimStrength === b.lighting.rimStrength &&
    a.material.exposure === b.material.exposure &&
    a.material.trapBias === b.material.trapBias &&
    a.material.variationMix === b.material.variationMix &&
    a.material.paletteMode === b.material.paletteMode &&
    a.atmosphere.fogDensity === b.atmosphere.fogDensity &&
    a.atmosphere.fogStart === b.atmosphere.fogStart &&
    a.atmosphere.fogScaleExp === b.atmosphere.fogScaleExp &&
    a.atmosphere.aoStrength === b.atmosphere.aoStrength &&
    a.atmosphere.fogColor.toLowerCase() === b.atmosphere.fogColor.toLowerCase() &&
    a.atmosphere.skyColor.toLowerCase() === b.atmosphere.skyColor.toLowerCase() &&
    a.flags.aoEnabled === b.flags.aoEnabled &&
    a.flags.fogEnabled === b.flags.fogEnabled &&
    a.flags.slicerInvert === b.flags.slicerInvert
  );
}

/**
 * Returns `true` when `cfg` matches `DEFAULT_RENDER_CONFIG` across all fields.
 */
export function isDefaultRenderConfig(cfg: RenderConfig): boolean {
  return renderConfigEquals(cfg, DEFAULT_RENDER_CONFIG);
}

const diffRenderConfigCache = new WeakMap<RenderConfig, RenderConfigDiff>();

/**
 * Returns only the non-default nested keys of `cfg` relative to `DEFAULT_RENDER_CONFIG`
 * for compact sparse V2 URL encoding.
 */
export function diffRenderConfig(cfg: RenderConfig): RenderConfigDiff {
  if (cfg && typeof cfg === 'object') {
    const cached = diffRenderConfigCache.get(cfg);
    if (cached) return cached;
  }
  const norm = clampRenderConfig(cfg);
  const diff: RenderConfigDiff = {};

  const defL = DEFAULT_RENDER_CONFIG.lighting;
  const lightingDiff: Partial<RenderLightingConfig> = {};
  if (!vec3Equals(norm.lighting.keyDir, defL.keyDir)) lightingDiff.keyDir = [...norm.lighting.keyDir];
  if (norm.lighting.keyIntensity !== defL.keyIntensity) lightingDiff.keyIntensity = norm.lighting.keyIntensity;
  if (norm.lighting.fillIntensity !== defL.fillIntensity) lightingDiff.fillIntensity = norm.lighting.fillIntensity;
  if (norm.lighting.ambient !== defL.ambient) lightingDiff.ambient = norm.lighting.ambient;
  if (norm.lighting.specPower !== defL.specPower) lightingDiff.specPower = norm.lighting.specPower;
  if (norm.lighting.specStrength !== defL.specStrength) lightingDiff.specStrength = norm.lighting.specStrength;
  if (norm.lighting.rimStrength !== defL.rimStrength) lightingDiff.rimStrength = norm.lighting.rimStrength;
  if (Object.keys(lightingDiff).length > 0) {
    if (lightingDiff.keyDir) Object.freeze(lightingDiff.keyDir);
    diff.lighting = Object.freeze(lightingDiff);
  }

  const defM = DEFAULT_RENDER_CONFIG.material;
  const materialDiff: Partial<RenderMaterialConfig> = {};
  if (norm.material.exposure !== defM.exposure) materialDiff.exposure = norm.material.exposure;
  if (norm.material.trapBias !== defM.trapBias) materialDiff.trapBias = norm.material.trapBias;
  if (norm.material.variationMix !== defM.variationMix) materialDiff.variationMix = norm.material.variationMix;
  if (norm.material.paletteMode !== defM.paletteMode) materialDiff.paletteMode = norm.material.paletteMode;
  if (Object.keys(materialDiff).length > 0) diff.material = Object.freeze(materialDiff);

  const defA = DEFAULT_RENDER_CONFIG.atmosphere;
  const atmosphereDiff: Partial<RenderAtmosphereConfig> = {};
  if (norm.atmosphere.fogDensity !== defA.fogDensity) atmosphereDiff.fogDensity = norm.atmosphere.fogDensity;
  if (norm.atmosphere.fogStart !== defA.fogStart) atmosphereDiff.fogStart = norm.atmosphere.fogStart;
  if (norm.atmosphere.fogScaleExp !== defA.fogScaleExp) atmosphereDiff.fogScaleExp = norm.atmosphere.fogScaleExp;
  if (norm.atmosphere.aoStrength !== defA.aoStrength) atmosphereDiff.aoStrength = norm.atmosphere.aoStrength;
  if (norm.atmosphere.fogColor !== defA.fogColor) atmosphereDiff.fogColor = norm.atmosphere.fogColor;
  if (norm.atmosphere.skyColor !== defA.skyColor) atmosphereDiff.skyColor = norm.atmosphere.skyColor;
  if (Object.keys(atmosphereDiff).length > 0) diff.atmosphere = Object.freeze(atmosphereDiff);

  const defF = DEFAULT_RENDER_CONFIG.flags;
  const flagsDiff: Partial<RenderFlagsConfig> = {};
  if (norm.flags.aoEnabled !== defF.aoEnabled) flagsDiff.aoEnabled = norm.flags.aoEnabled;
  if (norm.flags.fogEnabled !== defF.fogEnabled) flagsDiff.fogEnabled = norm.flags.fogEnabled;
  if (norm.flags.slicerInvert !== defF.slicerInvert) flagsDiff.slicerInvert = norm.flags.slicerInvert;
  if (Object.keys(flagsDiff).length > 0) diff.flags = Object.freeze(flagsDiff);

  Object.freeze(diff);
  if (cfg && typeof cfg === 'object') {
    diffRenderConfigCache.set(cfg, diff);
  }
  return diff;
}
