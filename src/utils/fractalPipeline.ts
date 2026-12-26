/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { NodeMaterial, NodeUpdateType } from 'three/webgpu';
import {
  acesFilmicToneMapping,
  array,
  equal,
  float,
  int,
  max,
  mix,
  screenCoordinate,
  select,
  sharedUniformGroup,
  uniform,
  uv,
  vec2,
  vec4,
  vertexIndex,
  workingToColorSpace,
} from 'three/tsl';
import type { renderFractalDf64 } from '../shaders/fractalEngine';
import {
  clampRenderConfig,
  DEFAULT_RENDER_CONFIG,
  diffRenderConfig,
  renderConfigEquals,
  type RenderConfig,
} from '../renderConfig/types';

/**
 * Shared Three.js TSL uniform bindings (34 uniforms + `vUv`), `accumSig` builder,
 * single-pass `NodeMaterial` builders, ping-pong render-target options, and Halton
 * sub-pixel sampling helpers shared by live rendering (`FractalRenderSession`) and
 * offscreen wallpaper capture (`screenshot.ts`).
 */

/** Full 34-uniform contract (+ `vUv`) consumed by `renderFractal*` WGSL entrypoints. */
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
 * Creates a zero-buffer-attribute fullscreen triangle `BufferGeometry` (`drawRange = 0..3`)
 * paired with `NodeMaterial.vertexNode` (`vertexIndex`).
 */
export function createFullscreenTriangleGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setDrawRange(0, 3);
  return geometry;
}

function createFullscreenTriangleVertexNode(): any {
  if (typeof array !== 'function' || !vertexIndex) {
    return null;
  }
  const tslArray = array as unknown as (values: number[]) => {
    element: (index: unknown) => any;
  };
  const x = tslArray([-1, -1, 3.0]).element(vertexIndex);
  const y = tslArray([3.0, -1, -1]).element(vertexIndex);
  return vec4(x, y, 0.0, 1.0);
}

/**
 * Allocates the 34-uniform TSL map matching `fractalEngine.ts`'s WGSL parameter
 * contract inside a per-session `sharedUniformGroup('fractal', 0, NodeUpdateType.RENDER)`
 * (3-limb `float64` eye origin, `uniformZeroGuard`, and packed `RenderConfig` uniforms).
 */
export function createFractalUniforms(init: FractalUniformInit): FractalUniformMap {
  const cfg = init.renderConfig ? clampRenderConfig(init.renderConfig) : DEFAULT_RENDER_CONFIG;
  const fractalGroup =
    typeof sharedUniformGroup === 'function'
      ? sharedUniformGroup('fractal', 0, NodeUpdateType?.RENDER ?? 'render')
      : null;
  const bindGroup = <T,>(node: T): T => {
    if (fractalGroup && typeof (node as any)?.setGroup === 'function') {
      (node as any).setGroup(fractalGroup);
    }
    return node;
  };
  return {
    uniformResolution: bindGroup(uniform(new THREE.Vector2(init.width, init.height))),
    uniformType: bindGroup(intUniform(Math.floor(init.fractalType))),
    uniformOriginHi: bindGroup(uniform(new THREE.Vector3(...init.hi))),
    uniformOriginLo: bindGroup(uniform(new THREE.Vector3(...init.lo))),
    uniformOriginSub: bindGroup(uniform(new THREE.Vector3(...init.sub))),
    uniformWorldScale: bindGroup(uniform(init.worldScale)),
    uniformLog2Zoom: bindGroup(uniform(init.log2Zoom)),
    uniformRotation: bindGroup(
      uniform(
        new THREE.Matrix3().setFromMatrix4(
          new THREE.Matrix4().makeRotationFromQuaternion(init.rotation),
        ),
      ),
    ),
    uniformZeroGuard: bindGroup(uniform(0.0)),
    uniformPrecisionMode: bindGroup(intUniform(init.precisionMode)),
    uniformJitter: bindGroup(uniform(new THREE.Vector2(init.jitterX ?? 0, init.jitterY ?? 0))),
    uniformSampleIndex: bindGroup(intUniform(init.sampleIndex ?? 0)),
    uniformInteracting: bindGroup(uniform(init.interacting)),
    uniformInteractionType: bindGroup(intUniform(Math.floor(init.interactionType))),
    uniformAdaptiveIterations: bindGroup(uniform(init.adaptiveIterations)),
    uniformAdaptiveSettledIterations: bindGroup(uniform(init.adaptiveSettledIterations)),
    uniformSettleTime: bindGroup(uniform(init.settleTime)),
    uniformInteractiveSteps: bindGroup(uniform(init.interactiveSteps)),
    uniformSettledSteps: bindGroup(uniform(init.settledSteps)),
    uniformInteractiveEpsilon: bindGroup(uniform(init.interactiveEpsilon)),
    uniformSettledEpsilon: bindGroup(uniform(init.settledEpsilon)),
    uniformSlicerEnabled: bindGroup(uniform(init.slicerEnabled ? 1.0 : 0.0)),
    uniformSlicerOffset: bindGroup(uniform(init.slicerOffset)),
    uniformSlicerAxis: bindGroup(intUniform(Math.floor(init.slicerAxis))),
    uniformParameters: bindGroup(
      uniform(
        new THREE.Vector4(init.param0, init.param1, init.param2, init.param3),
      ),
    ),
    uniformBaseColor: bindGroup(uniform(new THREE.Color(init.baseColor || '#ffffff'))),
    uniformAccentColor: bindGroup(uniform(new THREE.Color(init.accentColor || '#ffffff'))),
    uniformLightMain: bindGroup(
      uniform(
        new THREE.Vector4(
          cfg.lighting.keyDir[0],
          cfg.lighting.keyDir[1],
          cfg.lighting.keyDir[2],
          cfg.lighting.keyIntensity,
        ),
      ),
    ),
    uniformLightFill: bindGroup(
      uniform(
        new THREE.Vector4(
          cfg.lighting.fillIntensity,
          cfg.lighting.ambient,
          cfg.lighting.specPower,
          cfg.lighting.specStrength,
        ),
      ),
    ),
    uniformColorOpts: bindGroup(
      uniform(
        new THREE.Vector4(
          cfg.material.exposure,
          cfg.lighting.rimStrength,
          cfg.material.variationMix,
          cfg.material.trapBias,
        ),
      ),
    ),
    uniformAtmosphere: bindGroup(
      uniform(
        new THREE.Vector4(
          cfg.atmosphere.fogDensity,
          cfg.atmosphere.fogStart,
          cfg.atmosphere.fogScaleExp,
          cfg.atmosphere.aoStrength,
        ),
      ),
    ),
    uniformFogColor: bindGroup(uniform(new THREE.Color(cfg.atmosphere.fogColor || '#000000'))),
    uniformSkyColor: bindGroup(uniform(new THREE.Color(cfg.atmosphere.skyColor || '#000000'))),
    uniformRenderFlags: bindGroup(intUniform(encodeRenderFlags(cfg))),
  };
}

/**
 * Writes all per-frame/per-capture values into the shared 34-uniform TSL map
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
      if (renderConfigEquals(input.renderConfig, DEFAULT_RENDER_CONFIG)) {
        cfgSig = '';
      } else {
        const diff = diffRenderConfig(input.renderConfig);
        // Exclude reserved/unwired `material.paletteMode` so it never triggers accumulation resets.
        if (diff.material && 'paletteMode' in diff.material) {
          const { paletteMode: _reservedPaletteMode, ...wiredMaterial } = diff.material;
          void _reservedPaletteMode;
          const nextDiff = { ...diff };
          if (Object.keys(wiredMaterial).length > 0) {
            nextDiff.material = wiredMaterial;
          } else {
            delete nextDiff.material;
          }
          cfgSig = Object.keys(nextDiff).length > 0 ? JSON.stringify(nextDiff) : '';
        } else {
          cfgSig = JSON.stringify(diff);
        }
      }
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

/**
 * Binds `screenCoordinate`-derived `vUv` and all 34 shared TSL uniforms onto a
 * `wgslFn` raymarching entrypoint (matching top-left UV orientation `vUv.y = 1 - y/H`).
 */
export function buildFractalColorNode(
  shaderFn: typeof renderFractalDf64,
  u: FractalUniformMap,
) {
  const sc = screenCoordinate as any;
  let fragUv: any;
  if (sc && typeof sc?.x?.div === 'function' && typeof vec2 === 'function') {
    const safeRes = max(u.uniformResolution, vec2(1.0, 1.0)) as any;
    fragUv = vec2(sc.x.div(safeRes.x), float(1.0).sub(sc.y.div(safeRes.y)));
  } else {
    fragUv = uv();
  }
  return shaderFn({
    vUv: fragUv,
    uniformResolution: u.uniformResolution,
    uniformType: u.uniformType,
    uniformOriginHi: u.uniformOriginHi,
    uniformOriginLo: u.uniformOriginLo,
    uniformOriginSub: u.uniformOriginSub,
    uniformWorldScale: u.uniformWorldScale,
    uniformLog2Zoom: u.uniformLog2Zoom,
    uniformRotation: u.uniformRotation,
    uniformZeroGuard: u.uniformZeroGuard,
    uniformPrecisionMode: u.uniformPrecisionMode,
    uniformJitter: u.uniformJitter,
    uniformSampleIndex: u.uniformSampleIndex,
    uniformInteracting: u.uniformInteracting,
    uniformInteractionType: u.uniformInteractionType,
    uniformAdaptiveIterations: u.uniformAdaptiveIterations,
    uniformAdaptiveSettledIterations: u.uniformAdaptiveSettledIterations,
    uniformSettleTime: u.uniformSettleTime,
    uniformInteractiveSteps: u.uniformInteractiveSteps,
    uniformSettledSteps: u.uniformSettledSteps,
    uniformInteractiveEpsilon: u.uniformInteractiveEpsilon,
    uniformSettledEpsilon: u.uniformSettledEpsilon,
    uniformSlicerEnabled: u.uniformSlicerEnabled,
    uniformSlicerOffset: u.uniformSlicerOffset,
    uniformSlicerAxis: u.uniformSlicerAxis,
    uniformParameters: u.uniformParameters,
    uniformBaseColor: u.uniformBaseColor,
    uniformAccentColor: u.uniformAccentColor,
    uniformLightMain: u.uniformLightMain,
    uniformLightFill: u.uniformLightFill,
    uniformColorOpts: u.uniformColorOpts,
    uniformAtmosphere: u.uniformAtmosphere,
    uniformFogColor: u.uniformFogColor,
    uniformSkyColor: u.uniformSkyColor,
    uniformRenderFlags: u.uniformRenderFlags,
  });
}

function applyDisplayOutput(linearHdrColor: any): any {
  const rgb = linearHdrColor?.rgb ?? linearHdrColor;
  const toneMapped =
    typeof acesFilmicToneMapping === 'function'
      ? acesFilmicToneMapping(rgb, float(1.0))
      : rgb;
  const displayVec4 = vec4(toneMapped, 1.0);
  return typeof workingToColorSpace === 'function'
    ? workingToColorSpace(displayVec4, THREE.SRGBColorSpace)
    : displayVec4;
}

/**
 * Builds the direct-to-screen interactive `NodeMaterial` with fullscreen triangle
 * geometry and inline ACES Filmic + sRGB display output (single GPU pass).
 */
export function createInteractiveMaterial(
  shaderFn: typeof renderFractalDf64,
  u: FractalUniformMap,
): NodeMaterial {
  const mat = new NodeMaterial();
  const vertexNode = createFullscreenTriangleVertexNode();
  if (vertexNode) mat.vertexNode = vertexNode;
  mat.fragmentNode = applyDisplayOutput(buildFractalColorNode(shaderFn, u)) as any;
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}

/**
 * Builds the ping-pong progressive accumulation `NodeMaterial` (linear HDR output).
 * Uses `select()` around `historyTexNode` and running mean `1 / (sampleIndex + 1)`
 * so Three.js TSL never duplicates the raymarching shader body across branches.
 */
export function createAccumMaterial(
  shaderFn: typeof renderFractalDf64,
  u: FractalUniformMap,
  historyTexNode: unknown,
): NodeMaterial {
  const mat = new NodeMaterial();
  const vertexNode = createFullscreenTriangleVertexNode();
  if (vertexNode) mat.vertexNode = vertexNode;
  const sampleColor = buildFractalColorNode(shaderFn, u) as any;
  const isFirstSample = equal(u.uniformSampleIndex, int(0));
  const prevColor = select(isFirstSample, vec4(0.0, 0.0, 0.0, 0.0), historyTexNode as any);
  const sampleWeight = select(
    isFirstSample,
    float(1.0),
    float(1.0).div(max(float(1.0), float(u.uniformSampleIndex).add(1.0))),
  );
  mat.fragmentNode = mix(prevColor, sampleColor, sampleWeight) as any;
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}

/**
 * Builds the true single-pass screen blit `NodeMaterial` reading linear HDR pixels
 * via `textureLoad(blitTexNode, ivec2(screenCoordinate))` and applying ACES Filmic
 * + sRGB transfer inline without allocating a hidden `frameBufferTarget`.
 */
export function createBlitMaterial(blitTexNode: unknown): NodeMaterial {
  const mat = new NodeMaterial();
  const vertexNode = createFullscreenTriangleVertexNode();
  if (vertexNode) mat.vertexNode = vertexNode;
  mat.fragmentNode = applyDisplayOutput(blitTexNode) as any;
  mat.blending = THREE.NoBlending;
  mat.depthTest = false;
  mat.depthWrite = false;
  return mat;
}
