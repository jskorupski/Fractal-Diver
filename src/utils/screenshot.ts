/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  WebGPURenderer,
  MeshBasicNodeMaterial,
  RenderTarget,
} from 'three/webgpu';
import {
  uniform,
  uv,
  int,
  float,
  vec4,
  ivec2,
  screenCoordinate,
  textureLoad,
  select,
  equal,
  mix,
  max,
} from 'three/tsl';
import { renderFractalDf64, renderFractalF32 } from '../shaders/fractalEngine';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type Vec3Tuple,
  computePrecisionMode,
  legacyToCamera,
  splitVec3To3Limbs,
} from './cpuFractalDE';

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
}

const TARGET_TILE_PIXELS = 400_000;
const TARGET_DF64_TILE_PIXELS = 80_000;
const WALLPAPER_SAMPLES = 4;
const STRIP_SYNC_INTERVAL = 5;

function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f = f / base;
    r = r + f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

function intUniform(value: number) {
  return uniform(value, 'int' as any) as any;
}

function positiveFinite(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Renders and downloads an Ultra-HD JPEG wallpaper of the current fractal view.
 *
 * Creates an isolated offscreen `WebGPURenderer`, allocates ping-pong `HalfFloatType`
 * `RenderTarget`s, accumulates 4 Halton-jittered samples in horizontal scissor strips
 * (`~400k` px / yield every 5 strips in `f32`, or `~80k` px / yield every strip in `df64`
 * with `device.lost` guards), blits once to the tone-mapped `SRGBColorSpace` +
 * `ACESFilmicToneMapping` canvas, synchronously captures & bicubic-downsamples to native
 * resolution (capped at `3840px`), and disposes all offscreen resources before `renderer.dispose()`.
 */
export const takeWallpaperScreenshot = async (props: WallpaperScreenshotProps) => {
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

  const renderCanvas = document.createElement('canvas');
  renderCanvas.width = renderWidth;
  renderCanvas.height = renderHeight;

  let finalCanvas: HTMLCanvasElement | null = null;
  let renderer: WebGPURenderer | null = null;
  let placeholderTex: THREE.DataTexture | null = null;
  let historyTexNode: ReturnType<typeof textureLoad> | null = null;
  let blitTexNode: ReturnType<typeof textureLoad> | null = null;
  let accumMat: MeshBasicNodeMaterial | null = null;
  let blitMat: MeshBasicNodeMaterial | null = null;
  let rts: [RenderTarget, RenderTarget] | null = null;
  let geometry: THREE.PlaneGeometry | null = null;
  let mesh: THREE.Mesh | null = null;
  let scene: THREE.Scene | null = null;
  let disposed = false;

  const disposeResources = () => {
    if (disposed) return;
    disposed = true;
    if (historyTexNode && placeholderTex) historyTexNode.value = placeholderTex;
    if (blitTexNode && placeholderTex) blitTexNode.value = placeholderTex;
    rts?.[0].dispose?.();
    rts?.[1].dispose?.();
    accumMat?.dispose?.();
    blitMat?.dispose?.();
    placeholderTex?.dispose?.();
    geometry?.dispose?.();
    if (scene && mesh) scene.remove(mesh);
    if (renderer) {
      if ((renderer as any)._initialized !== false) {
        renderer.dispose?.();
      } else {
        (renderer as any)._animation?.dispose?.();
        (renderer as any).backend?.dispose?.();
      }
    }
  };

  try {
    renderer = new WebGPURenderer({
      canvas: renderCanvas,
      antialias: false,
      alpha: false,
      depth: false,
    } as any);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setSize(renderWidth, renderHeight, false);
    await renderer.init();

    const rendererAny = renderer as any;
    rendererAny._animation?.stop?.();

    if (rendererAny.backend?.isWebGLBackend) {
      throw new Error('WebGPU is unavailable for offscreen wallpaper capture');
    }

    let deviceLost = false;
    const device = rendererAny.backend?.device;
    if (device?.lost) {
      device.lost.then(() => {
        deviceLost = true;
      });
    }
    const checkDeviceLost = () => {
      if (deviceLost || rendererAny._isDeviceLost) {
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

    placeholderTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    placeholderTex.minFilter = THREE.NearestFilter;
    placeholderTex.magFilter = THREE.NearestFilter;
    placeholderTex.colorSpace = THREE.LinearSRGBColorSpace;
    placeholderTex.needsUpdate = true;

    const uniforms = {
      uniformResolution: uniform(new THREE.Vector2(renderWidth, renderHeight)),
      uniformType: intUniform(Math.floor(props.fractalType)),
      uniformOriginHi: uniform(new THREE.Vector3(...limbs.hi)),
      uniformOriginLo: uniform(new THREE.Vector3(...limbs.lo)),
      uniformOriginSub: uniform(new THREE.Vector3(...limbs.sub)),
      uniformWorldScale: uniform(cam.focusDist / 5.0),
      uniformLog2Zoom: uniform(Math.log2(zoomVal)),
      uniformRotation: uniform(
        new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(cam.rotation)),
      ),
      uniformZeroGuard: uniform(0.0),
      uniformPrecisionMode: intUniform(precisionMode),
      uniformJitter: uniform(new THREE.Vector2(0, 0)),
      uniformSampleIndex: intUniform(0),
      uniformInteracting: uniform(0.0),
      uniformInteractionType: intUniform(0),
      uniformAdaptiveIterations: uniform(props.adaptiveSettledIterations),
      uniformAdaptiveSettledIterations: uniform(props.adaptiveSettledIterations),
      uniformSettleTime: uniform(1.0),
      uniformInteractiveSteps: uniform(props.interactiveSteps),
      uniformSettledSteps: uniform(props.settledSteps),
      uniformInteractiveEpsilon: uniform(props.interactiveEpsilon),
      uniformSettledEpsilon: uniform(props.settledEpsilon),
      uniformSlicerEnabled: uniform(props.slicerEnabled ? 1.0 : 0.0),
      uniformSlicerOffset: uniform(props.slicerOffset),
      uniformSlicerAxis: intUniform(Math.floor(props.slicerAxis)),
      uniformParameters: uniform(
        new THREE.Vector4(
          typeof props.focalLength === 'number' && Number.isFinite(props.focalLength) && props.focalLength > 0.1
            ? props.focalLength
            : props.parameters.qualityOffset,
          props.parameters.param1,
          props.parameters.param2,
          props.parameters.param3,
        ),
      ),
      uniformBaseColor: uniform(new THREE.Color(props.parameters.baseColor || '#ffffff')),
      uniformAccentColor: uniform(new THREE.Color(props.parameters.accentColor || '#ffffff')),
    };

    historyTexNode = textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate));
    blitTexNode = textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate));

    const shaderFn = precisionMode === 1 ? renderFractalDf64 : renderFractalF32;
    const rawSample = shaderFn({
      vUv: uv(),
      uniformResolution: uniforms.uniformResolution,
      uniformType: int(uniforms.uniformType),
      uniformOriginHi: uniforms.uniformOriginHi,
      uniformOriginLo: uniforms.uniformOriginLo,
      uniformOriginSub: uniforms.uniformOriginSub,
      uniformWorldScale: uniforms.uniformWorldScale,
      uniformLog2Zoom: uniforms.uniformLog2Zoom,
      uniformRotation: uniforms.uniformRotation,
      uniformZeroGuard: uniforms.uniformZeroGuard,
      uniformPrecisionMode: int(uniforms.uniformPrecisionMode),
      uniformJitter: uniforms.uniformJitter,
      uniformSampleIndex: int(uniforms.uniformSampleIndex),
      uniformInteracting: uniforms.uniformInteracting,
      uniformInteractionType: int(uniforms.uniformInteractionType),
      uniformAdaptiveIterations: uniforms.uniformAdaptiveIterations,
      uniformAdaptiveSettledIterations: uniforms.uniformAdaptiveSettledIterations,
      uniformSettleTime: uniforms.uniformSettleTime,
      uniformInteractiveSteps: uniforms.uniformInteractiveSteps,
      uniformSettledSteps: uniforms.uniformSettledSteps,
      uniformInteractiveEpsilon: uniforms.uniformInteractiveEpsilon,
      uniformSettledEpsilon: uniforms.uniformSettledEpsilon,
      uniformSlicerEnabled: uniforms.uniformSlicerEnabled,
      uniformSlicerOffset: uniforms.uniformSlicerOffset,
      uniformSlicerAxis: int(uniforms.uniformSlicerAxis),
      uniformParameters: uniforms.uniformParameters,
      uniformBaseColor: uniforms.uniformBaseColor,
      uniformAccentColor: uniforms.uniformAccentColor,
    }) as any;

    const sampleColor = rawSample;
    const isFirstSample = equal(uniforms.uniformSampleIndex, int(0));
    const prevColor = select(
      isFirstSample,
      vec4(0.0, 0.0, 0.0, 0.0),
      historyTexNode as any,
    );
    const sampleWeight = select(
      isFirstSample,
      float(1.0),
      float(1.0).div(max(float(1.0), float(uniforms.uniformSampleIndex).add(1.0))),
    );

    accumMat = new MeshBasicNodeMaterial();
    accumMat.colorNode = mix(prevColor, sampleColor, sampleWeight) as any;
    accumMat.blending = THREE.NoBlending;
    accumMat.depthTest = false;
    accumMat.depthWrite = false;

    blitMat = new MeshBasicNodeMaterial();
    blitMat.colorNode = blitTexNode as any;
    blitMat.blending = THREE.NoBlending;
    blitMat.depthTest = false;
    blitMat.depthWrite = false;

    const rtOptions = {
      type: THREE.HalfFloatType,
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
    rts = [
      new RenderTarget(renderWidth, renderHeight, rtOptions),
      new RenderTarget(renderWidth, renderHeight, rtOptions),
    ];

    rendererAny.initRenderTarget?.(rts[0]);
    rendererAny.initRenderTarget?.(rts[1]);

    geometry = new THREE.PlaneGeometry(2, 2);
    mesh = new THREE.Mesh(geometry, accumMat);
    scene = new THREE.Scene();
    scene.add(mesh);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);

    const targetTilePixels = precisionMode === 1 ? TARGET_DF64_TILE_PIXELS : TARGET_TILE_PIXELS;
    const syncInterval = precisionMode === 1 ? 1 : STRIP_SYNC_INTERVAL;
    const rowsPerTile = Math.max(1, Math.floor(targetTilePixels / renderWidth));
    const tileCount = Math.max(1, Math.min(renderHeight, Math.ceil(renderHeight / rowsPerTile)));
    const queue = rendererAny.backend?.device?.queue;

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
          const prevToneMapping: THREE.ToneMapping = renderer.toneMapping;
          const prevColorSpace: string = renderer.outputColorSpace;
          try {
            renderer.autoClear = false;
            renderer.toneMapping = THREE.NoToneMapping;
            renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
            renderer.setRenderTarget?.(writeRT);
            writeRT.scissor?.set(0, y0, renderWidth, tileH);
            renderer.setScissorTest?.(tileCount > 1);
            rendererAny._nodes?.nodeFrame?.update?.();
            renderer.render(scene, camera);
          } finally {
            renderer.setScissorTest?.(false);
            renderer.setRenderTarget?.(null);
            renderer.toneMapping = prevToneMapping;
            renderer.outputColorSpace = prevColorSpace;
            renderer.autoClear = prevAutoClear;
          }
        }

        if ((t + 1) % syncInterval === 0 || t === tileCount - 1) {
          if (typeof queue?.onSubmittedWorkDone === 'function') {
            await queue.onSubmittedWorkDone();
          }
          checkDeviceLost();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
    }

    checkDeviceLost();
    // Final single-pass blit onto tone-mapped SRGBColorSpace canvas, followed immediately by
    // synchronous 2D canvas readback in the same JS turn before WebGPU expires getCurrentTexture().
    blitTexNode.value = rts[lastWriteIdx].texture;
    mesh.material = blitMat;
    renderer.setScissorTest?.(false);
    renderer.setRenderTarget?.(null);
    renderer.autoClear = true;
    rendererAny._nodes?.nodeFrame?.update?.();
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
          disposeResources();

          if (!blob) {
            reject(new Error('Failed to create blob from HD canvas'));
            return;
          }
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `fractal-diver-wallpaper-${Date.now()}.jpg`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);

          resolve();
        },
        'image/jpeg',
        0.95,
      );
    });
  } finally {
    disposeResources();
  }
};
