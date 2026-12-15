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
}

const TARGET_TILE_PIXELS = 400_000;
const TARGET_DF64_TILE_PIXELS = 80_000;
const WALLPAPER_SAMPLES = 4;
const STRIP_SYNC_INTERVAL = 5;
const DF64_STRIP_SYNC_INTERVAL = 3;

function positiveFinite(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Computes the offscreen render and output dimensions for a native-resolution wallpaper capture:
 * matches the display's physical screen pixels (`screen * devicePixelRatio`), supersamples `2×` on
 * `1×`-DPR screens, and caps the longest edge at `3840px`.
 */
export function getWallpaperDimensions(): {
  finalWidth: number;
  finalHeight: number;
  renderWidth: number;
  renderHeight: number;
} {
  const safeDpr = positiveFinite(window.devicePixelRatio, 1);
  const rawScreenW = positiveFinite(window.screen?.width, positiveFinite(window.innerWidth, 1920));
  const rawScreenH = positiveFinite(window.screen?.height, positiveFinite(window.innerHeight, 1080));
  const nativeWidth = rawScreenW * safeDpr;
  const nativeHeight = rawScreenH * safeDpr;
  const maxDimension = Math.max(nativeWidth, nativeHeight);

  let scale = safeDpr >= 2 ? 1 : 2;
  if (maxDimension * scale > 3840) {
    scale = 3840 / maxDimension;
  }

  const finalWidth = Math.max(1, Math.round(Math.min(nativeWidth, nativeWidth * scale)));
  const finalHeight = Math.max(1, Math.round(Math.min(nativeHeight, nativeHeight * scale)));
  const renderWidth = Math.max(1, Math.round(nativeWidth * scale));
  const renderHeight = Math.max(1, Math.round(nativeHeight * scale));
  return { finalWidth, finalHeight, renderWidth, renderHeight };
}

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
  const { finalWidth, finalHeight, renderWidth, renderHeight } = getWallpaperDimensions();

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
    const finishTeardown = () => {
      accumMat?.dispose?.();
      blitMat?.dispose?.();
      placeholderTex?.dispose?.();
      geometry?.dispose?.();
      if (scene && mesh) scene.remove(mesh);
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
          if (typeof queue?.onSubmittedWorkDone === 'function') {
            await queue.onSubmittedWorkDone();
          }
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

    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(renderCanvas, 0, 0, finalWidth, finalHeight);
    }

    return await new Promise<void>((resolve, reject) => {
      (ctx ? finalCanvas! : renderCanvas).toBlob(
        (blob) => {
          const pending = disposeResources();

          if (!blob) {
            const fail = () => reject(new Error('Failed to create blob from HD canvas'));
            if (pending) {
              void pending.then(fail, fail);
            } else {
              fail();
            }
            return;
          }
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `fractal-diver-wallpaper-${Date.now()}.jpg`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);

          if (pending) {
            void pending.then(
              () => resolve(),
              () => resolve(),
            );
          } else {
            resolve();
          }
        },
        'image/jpeg',
        0.95,
      );
    });
  } finally {
    const pending = disposeResources();
    if (pending) {
      await pending;
    }
  }
};
