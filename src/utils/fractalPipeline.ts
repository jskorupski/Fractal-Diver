/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, uv, int, float, vec4, select, equal, mix, max } from 'three/tsl';
import type { renderFractalDf64 } from '../shaders/fractalEngine';

/**
 * Shared Three.js TSL uniform bindings, node materials, ping-pong render-target
 * options, and Halton sub-pixel sampling helpers shared by both live rendering
 * (`FractalCanvas.tsx`) and offscreen 4K wallpaper capture (`screenshot.ts`).
 */

/** Full 28-uniform contract consumed by `renderFractal*` WGSL entrypoints. */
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

export interface FractalUniformInit {
  width: number;
  height: number;
  fractalType: number;
  hi: [number, number, number];
  lo: [number, number, number];
  sub: [number, number, number];
  worldScale: number;
  log2Zoom: number;
  rotation: THREE.Quaternion;
  precisionMode: number;
  interacting: number;
  interactionType: number;
  adaptiveIterations: number;
  adaptiveSettledIterations: number;
  settleTime: number;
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
}

/**
 * Allocates the complete 28-uniform TSL map matching `fractalEngine.ts`'s WGSL
 * parameter contract, including 3-limb `float64` eye origin and `uniformZeroGuard = 0.0`.
 */
export function createFractalUniforms(init: FractalUniformInit): FractalUniformMap {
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
    uniformJitter: uniform(new THREE.Vector2(0, 0)),
    uniformSampleIndex: intUniform(0),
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
  };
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

/** Binds all 28 shared TSL uniforms onto a `wgslFn` raymarching entrypoint. */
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
