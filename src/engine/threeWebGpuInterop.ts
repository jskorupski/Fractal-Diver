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
 * `_initialized`, `_isDeviceLost`, `_nodes.nodeFrame`,
 * `backend.isWebGLBackend`, `backend.device`, `backend.adapter`) alongside
 * `WebGPURenderer` lifecycle/resize guards in one audited module shared by
 * `FractalRenderSession`, `screenshot.ts`, and `gpuTier.ts`.
 */

type RendererLike = {
  _animation?: { start?: () => void; stop?: () => void; dispose?: () => void };
  initialized?: boolean;
  _initialized?: boolean;
  _isDeviceLost?: boolean;
  _nodes?: { nodeFrame?: { update?: () => void; frameId?: number } };
  info?: { autoReset?: boolean; frame?: number; reset?: () => void };
  hasFeature?: (feature: string) => boolean;
  initRenderTarget?: (rt: RenderTarget) => void;
  setDrawingBufferSize?: (width: number, height: number, dpr: number) => void;
  compileAsync?: (scene: THREE.Scene, camera: THREE.Camera) => Promise<unknown>;
  dispose?: () => Promise<void> | void;
  backend?: {
    isWebGLBackend?: boolean;
    adapter?: any;
    adapterInfo?: any;
    device?: any;
    dispose?: () => Promise<void> | void;
  };
};

/**
 * Stops Three.js's internal 60Hz animation RAF and neutralizes `start()` so
 * `renderer.render()` in Three.js >= 0.187 does not restart the idle loop.
 */
export function stopInternalAnimationLoop(renderer: unknown): void {
  const anim = (renderer as RendererLike | null | undefined)?._animation;
  if (!anim) return;
  anim.stop?.();
  anim.start = () => {};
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
  const isInit = r ? (r.initialized !== undefined ? r.initialized : r._initialized !== false) : false;
  if (isInit && typeof r?.hasFeature === 'function') {
    return Boolean(r.hasFeature(feature));
  }
  const device = r?.backend?.device;
  return typeof device?.features?.has === 'function' ? Boolean(device.features.has(feature)) : false;
}

/**
 * Advances Three.js's internal TSL `nodeFrame` and syncs `info.frame` before a
 * manual `renderer.render()` when `_animation` is stopped.
 */
export function updateRendererNodeFrame(renderer: unknown): void {
  const r = renderer as RendererLike | null | undefined;
  const nodeFrame = r?._nodes?.nodeFrame;
  nodeFrame?.update?.();
  if (r?.info && typeof nodeFrame?.frameId === 'number') {
    r.info.frame = nodeFrame.frameId;
  }
}

/** Resets Three.js render info counters when `info.autoReset` is enabled. */
export function resetRendererInfo(renderer: unknown): void {
  const r = renderer as RendererLike | null | undefined;
  if (r?.info?.autoReset) {
    r.info.reset?.();
  }
}

/** Eagerly allocates GPU backing textures for an offscreen `RenderTarget`. */
export function initRenderTargetSafe(renderer: unknown, rt: RenderTarget): void {
  const r = renderer as RendererLike | null | undefined;
  const isInit = r ? (r.initialized !== undefined ? r.initialized : r._initialized !== false) : false;
  if (isInit) {
    r?.initRenderTarget?.(rt);
  }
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
 * `_initialized` became `true` (avoiding Three.js's null-backend throw) and
 * captures async disposal Promises returned by Three.js >= 0.187.
 */
export function safeDisposeRenderer(renderer: unknown): Promise<void> | undefined {
  if (!renderer) return undefined;
  const r = renderer as RendererLike;
  const isInit = r.initialized !== undefined ? r.initialized : r._initialized !== false;
  if (isInit) {
    try {
      const res = r.dispose?.();
      if (res && typeof (res as Promise<unknown>).then === 'function') {
        return (res as Promise<unknown>).then(
          () => {},
          () => {},
        );
      }
    } catch {
      // Ignore teardown errors
    }
    return undefined;
  }

  try {
    r._animation?.dispose?.();
  } catch {
    // Ignore animation teardown errors
  }
  try {
    const res = r.backend?.dispose?.();
    if (res && typeof (res as Promise<unknown>).then === 'function') {
      return (res as Promise<unknown>).then(
        () => {},
        () => {},
      );
    }
  } catch {
    // Ignore uninitialized backend teardown errors (e.g. WebGLBackend with renderer === null)
  }
  return undefined;
}
