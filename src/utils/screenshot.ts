/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  WebGPURenderer,
  NodeMaterial,
  RenderTarget,
} from 'three/webgpu';
import {
  ivec2,
  screenCoordinate,
  textureLoad,
} from 'three/tsl';
import {
  getRenderFractalDf64ForType,
  getRenderFractalF32ForType,
} from '../shaders/fractalEngine';
import {
  createAccumMaterial,
  createAccumRtOptions,
  createBlitMaterial,
  createFractalUniforms,
  createFullscreenTriangleGeometry,
  createPlaceholderTex,
  halton,
  writeFractalUniforms,
  type FractalUniformInit,
} from './fractalPipeline';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type Vec3Tuple,
  computePrecisionMode,
  legacyToCamera,
  splitVec3To3Limbs,
} from './cpuFractalDE';
import { canProbeHardwareFma, probeHardwareFma } from './gpuTier';
import { getWallpaperDimensions } from './wallpaperDimensions';
import type { RenderConfig } from '../renderConfig/types';
import {
  getRendererDevice,
  getRendererQueue,
  initRenderTargetSafe,
  isRendererDeviceLost,
  isWebGLBackend,
  resetRendererInfo,
  safeDisposeRenderer,
  stopInternalAnimationLoop,
  updateRendererNodeFrame,
} from '../engine/threeWebGpuInterop';

export interface DeferredWallpaperSave {
  blob: Blob;
  filename: string;
  url: string;
}

export interface WallpaperScreenshotProps {
  fractalType: number;
  cameraPosition?: Vec3Tuple;
  focusDist?: number;
  zoom?: number;
  offset?: THREE.Vector3;
  rotation: THREE.Quaternion;
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  adaptiveSettledIterations: number;
  settledSteps: number;
  interactiveSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  focalLength?: number;
  renderConfig?: RenderConfig;
  useFma?: boolean;
  /** Optional handler invoked on slow iOS WebKit exports where async `a.click()` loses user activation. */
  onDeferredSave?: (save: DeferredWallpaperSave) => void;
}

export const EXPORT_QUEUE_SYNC_TIMEOUT_MS = 15_000;
export const EXPORT_TO_BLOB_TIMEOUT_MS = 10_000;
export const IOS_ACTIVATION_WINDOW_MS = 1_000;

/** Returns true on iOS/iPadOS Safari/WebKit where async `a.click()` after long renders is suppressed. */
export function isLikelyIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (ua.includes('Macintosh') && (navigator.maxTouchPoints ?? 0) > 1)
  );
}

/** Triggers a download using a temporarily mounted anchor element. */
export function triggerAnchorDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  if (a.style) {
    a.style.display = 'none';
  }
  let appended = false;
  if (document.body?.appendChild) {
    document.body.appendChild(a);
    appended = true;
  }
  try {
    a.click();
  } finally {
    if (appended) {
      document.body?.removeChild?.(a);
    }
  }
}

async function awaitQueueWorkDone(
  queue: GPUQueue | undefined,
  timeoutMs: number = EXPORT_QUEUE_SYNC_TIMEOUT_MS,
): Promise<void> {
  if (typeof queue?.onSubmittedWorkDone !== 'function') return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.resolve(queue.onSubmittedWorkDone()),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('WebGPU queue sync timed out during wallpaper capture')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

const TARGET_TILE_PIXELS = 400_000;
const TARGET_DF64_TILE_PIXELS = 80_000;
const WALLPAPER_SAMPLES = 4;
const STRIP_SYNC_INTERVAL = 5;
const DF64_STRIP_SYNC_INTERVAL = 3;

export { getWallpaperDimensions };

/**
 * Renders and downloads a native-resolution JPEG wallpaper of the current fractal view.
 *
 * Creates an isolated offscreen `WebGPURenderer`, allocates ping-pong `HalfFloatType`
 * `RenderTarget`s, accumulates 4 Halton-jittered samples in horizontal scissor strips
 * (`~400k` px / yield every 5 strips in `f32`, or `~80k` px / yield every 3 strips in `df64`
 * with `device.lost` guards), blits in a single pass with inline ACES Filmic + sRGB
 * output, synchronously captures & bicubic-downsamples to native screen resolution
 * (capped at `3840px`), and disposes all offscreen resources cleanly.
 */
export const takeWallpaperScreenshot = async (props: WallpaperScreenshotProps) => {
  const startedAtMs =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  const baseDims = getWallpaperDimensions();
  let finalWidth = baseDims.finalWidth;
  let finalHeight = baseDims.finalHeight;
  let renderWidth = baseDims.renderWidth;
  let renderHeight = baseDims.renderHeight;

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = renderWidth;
  renderCanvas.height = renderHeight;

  let finalCanvas: HTMLCanvasElement | null = null;
  let renderer: WebGPURenderer | null = null;
  let placeholderTex: THREE.DataTexture | null = null;
  let historyTexNode: ReturnType<typeof textureLoad> | null = null;
  let blitTexNode: ReturnType<typeof textureLoad> | null = null;
  let accumMat: NodeMaterial | null = null;
  let blitMat: NodeMaterial | null = null;
  let rts: [RenderTarget, RenderTarget] | null = null;
  let geometry: THREE.BufferGeometry | null = null;
  let mesh: THREE.Mesh | null = null;
  let scene: THREE.Scene | null = null;
  let yieldChannel: MessageChannel | null = null;
  let disposed = false;
  let disposeTask: Promise<void> | null = null;

  const yieldToMain = (): Promise<void> => {
    if (typeof MessageChannel !== 'undefined') {
      if (!yieldChannel) {
        yieldChannel = new MessageChannel();
      }
      const ch = yieldChannel;
      return new Promise<void>((resolve) => {
        ch.port1.onmessage = () => {
          ch.port1.onmessage = null;
          resolve();
        };
        ch.port2.postMessage(null);
      });
    }
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  const disposeResources = (): Promise<void> | null => {
    if (disposed) return disposeTask;
    disposed = true;
    if (yieldChannel) {
      yieldChannel.port1.onmessage = null;
      yieldChannel.port1.close?.();
      yieldChannel.port2.close?.();
      yieldChannel = null;
    }
    if (historyTexNode && placeholderTex) historyTexNode.value = placeholderTex;
    if (blitTexNode && placeholderTex) blitTexNode.value = placeholderTex;
    rts?.[0].dispose?.();
    rts?.[1].dispose?.();
    const releaseCanvases = () => {
      if (finalCanvas) {
        finalCanvas.width = 0;
        finalCanvas.height = 0;
        finalCanvas = null;
      }
      renderCanvas.width = 0;
      renderCanvas.height = 0;
    };
    const finishTeardown = () => {
      accumMat?.dispose?.();
      blitMat?.dispose?.();
      placeholderTex?.dispose?.();
      geometry?.dispose?.();
      if (scene && mesh) scene.remove(mesh);
      releaseCanvases();
    };
    const disposePromise = safeDisposeRenderer(renderer);
    if (disposePromise) {
      disposeTask = disposePromise.finally(finishTeardown);
      return disposeTask;
    }
    finishTeardown();
    return null;
  };

  try {
    renderer = new WebGPURenderer({
      canvas: renderCanvas,
      antialias: false,
      alpha: false,
      depth: false,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setSize(renderWidth, renderHeight, false);
    await renderer.init();

    stopInternalAnimationLoop(renderer);

    if (isWebGLBackend(renderer)) {
      throw new Error('WebGPU is unavailable for offscreen wallpaper capture');
    }

    let deviceLost = false;
    const device = getRendererDevice(renderer);
    const maxTexDim = device?.limits?.maxTextureDimension2D;
    if (typeof maxTexDim === 'number' && Number.isFinite(maxTexDim) && maxTexDim > 0) {
      const maxEdge = Math.max(renderWidth, renderHeight);
      if (maxEdge > maxTexDim) {
        const texScale = maxTexDim / maxEdge;
        renderWidth = Math.max(1, Math.floor(renderWidth * texScale));
        renderHeight = Math.max(1, Math.floor(renderHeight * texScale));
        finalWidth = Math.max(1, Math.min(finalWidth, renderWidth));
        finalHeight = Math.max(1, Math.min(finalHeight, renderHeight));
        renderCanvas.width = renderWidth;
        renderCanvas.height = renderHeight;
        renderer.setSize(renderWidth, renderHeight, false);
      }
    }
    if (device?.lost) {
      device.lost.then(() => {
        deviceLost = true;
      });
    }
    const checkDeviceLost = () => {
      if (deviceLost || isRendererDeviceLost(renderer)) {
        throw new Error('WebGPU device lost during wallpaper capture');
      }
    };

    const unitRot = props.rotation.clone().normalize();
    const hasValidCameraPos =
      Array.isArray(props.cameraPosition) &&
      props.cameraPosition.length === 3 &&
      props.cameraPosition.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
      typeof props.focusDist === 'number' &&
      Number.isFinite(props.focusDist);
    const cam = hasValidCameraPos
      ? {
          position: [
            props.cameraPosition![0],
            props.cameraPosition![1],
            props.cameraPosition![2],
          ] as Vec3Tuple,
          focusDist: Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, props.focusDist!)),
          rotation: unitRot,
        }
      : legacyToCamera({
          zoom: props.zoom ?? 1.0,
          offset: props.offset ?? new THREE.Vector3(0, 0, 0),
          rotation: unitRot,
        });

    const zoomVal = 5.0 / cam.focusDist;
    const limbs = splitVec3To3Limbs(cam.position);
    const precisionMode = computePrecisionMode(cam.position, zoomVal, 0);

    placeholderTex = createPlaceholderTex();

    const uniformPayload: FractalUniformInit = {
      width: renderWidth,
      height: renderHeight,
      fractalType: props.fractalType,
      hi: limbs.hi,
      lo: limbs.lo,
      sub: limbs.sub,
      worldScale: cam.focusDist / 5.0,
      log2Zoom: Math.log2(zoomVal),
      rotation: cam.rotation,
      precisionMode,
      interacting: 0.0,
      interactionType: 0,
      adaptiveIterations: props.adaptiveSettledIterations,
      adaptiveSettledIterations: props.adaptiveSettledIterations,
      settleTime: 1.0,
      interactiveSteps: props.interactiveSteps,
      settledSteps: props.settledSteps,
      interactiveEpsilon: props.interactiveEpsilon,
      settledEpsilon: props.settledEpsilon,
      slicerEnabled: props.slicerEnabled,
      slicerOffset: props.slicerOffset,
      slicerAxis: props.slicerAxis,
      param0:
        typeof props.focalLength === 'number' && Number.isFinite(props.focalLength) && props.focalLength > 0.1
          ? props.focalLength
          : props.parameters.qualityOffset,
      param1: props.parameters.param1,
      param2: props.parameters.param2,
      param3: props.parameters.param3,
      baseColor: props.parameters.baseColor,
      accentColor: props.parameters.accentColor,
      renderConfig: props.renderConfig,
    };

    const uniforms = createFractalUniforms(uniformPayload);
    writeFractalUniforms(uniforms, uniformPayload);

    historyTexNode = textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate));
    (historyTexNode as any).mergeable = false;
    blitTexNode = textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate));
    (blitTexNode as any).mergeable = false;

    const useFma =
      precisionMode === 1
        ? props.useFma !== undefined
          ? props.useFma
          : canProbeHardwareFma(device)
            ? await probeHardwareFma(device)
            : false
        : false;
    checkDeviceLost();
    const shaderFn =
      precisionMode === 1
        ? getRenderFractalDf64ForType(props.fractalType, useFma)
        : getRenderFractalF32ForType(props.fractalType);

    accumMat = createAccumMaterial(shaderFn, uniforms, historyTexNode);
    blitMat = createBlitMaterial(blitTexNode);

    const rtOptions = createAccumRtOptions(false);
    rts = [
      new RenderTarget(renderWidth, renderHeight, rtOptions),
      new RenderTarget(renderWidth, renderHeight, rtOptions),
    ];

    initRenderTargetSafe(renderer, rts[0]);
    initRenderTargetSafe(renderer, rts[1]);

    geometry = createFullscreenTriangleGeometry();
    mesh = new THREE.Mesh(geometry, accumMat);
    mesh.frustumCulled = false;
    scene = new THREE.Scene();
    scene.add(mesh);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);

    const targetTilePixels = precisionMode === 1 ? TARGET_DF64_TILE_PIXELS : TARGET_TILE_PIXELS;
    const syncInterval = precisionMode === 1 ? DF64_STRIP_SYNC_INTERVAL : STRIP_SYNC_INTERVAL;
    const rowsPerTile = Math.max(1, Math.floor(targetTilePixels / renderWidth));
    const tileCount = Math.max(1, Math.min(renderHeight, Math.ceil(renderHeight / rowsPerTile)));
    const queue = getRendererQueue(renderer);

    let lastWriteIdx: 0 | 1 = 0;
    for (let s = 0; s < WALLPAPER_SAMPLES; s++) {
      const writeIdx: 0 | 1 = (s % 2) as 0 | 1;
      const readIdx: 0 | 1 = writeIdx === 0 ? 1 : 0;
      const writeRT = rts[writeIdx];
      const readRT = rts[readIdx];
      lastWriteIdx = writeIdx;

      uniforms.uniformSampleIndex.value = s;
      uniforms.uniformJitter.value.set(
        s === 0 ? 0 : halton(s, 2) - 0.5,
        s === 0 ? 0 : halton(s, 3) - 0.5,
      );
      historyTexNode.value = readRT.texture;
      mesh.material = accumMat;

      for (let t = 0; t < tileCount; t++) {
        checkDeviceLost();
        const y0 = Math.floor((t * renderHeight) / tileCount);
        const y1 = Math.floor(((t + 1) * renderHeight) / tileCount);
        const tileH = y1 - y0;
        if (tileH > 0) {
          const prevAutoClear = renderer.autoClear;
          try {
            renderer.autoClear = false;
            renderer.setRenderTarget?.(writeRT);
            writeRT.scissor?.set(0, y0, renderWidth, tileH);
            writeRT.scissorTest = tileCount > 1;
            resetRendererInfo(renderer);
            updateRendererNodeFrame(renderer);
            renderer.render(scene, camera);
          } finally {
            writeRT.scissorTest = false;
            writeRT.scissor?.set(0, 0, renderWidth, renderHeight);
            renderer.setRenderTarget?.(null);
            renderer.autoClear = prevAutoClear;
          }
        }

        if ((t + 1) % syncInterval === 0 || t === tileCount - 1) {
          await awaitQueueWorkDone(queue);
          checkDeviceLost();
          await yieldToMain();
        }
      }
    }

    checkDeviceLost();
    // Final single-pass blit (inline ACES + sRGB) onto LinearSRGBColorSpace canvas, followed
    // immediately by synchronous 2D canvas readback in the same JS turn before WebGPU expires getCurrentTexture().
    blitTexNode.value = rts[lastWriteIdx].texture;
    mesh.material = blitMat;
    renderer.setRenderTarget?.(null);
    renderer.autoClear = true;
    resetRendererInfo(renderer);
    updateRendererNodeFrame(renderer);
    renderer.render(scene, camera);

    finalCanvas = document.createElement('canvas');
    finalCanvas.width = finalWidth;
    finalCanvas.height = finalHeight;
    const ctx = finalCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to acquire 2D canvas context for wallpaper export');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(renderCanvas, 0, 0, finalWidth, finalHeight);

    const blob = await new Promise<Blob>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Timed out encoding wallpaper image'));
      }, EXPORT_TO_BLOB_TIMEOUT_MS);

      try {
        finalCanvas!.toBlob(
          (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (!result) {
              reject(new Error('Failed to create blob from HD canvas'));
              return;
            }
            resolve(result);
          },
          'image/jpeg',
          0.95,
        );
      } catch (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    const filename = `fractal-diver-wallpaper-${Date.now()}.jpg`;
    const url = URL.createObjectURL(blob);
    const nowMs =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const shouldDeferForIos =
      Boolean(props.onDeferredSave) &&
      isLikelyIosWebKit() &&
      nowMs - startedAtMs > IOS_ACTIVATION_WINDOW_MS;

    if (shouldDeferForIos) {
      props.onDeferredSave!({ blob, filename, url });
    } else {
      triggerAnchorDownload(url, filename);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  } finally {
    const pending = disposeResources();
    if (pending) {
      await pending;
    }
  }
};
