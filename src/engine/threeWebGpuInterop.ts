/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import type { RenderTarget, WebGPURenderer } from 'three/webgpu';

/**
 * Centralized Three.js `WebGPURenderer` internal interop helpers.
 *
 * Isolates private/undocumented Three.js WebGPU properties (`_animation`,
 * `_initialized`, `_isDeviceLost`, `_nodes.nodeFrame`, `_getFrameBufferTarget`,
 * `backend.isWebGLBackend`, `backend.device`, `backend.adapter`,
 * `initRenderTarget`, `setDrawingBufferSize`, `compileAsync`) in one audited
 * module shared by `FractalRenderSession`, `screenshot.ts`, and `gpuTier.ts`.
 */

type RendererLike = {
  _animation?: { stop?: () => void; dispose?: () => void };
  _initialized?: boolean;
  _isDeviceLost?: boolean;
  _nodes?: { nodeFrame?: { update?: () => void } };
  _getFrameBufferTarget?: () => RenderTarget | null;
  depth?: boolean;
  info?: { autoReset?: boolean; reset?: () => void };
  hasFeature?: (feature: string) => boolean;
  initRenderTarget?: (rt: RenderTarget) => void;
  setDrawingBufferSize?: (width: number, height: number, dpr: number) => void;
  compileAsync?: (scene: THREE.Scene, camera: THREE.Camera) => Promise<unknown>;
  dispose?: () => void;
  backend?: {
    isWebGLBackend?: boolean;
    adapter?: any;
    adapterInfo?: any;
    device?: any;
    dispose?: () => void;
  };
};

/** Stops Three.js's internal 60Hz animation RAF so rendering stays demand-driven. */
export function stopInternalAnimationLoop(renderer: unknown): void {
  (renderer as RendererLike | null | undefined)?._animation?.stop?.();
}

/** Returns `true` when `renderer` fell back to a WebGL backend instead of WebGPU. */
export function isWebGLBackend(renderer: unknown): boolean {
  return Boolean((renderer as RendererLike | null | undefined)?.backend?.isWebGLBackend);
}

/** Returns `true` when Three.js has flagged the renderer's GPU device as lost. */
export function isRendererDeviceLost(renderer: unknown): boolean {
  return Boolean((renderer as RendererLike | null | undefined)?._isDeviceLost);
}

/** Returns the underlying `GPUDevice` from an initialized `WebGPURenderer`, if any. */
export function getRendererDevice(renderer: unknown): any {
  return (renderer as RendererLike | null | undefined)?.backend?.device;
}

/** Returns the underlying `GPUAdapter` from an initialized `WebGPURenderer`, if any. */
export function getRendererAdapter(renderer: unknown): any {
  return (renderer as RendererLike | null | undefined)?.backend?.adapter;
}

/** Returns the `GPUAdapterInfo` exposed on `backend`, `device`, or `adapter`, if any. */
export function getRendererAdapterInfo(renderer: unknown): any {
  const r = renderer as RendererLike | null | undefined;
  return r?.backend?.device?.adapterInfo ?? r?.backend?.adapterInfo ?? r?.backend?.adapter?.info;
}

/** Returns the active `GPUQueue` from an initialized `WebGPURenderer`, if any. */
export function getRendererQueue(renderer: unknown): GPUQueue | undefined {
  return (renderer as RendererLike | null | undefined)?.backend?.device?.queue;
}

/** Checks a WebGPU device feature via `renderer.hasFeature` or `device.features.has`. */
export function hasRendererFeature(renderer: unknown, feature: string): boolean {
  const r = renderer as RendererLike | null | undefined;
  if (typeof r?.hasFeature === 'function') {
    return Boolean(r.hasFeature(feature));
  }
  const device = r?.backend?.device;
  return typeof device?.features?.has === 'function' ? Boolean(device.features.has(feature)) : false;
}

/** Advances Three.js's internal TSL `nodeFrame` before a manual `renderer.render`. */
export function updateRendererNodeFrame(renderer: unknown): void {
  (renderer as RendererLike | null | undefined)?._nodes?.nodeFrame?.update?.();
}

/** Resets Three.js render info counters when `info.autoReset` is enabled. */
export function resetRendererInfo(renderer: unknown): void {
  const r = renderer as RendererLike | null | undefined;
  if (r?.info?.autoReset) {
    r.info.reset?.();
  }
}

/** Returns Three.js's internal framebuffer render target used for tone-mapped screen pre-warms. */
export function getFrameBufferTarget(renderer: unknown): RenderTarget | null {
  return (renderer as RendererLike | null | undefined)?._getFrameBufferTarget?.() ?? null;
}

/**
 * Resolves the screen compile target for `compileAsync`: returns `_getFrameBufferTarget()`
 * when tone mapping or non-linear output color space is active, otherwise `null`.
 */
export function getScreenCompileTarget(renderer: WebGPURenderer): RenderTarget | null {
  renderer.setRenderTarget?.(null);
  return renderer.toneMapping !== THREE.NoToneMapping ||
    renderer.outputColorSpace !== THREE.LinearSRGBColorSpace
    ? getFrameBufferTarget(renderer)
    : null;
}

/** Eagerly allocates GPU backing textures for an offscreen `RenderTarget`. */
export function initRenderTargetSafe(renderer: unknown, rt: RenderTarget): void {
  (renderer as RendererLike | null | undefined)?.initRenderTarget?.(rt);
}

/** Returns `true` when `renderer.compileAsync` is available. */
export function hasCompileAsync(renderer: unknown): boolean {
  return typeof (renderer as RendererLike | null | undefined)?.compileAsync === 'function';
}

/** Compiles `scene` pipelines asynchronously via `renderer.compileAsync` if supported. */
export function compileSceneAsync(
  renderer: unknown,
  scene: THREE.Scene,
  camera: THREE.Camera,
): Promise<unknown> | undefined {
  const r = renderer as RendererLike | null | undefined;
  return typeof r?.compileAsync === 'function' ? r.compileAsync(scene, camera) : undefined;
}

/** Reads the internal `renderer.depth` toggle used during render-target pre-warms. */
export function getRendererDepthFlag(renderer: unknown): boolean | undefined {
  return (renderer as RendererLike | null | undefined)?.depth;
}

/** Sets the internal `renderer.depth` toggle when defined on `WebGPURenderer`. */
export function setRendererDepthFlag(renderer: unknown, depth: boolean): void {
  const r = renderer as RendererLike | null | undefined;
  if (r) r.depth = depth;
}

/**
 * Resizes the WebGPU drawing buffer using `setDrawingBufferSize(w, h, dpr)` when
 * supported, falling back to `setPixelRatio(dpr)` + `setSize(w, h, false)`.
 */
export function setDrawingBufferSizeFallback(
  renderer: WebGPURenderer,
  width: number,
  height: number,
  dpr: number,
  prevDpr?: number,
): void {
  const r = renderer as unknown as RendererLike;
  if (typeof r.setDrawingBufferSize === 'function') {
    r.setDrawingBufferSize(width, height, dpr);
    return;
  }
  if (prevDpr !== dpr) {
    renderer.setPixelRatio(dpr);
  }
  renderer.setSize(width, height, false);
}

/**
 * Safely disposes a `WebGPURenderer` even if `renderer.init()` rejected before
 * `_initialized` became `true` (avoiding Three.js's null-backend throw).
 */
export function safeDisposeRenderer(renderer: unknown): void {
  if (!renderer) return;
  const r = renderer as RendererLike;
  if (r._initialized !== false) {
    r.dispose?.();
  } else {
    r._animation?.dispose?.();
    r.backend?.dispose?.();
  }
}
