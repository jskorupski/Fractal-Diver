/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, uv, int, float, vec4, select, equal, mix, max } from 'three/tsl';
import type { renderFractalDf64 } from '../shaders/fractalEngine';
import {
  clampRenderConfig,
  DEFAULT_RENDER_CONFIG,
  diffRenderConfig,
  renderConfigEquals,
  type RenderConfig,
} from '../renderConfig/types';

/**
 * Shared Three.js TSL uniform bindings, 35-uniform marshaling, `accumSig` builder,
 * node materials, ping-pong render-target options, and Halton sub-pixel sampling
 * helpers shared by live rendering (`FractalRenderSession`) and offscreen wallpaper
 * capture (`screenshot.ts`).
 */

/** Full 35-uniform contract consumed by `renderFractal*` WGSL entrypoints. */
export interface FractalUniformMap {
  uniformResolution: any;
  uniformType: any;
  uniformOriginHi: any;
  uniformOriginLo: any;
  uniformOriginSub: any;
  uniformWorldScale: any;
  uniformLog2Zoom: any;
  uniformRotation: any;
  uniformZeroGuard: any;
  uniformPrecisionMode: any;
  uniformJitter: any;
  uniformSampleIndex: any;
  uniformInteracting: any;
  uniformInteractionType: any;
  uniformAdaptiveIterations: any;
  uniformAdaptiveSettledIterations: any;
  uniformSettleTime: any;
  uniformInteractiveSteps: any;
  uniformSettledSteps: any;
  uniformInteractiveEpsilon: any;
  uniformSettledEpsilon: any;
  uniformSlicerEnabled: any;
  uniformSlicerOffset: any;
  uniformSlicerAxis: any;
  uniformParameters: any;
  uniformBaseColor: any;
  uniformAccentColor: any;
  uniformLightMain: any;
  uniformLightFill: any;
  uniformColorOpts: any;
  uniformAtmosphere: any;
  uniformFogColor: any;
  uniformSkyColor: any;
  uniformRenderFlags: any;
}

const tempRotationMat4 = new THREE.Matrix4();

interface UniformWriteCache {
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  baseColor: string | null;
  accentColor: string | null;
  fogColor: string | null;
  skyColor: string | null;
  renderConfig: RenderConfig | null;
}

const uniformWriteCacheMap = new WeakMap<FractalUniformMap, UniformWriteCache>();
const renderConfigSigCache = new WeakMap<RenderConfig, string>();

function getUniformWriteCache(uniforms: FractalUniformMap): UniformWriteCache {
  let cache = uniformWriteCacheMap.get(uniforms);
  if (!cache) {
    cache = {
      qx: Number.NaN,
      qy: Number.NaN,
      qz: Number.NaN,
      qw: Number.NaN,
      baseColor: null,
      accentColor: null,
      fogColor: null,
      skyColor: null,
      renderConfig: null,
    };
    uniformWriteCacheMap.set(uniforms, cache);
  }
  return cache;
}

/**
 * Computes the `index`-th term of the 1D radical-inverse Halton low-discrepancy
 * sequence in `[0, 1)` for base `base` (typically `2` for X and `3` for Y jitter).
 */
export function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

/** Creates an integer-typed TSL uniform (`i32` in WGSL). */
export function intUniform(value: number) {
  return uniform(value, 'int' as any) as any;
}

export interface FractalUniformWriteInput {
  fractalType: number;
  hi: readonly [number, number, number];
  lo: readonly [number, number, number];
  sub: readonly [number, number, number];
  worldScale: number;
  log2Zoom: number;
  rotation: THREE.Quaternion;
  precisionMode: number;
  interactionType: number;
  adaptiveIterations: number;
  adaptiveSettledIterations: number;
  interactiveSteps: number;
  settledSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  param0: number;
  param1: number;
  param2: number;
  param3: number;
  baseColor?: string;
  accentColor?: string;
  renderConfig?: RenderConfig;
  width?: number;
  height?: number;
  interacting?: number;
  settleTime?: number;
  sampleIndex?: number;
  jitterX?: number;
  jitterY?: number;
}

export interface FractalUniformInit extends FractalUniformWriteInput {
  width: number;
  height: number;
  interacting: number;
  settleTime: number;
}

export interface AccumSignatureInput {
  fractalType: number;
  position: readonly [number, number, number];
  focusDist: number;
  rotation: THREE.Quaternion;
  precisionMode: number;
  adaptiveSettledIterations: number;
  settledSteps: number;
  settledEpsilon: number;
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  focalLength: number;
  param1: number;
  param2: number;
  param3: number;
  baseColor?: string;
  accentColor?: string;
  renderConfig?: RenderConfig;
  physW: number;
  physH: number;
}

function encodeRenderFlags(cfg: RenderConfig): number {
  return (
    (cfg.flags.aoEnabled ? 1 : 0) |
    (cfg.flags.fogEnabled ? 2 : 0) |
    (cfg.flags.slicerInvert ? 4 : 0)
  );
}

/**
 * Allocates the complete 35-uniform TSL map matching `fractalEngine.ts`'s WGSL
 * parameter contract, including 3-limb `float64` eye origin, `uniformZeroGuard = 0.0`,
 * and packed `RenderConfig` appearance uniforms.
 */
export function createFractalUniforms(init: FractalUniformInit): FractalUniformMap {
  const cfg = init.renderConfig ? clampRenderConfig(init.renderConfig) : DEFAULT_RENDER_CONFIG;
  return {
    uniformResolution: uniform(new THREE.Vector2(init.width, init.height)),
    uniformType: intUniform(Math.floor(init.fractalType)),
    uniformOriginHi: uniform(new THREE.Vector3(...init.hi)),
    uniformOriginLo: uniform(new THREE.Vector3(...init.lo)),
    uniformOriginSub: uniform(new THREE.Vector3(...init.sub)),
    uniformWorldScale: uniform(init.worldScale),
    uniformLog2Zoom: uniform(init.log2Zoom),
    uniformRotation: uniform(
      new THREE.Matrix3().setFromMatrix4(
        new THREE.Matrix4().makeRotationFromQuaternion(init.rotation),
      ),
    ),
    uniformZeroGuard: uniform(0.0),
    uniformPrecisionMode: intUniform(init.precisionMode),
    uniformJitter: uniform(new THREE.Vector2(init.jitterX ?? 0, init.jitterY ?? 0)),
    uniformSampleIndex: intUniform(init.sampleIndex ?? 0),
    uniformInteracting: uniform(init.interacting),
    uniformInteractionType: intUniform(Math.floor(init.interactionType)),
    uniformAdaptiveIterations: uniform(init.adaptiveIterations),
    uniformAdaptiveSettledIterations: uniform(init.adaptiveSettledIterations),
    uniformSettleTime: uniform(init.settleTime),
    uniformInteractiveSteps: uniform(init.interactiveSteps),
    uniformSettledSteps: uniform(init.settledSteps),
    uniformInteractiveEpsilon: uniform(init.interactiveEpsilon),
    uniformSettledEpsilon: uniform(init.settledEpsilon),
    uniformSlicerEnabled: uniform(init.slicerEnabled ? 1.0 : 0.0),
    uniformSlicerOffset: uniform(init.slicerOffset),
    uniformSlicerAxis: intUniform(Math.floor(init.slicerAxis)),
    uniformParameters: uniform(
      new THREE.Vector4(init.param0, init.param1, init.param2, init.param3),
    ),
    uniformBaseColor: uniform(new THREE.Color(init.baseColor || '#ffffff')),
    uniformAccentColor: uniform(new THREE.Color(init.accentColor || '#ffffff')),
    uniformLightMain: uniform(
      new THREE.Vector4(
        cfg.lighting.keyDir[0],
        cfg.lighting.keyDir[1],
        cfg.lighting.keyDir[2],
        cfg.lighting.keyIntensity,
      ),
    ),
    uniformLightFill: uniform(
      new THREE.Vector4(
        cfg.lighting.fillIntensity,
        cfg.lighting.ambient,
        cfg.lighting.specPower,
        cfg.lighting.specStrength,
      ),
    ),
    uniformColorOpts: uniform(
      new THREE.Vector4(
        cfg.material.exposure,
        cfg.lighting.rimStrength,
        cfg.material.variationMix,
        cfg.material.trapBias,
      ),
    ),
    uniformAtmosphere: uniform(
      new THREE.Vector4(
        cfg.atmosphere.fogDensity,
        cfg.atmosphere.fogStart,
        cfg.atmosphere.fogScaleExp,
        cfg.atmosphere.aoStrength,
      ),
    ),
    uniformFogColor: uniform(new THREE.Color(cfg.atmosphere.fogColor || '#000000')),
    uniformSkyColor: uniform(new THREE.Color(cfg.atmosphere.skyColor || '#000000')),
    uniformRenderFlags: intUniform(encodeRenderFlags(cfg)),
  };
}

/**
 * Writes all per-frame/per-capture values into the shared 35-uniform TSL map
 * with zero allocations, ensuring live rendering and wallpaper capture stay bit-identical.
 */
export function writeFractalUniforms(
  uniforms: FractalUniformMap,
  input: FractalUniformWriteInput,
): void {
  const cache = getUniformWriteCache(uniforms);
  if (input.width !== undefined && input.height !== undefined) {
    uniforms.uniformResolution.value.set(input.width, input.height);
  }
  uniforms.uniformType.value = Math.floor(input.fractalType);
  uniforms.uniformOriginHi.value.set(input.hi[0], input.hi[1], input.hi[2]);
  uniforms.uniformOriginLo.value.set(input.lo[0], input.lo[1], input.lo[2]);
  uniforms.uniformOriginSub.value.set(input.sub[0], input.sub[1], input.sub[2]);
  uniforms.uniformWorldScale.value = input.worldScale;
  uniforms.uniformLog2Zoom.value = input.log2Zoom;
  const rot = input.rotation;
  if (
    rot.x !== cache.qx ||
    rot.y !== cache.qy ||
    rot.z !== cache.qz ||
    rot.w !== cache.qw
  ) {
    cache.qx = rot.x;
    cache.qy = rot.y;
    cache.qz = rot.z;
    cache.qw = rot.w;
    uniforms.uniformRotation.value.setFromMatrix4(
      tempRotationMat4.makeRotationFromQuaternion(rot),
    );
  }
  uniforms.uniformZeroGuard.value = 0.0;
  uniforms.uniformPrecisionMode.value = input.precisionMode;
  if (input.jitterX !== undefined && input.jitterY !== undefined) {
    uniforms.uniformJitter.value.set(input.jitterX, input.jitterY);
  }
  if (input.sampleIndex !== undefined) {
    uniforms.uniformSampleIndex.value = input.sampleIndex;
  }
  if (input.interacting !== undefined) {
    uniforms.uniformInteracting.value = input.interacting;
  }
  uniforms.uniformInteractionType.value = Math.floor(input.interactionType);
  uniforms.uniformAdaptiveIterations.value = input.adaptiveIterations;
  uniforms.uniformAdaptiveSettledIterations.value = input.adaptiveSettledIterations;
  if (input.settleTime !== undefined) {
    uniforms.uniformSettleTime.value = input.settleTime;
  }
  uniforms.uniformInteractiveSteps.value = input.interactiveSteps;
  uniforms.uniformSettledSteps.value = input.settledSteps;
  uniforms.uniformInteractiveEpsilon.value = input.interactiveEpsilon;
  uniforms.uniformSettledEpsilon.value = input.settledEpsilon;
  uniforms.uniformSlicerEnabled.value = input.slicerEnabled ? 1.0 : 0.0;
  uniforms.uniformSlicerOffset.value = input.slicerOffset;
  uniforms.uniformSlicerAxis.value = Math.floor(input.slicerAxis);
  uniforms.uniformParameters.value.set(
    input.param0,
    input.param1,
    input.param2,
    input.param3,
  );
  const baseHex = input.baseColor || '#ffffff';
  if (cache.baseColor !== baseHex) {
    cache.baseColor = baseHex;
    uniforms.uniformBaseColor.value.set(baseHex);
  }
  const accentHex = input.accentColor || '#ffffff';
  if (cache.accentColor !== accentHex) {
    cache.accentColor = accentHex;
    uniforms.uniformAccentColor.value.set(accentHex);
  }

  const cfg = input.renderConfig ?? DEFAULT_RENDER_CONFIG;
  if (cache.renderConfig !== cfg) {
    cache.renderConfig = cfg;
    const l = cfg.lighting;
    const m = cfg.material;
    const a = cfg.atmosphere;
    const defDir = DEFAULT_RENDER_CONFIG.lighting.keyDir;
    let kx = l.keyDir[0];
    let ky = l.keyDir[1];
    let kz = l.keyDir[2];
    const kLen = Math.hypot(kx, ky, kz);
    if (!Number.isFinite(kLen) || kLen <= 1e-8) {
      kx = defDir[0];
      ky = defDir[1];
      kz = defDir[2];
    } else if (Math.abs(kLen - 1.0) > 1e-6) {
      kx /= kLen;
      ky /= kLen;
      kz /= kLen;
    }
    uniforms.uniformLightMain.value.set(kx, ky, kz, l.keyIntensity);
    uniforms.uniformLightFill.value.set(l.fillIntensity, l.ambient, l.specPower, l.specStrength);
    uniforms.uniformColorOpts.value.set(m.exposure, l.rimStrength, m.variationMix, m.trapBias);
    uniforms.uniformAtmosphere.value.set(a.fogDensity, a.fogStart, a.fogScaleExp, a.aoStrength);
    const fogHex = a.fogColor || '#000000';
    if (cache.fogColor !== fogHex) {
      cache.fogColor = fogHex;
      uniforms.uniformFogColor.value.set(fogHex);
    }
    const skyHex = a.skyColor || '#000000';
    if (cache.skyColor !== skyHex) {
      cache.skyColor = skyHex;
      uniforms.uniformSkyColor.value.set(skyHex);
    }
    uniforms.uniformRenderFlags.value = encodeRenderFlags(cfg);
  }
}

/**
 * Builds a canonical string signature representing all settled accumulation inputs;
 * any change invalidates the ping-pong history buffer and resets Sample 0.
 */
export function buildAccumSignature(input: AccumSignatureInput): string {
  let cfgSig = '';
  if (input.renderConfig) {
    const cached = renderConfigSigCache.get(input.renderConfig);
    if (cached !== undefined) {
      cfgSig = cached;
    } else {
      cfgSig = renderConfigEquals(input.renderConfig, DEFAULT_RENDER_CONFIG)
        ? ''
        : JSON.stringify(diffRenderConfig(input.renderConfig));
      renderConfigSigCache.set(input.renderConfig, cfgSig);
    }
  }
  const base = `${Math.floor(input.fractalType)}|${input.position[0]}|${input.position[1]}|${input.position[2]}|${input.focusDist}|${input.rotation.x}|${input.rotation.y}|${input.rotation.z}|${input.rotation.w}|${input.precisionMode}|${input.adaptiveSettledIterations}|${input.settledSteps}|${input.settledEpsilon}|${input.slicerEnabled ? 1 : 0}|${input.slicerOffset}|${Math.floor(input.slicerAxis)}|${input.focalLength}|${input.param1}|${input.param2}|${input.param3}|${input.baseColor || '#ffffff'}|${input.accentColor || '#ffffff'}|${input.physW}|${input.physH}`;
  return cfgSig ? `${base}|${cfgSig}` : base;
}

/**
 * Creates a 1×1 black linear-space `DataTexture` used to initialize and safely
 * detach `historyTexNode`/`blitTexNode` before disposing ping-pong `RenderTarget`s.
 */
export function createPlaceholderTex(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Returns offscreen ping-pong `RenderTarget` options (`FloatType` on capable
 * desktop GPUs with `float32-filterable`, otherwise `HalfFloatType`) with nearest
 * filtering, linear HDR color space, and no depth/stencil attachments.
 */
export function createAccumRtOptions(useFloat32: boolean) {
  return {
    type: useFloat32 ? THREE.FloatType : THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    colorSpace: THREE.LinearSRGBColorSpace,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    samples: 0,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  };
}

/** Binds all 35 shared TSL uniforms onto a `wgslFn` raymarching entrypoint. */
export function buildFractalColorNode(
  shaderFn: typeof renderFractalDf64,
  u: FractalUniformMap,
) {
  return shaderFn({
    vUv: uv(),
    uniformResolution: u.uniformResolution,
    uniformType: int(u.uniformType),
    uniformOriginHi: u.uniformOriginHi,
    uniformOriginLo: u.uniformOriginLo,
    uniformOriginSub: u.uniformOriginSub,
    uniformWorldScale: u.uniformWorldScale,
    uniformLog2Zoom: u.uniformLog2Zoom,
    uniformRotation: u.uniformRotation,
    uniformZeroGuard: u.uniformZeroGuard,
    uniformPrecisionMode: int(u.uniformPrecisionMode),
    uniformJitter: u.uniformJitter,
    uniformSampleIndex: int(u.uniformSampleIndex),
    uniformInteracting: u.uniformInteracting,
    uniformInteractionType: int(u.uniformInteractionType),
    uniformAdaptiveIterations: u.uniformAdaptiveIterations,
    uniformAdaptiveSettledIterations: u.uniformAdaptiveSettledIterations,
    uniformSettleTime: u.uniformSettleTime,
    uniformInteractiveSteps: u.uniformInteractiveSteps,
    uniformSettledSteps: u.uniformSettledSteps,
    uniformInteractiveEpsilon: u.uniformInteractiveEpsilon,
    uniformSettledEpsilon: u.uniformSettledEpsilon,
    uniformSlicerEnabled: u.uniformSlicerEnabled,
    uniformSlicerOffset: u.uniformSlicerOffset,
    uniformSlicerAxis: int(u.uniformSlicerAxis),
    uniformParameters: u.uniformParameters,
    uniformBaseColor: u.uniformBaseColor,
    uniformAccentColor: u.uniformAccentColor,
    uniformLightMain: u.uniformLightMain,
    uniformLightFill: u.uniformLightFill,
    uniformColorOpts: u.uniformColorOpts,
    uniformAtmosphere: u.uniformAtmosphere,
    uniformFogColor: u.uniformFogColor,
    uniformSkyColor: u.uniformSkyColor,
    uniformRenderFlags: int(u.uniformRenderFlags),
  });
}

/**
 * Builds the ping-pong progressive accumulation material. Uses `select()` around
 * `historyTexNode` and the running mean weight `1 / (sampleIndex + 1)` so Three.js
 * TSL never duplicates the raymarching shader body across branches.
 */
export function createAccumMaterial(
  shaderFn: typeof renderFractalDf64,
  u: FractalUniformMap,
  historyTexNode: unknown,
): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial();
  const sampleColor = buildFractalColorNode(shaderFn, u) as any;
  const isFirstSample = equal(u.uniformSampleIndex, int(0));
  const prevColor = select(isFirstSample, vec4(0.0, 0.0, 0.0, 0.0), historyTexNode as any);
  const sampleWeight = select(
    isFirstSample,
    float(1.0),
    float(1.0).div(max(float(1.0), float(u.uniformSampleIndex).add(1.0))),
  );
  mat.colorNode = mix(prevColor, sampleColor, sampleWeight) as any;
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}

/**
 * Builds the single-pass screen blit material that reads linear HDR pixels via
 * `textureLoad(blitTexNode, ivec2(screenCoordinate))` for Three.js ACES/sRGB output.
 */
export function createBlitMaterial(blitTexNode: unknown): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial();
  mat.colorNode = blitTexNode as any;
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}
