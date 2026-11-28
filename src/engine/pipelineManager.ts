/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  RenderTarget,
  type WebGPURenderer,
} from 'three/webgpu';
import { ivec2, screenCoordinate, textureLoad } from 'three/tsl';
import { getRenderFractalDf64, renderFractalF32 } from '../shaders/fractalEngine';
import {
  buildFractalColorNode,
  createAccumMaterial,
  createAccumRtOptions,
  createBlitMaterial,
  createFractalUniforms,
  createPlaceholderTex,
  type FractalUniformInit,
  type FractalUniformMap,
} from '../utils/fractalPipeline';
import type { Df64KernelMode } from '../utils/gpuTier';
import {
  compileSceneAsync,
  getRendererDepthFlag,
  getScreenCompileTarget,
  hasCompileAsync,
  initRenderTargetSafe,
  setRendererDepthFlag,
} from './threeWebGpuInterop';

/**
 * Owns the 28-uniform TSL map, `f32`/`df64`/`fma`/`blit` node materials,
 * initial `compileAsync` warmup, lazy hardware-`FMA` swap, and deferred background
 * alternate-precision pipeline compilation with synchronous renderer state restore.
 */
export class PipelineManager {
  readonly placeholderTex: THREE.DataTexture;
  readonly historyTexNode: ReturnType<typeof textureLoad>;
  readonly blitTexNode: ReturnType<typeof textureLoad>;
  readonly uniforms: FractalUniformMap;

  readonly interactiveF32Mat: MeshBasicNodeMaterial;
  readonly accumF32Mat: MeshBasicNodeMaterial;
  readonly splitDf64InteractiveMat: MeshBasicNodeMaterial;
  readonly splitDf64AccumMat: MeshBasicNodeMaterial;
  readonly blitMat: MeshBasicNodeMaterial;

  hasFma = false;
  fmaMaterials: {
    interactiveMat: MeshBasicNodeMaterial;
    accumMat: MeshBasicNodeMaterial;
  } | null = null;

  activeDf64InteractiveMat: MeshBasicNodeMaterial;
  activeDf64AccumMat: MeshBasicNodeMaterial;

  f32InteractiveReady = false;
  f32AccumReady = false;
  df64InteractiveReady = false;
  df64AccumReady = false;
  hasWarmedAlt = false;

  constructor(uniformInit: FractalUniformInit) {
    this.placeholderTex = createPlaceholderTex();
    this.historyTexNode = textureLoad(
      this.placeholderTex,
      (ivec2 as (n: unknown) => any)(screenCoordinate),
    );
    this.blitTexNode = textureLoad(
      this.placeholderTex,
      (ivec2 as (n: unknown) => any)(screenCoordinate),
    );
    this.uniforms = createFractalUniforms(uniformInit);

    // Instantiate the 5 base materials in deterministic order:
    // 0: interactiveF32Mat, 1: splitDf64InteractiveMat, 2: splitDf64AccumMat, 3: accumF32Mat, 4: blitMat
    const interactiveF32Mat = new MeshBasicNodeMaterial();
    interactiveF32Mat.colorNode = buildFractalColorNode(renderFractalF32, this.uniforms) as any;
    const splitPair = this.createDf64Pair(false);
    const accumF32Mat = createAccumMaterial(renderFractalF32, this.uniforms, this.historyTexNode);
    const blitMat = createBlitMaterial(this.blitTexNode);

    this.interactiveF32Mat = interactiveF32Mat;
    this.splitDf64InteractiveMat = splitPair.interactiveMat;
    this.splitDf64AccumMat = splitPair.accumMat;
    this.accumF32Mat = accumF32Mat;
    this.blitMat = blitMat;

    this.activeDf64InteractiveMat = this.splitDf64InteractiveMat;
    this.activeDf64AccumMat = this.splitDf64AccumMat;
  }

  private createDf64Pair(useFma: boolean) {
    const shaderFn = getRenderFractalDf64(useFma);
    const interactiveMat = new MeshBasicNodeMaterial();
    interactiveMat.colorNode = buildFractalColorNode(shaderFn, this.uniforms) as any;
    return {
      interactiveMat,
      accumMat: createAccumMaterial(shaderFn, this.uniforms, this.historyTexNode),
    };
  }

  activateKernelMode(kernelMode: Df64KernelMode): void {
    const hasFma = kernelMode === 'fma';
    this.hasFma = hasFma;
    if (hasFma) {
      if (!this.fmaMaterials) {
        this.fmaMaterials = this.createDf64Pair(true);
      }
      this.activeDf64InteractiveMat = this.fmaMaterials.interactiveMat;
      this.activeDf64AccumMat = this.fmaMaterials.accumMat;
    } else {
      this.activeDf64InteractiveMat = this.splitDf64InteractiveMat;
      this.activeDf64AccumMat = this.splitDf64AccumMat;
    }
  }

  getActiveMaterials(precisionMode: 0 | 1): {
    interactiveMat: MeshBasicNodeMaterial;
    accumMat: MeshBasicNodeMaterial;
  } {
    return precisionMode === 1
      ? {
          interactiveMat: this.activeDf64InteractiveMat,
          accumMat: this.activeDf64AccumMat,
        }
      : {
          interactiveMat: this.interactiveF32Mat,
          accumMat: this.accumF32Mat,
        };
  }

  resetSessionReadiness(): void {
    this.hasWarmedAlt = false;
    this.f32InteractiveReady = false;
    this.f32AccumReady = false;
    this.df64InteractiveReady = false;
    this.df64AccumReady = false;
  }

  resolvePrecisionAndTriggerWarmup(input: {
    rawMode: 0 | 1;
    precisionDemand: number;
    zoomVal: number;
    forceInteractiveF32: boolean;
    maxF32FallbackZoom: number;
    isActivelyMoving: boolean;
    wantsDirectBranch: boolean;
    onWarmAlt: () => void;
  }): { effectivePrecisionMode: 0 | 1; mustWaitForPrecision: boolean } {
    const requestedMode: 0 | 1 =
      input.isActivelyMoving &&
      input.forceInteractiveF32 &&
      input.precisionDemand < input.maxF32FallbackZoom
        ? 0
        : input.rawMode;

    if (
      !this.hasWarmedAlt &&
      ((input.rawMode === 1 && (!this.df64InteractiveReady || !this.df64AccumReady)) ||
        (input.rawMode === 0 && (!this.f32InteractiveReady || !this.f32AccumReady)) ||
        (requestedMode === 0 && (!this.f32InteractiveReady || !this.f32AccumReady)) ||
        (input.rawMode === 0 && input.precisionDemand >= 200) ||
        (input.rawMode === 1 && input.zoomVal <= 8000))
    ) {
      input.onWarmAlt();
    }

    let effectivePrecisionMode: 0 | 1 = requestedMode;
    if (effectivePrecisionMode === 1) {
      const needDf64Accum = !input.wantsDirectBranch;
      const df64Ready =
        this.df64InteractiveReady && (!needDf64Accum || this.df64AccumReady);
      if (
        !df64Ready &&
        this.f32InteractiveReady &&
        (!needDf64Accum || this.f32AccumReady)
      ) {
        effectivePrecisionMode = 0;
      }
    } else {
      const needF32Accum = !input.wantsDirectBranch;
      const f32Ready =
        this.f32InteractiveReady && (!needF32Accum || this.f32AccumReady);
      if (
        !f32Ready &&
        this.df64InteractiveReady &&
        (!needF32Accum || this.df64AccumReady)
      ) {
        effectivePrecisionMode = 1;
      }
    }

    const mustWaitForPrecision =
      requestedMode !== effectivePrecisionMode ||
      (!input.wantsDirectBranch &&
        (effectivePrecisionMode === 1 ? !this.df64AccumReady : !this.f32AccumReady));

    return { effectivePrecisionMode, mustWaitForPrecision };
  }

  compileInitialPipelines(ctx: {
    renderer: WebGPURenderer;
    scene: THREE.Scene;
    camera: THREE.OrthographicCamera;
    mesh: THREE.Mesh;
    initInteractiveMat: MeshBasicNodeMaterial;
    initAccumMat: MeshBasicNodeMaterial;
    rt0: RenderTarget;
    sessionActive: () => boolean;
    onFinishReady: () => void;
  }): void {
    const {
      renderer,
      scene,
      camera,
      mesh,
      initInteractiveMat,
      initAccumMat,
      rt0,
      sessionActive,
      onFinishReady,
    } = ctx;

    const markInitInteractiveReady = () => {
      if (initInteractiveMat === this.activeDf64InteractiveMat) this.df64InteractiveReady = true;
      else this.f32InteractiveReady = true;
    };
    const markInitAccumReady = () => {
      if (initAccumMat === this.activeDf64AccumMat) this.df64AccumReady = true;
      else this.f32AccumReady = true;
    };

    if (!hasCompileAsync(renderer)) {
      this.f32InteractiveReady = true;
      this.f32AccumReady = true;
      this.df64InteractiveReady = true;
      this.df64AccumReady = true;
      onFinishReady();
      return;
    }

    (async () => {
      const prevDepth = getRendererDepthFlag(renderer);
      const prevToneMapping = renderer.toneMapping;
      const prevColorSpace = renderer.outputColorSpace;
      try {
        renderer.setRenderTarget?.(getScreenCompileTarget(renderer));
        mesh.material = initInteractiveMat;
        await compileSceneAsync(renderer, scene, camera);
        if (!sessionActive()) return;
        markInitInteractiveReady();

        setRendererDepthFlag(renderer, false);
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        renderer.setRenderTarget?.(rt0);
        mesh.material = initAccumMat;
        await compileSceneAsync(renderer, scene, camera);
        if (!sessionActive()) return;
        markInitAccumReady();

        if (prevDepth !== undefined) setRendererDepthFlag(renderer, prevDepth);
        renderer.toneMapping = prevToneMapping;
        renderer.outputColorSpace = prevColorSpace;
        renderer.setRenderTarget?.(getScreenCompileTarget(renderer));
        mesh.material = this.blitMat;
        await compileSceneAsync(renderer, scene, camera);
      } catch {
        // Non-fatal pre-warm fallback: pipeline compiles on first render
        if (sessionActive()) {
          markInitInteractiveReady();
          markInitAccumReady();
        }
      } finally {
        if (sessionActive()) {
          if (prevDepth !== undefined) setRendererDepthFlag(renderer, prevDepth);
          renderer.toneMapping = prevToneMapping;
          renderer.outputColorSpace = prevColorSpace;
          renderer.setRenderTarget?.(null);
          mesh.material = initInteractiveMat;
        }
      }
      onFinishReady();
    })();
  }

  warmAltPipelines(ctx: {
    renderer: WebGPURenderer;
    camera: THREE.OrthographicCamera;
    geometry: THREE.PlaneGeometry | null;
    rtOptions: ReturnType<typeof createAccumRtOptions>;
    initInteractiveMat: MeshBasicNodeMaterial;
    sessionActive: () => boolean;
    isReady: () => boolean;
    getCurrentPrecisionMode: () => 0 | 1;
    getForceInteractiveF32: () => boolean;
    isVisible: () => boolean;
    onAltAccumInvalidated: () => void;
    onScheduleFrame: () => void;
  }): void {
    const {
      renderer,
      camera,
      geometry,
      rtOptions,
      initInteractiveMat,
      sessionActive,
      isReady,
      getCurrentPrecisionMode,
      getForceInteractiveF32,
      isVisible,
      onAltAccumInvalidated,
      onScheduleFrame,
    } = ctx;

    if (
      this.hasWarmedAlt ||
      !sessionActive() ||
      !hasCompileAsync(renderer) ||
      !geometry
    ) {
      return;
    }
    this.hasWarmedAlt = true;

    const altMode: 0 | 1 = initInteractiveMat === this.activeDf64InteractiveMat ? 0 : 1;
    const altInteractiveMat =
      altMode === 0 ? this.interactiveF32Mat : this.activeDf64InteractiveMat;
    const altAccumMat = altMode === 0 ? this.accumF32Mat : this.activeDf64AccumMat;

    const markAltInteractiveReady = () => {
      if (altMode === 1) this.df64InteractiveReady = true;
      else this.f32InteractiveReady = true;
    };
    const markAltAccumReady = () => {
      if (altMode === 1) this.df64AccumReady = true;
      else this.f32AccumReady = true;
    };

    const warmMesh = new THREE.Mesh(geometry, altInteractiveMat);
    const warmScene = new THREE.Scene();
    warmScene.add(warmMesh);
    let warmRT: RenderTarget | null = null;

    (async () => {
      try {
        if (!sessionActive()) return;
        const savedDepth = getRendererDepthFlag(renderer);
        const savedTone = renderer.toneMapping;
        const savedColorSpace = renderer.outputColorSpace;

        let pInteractive: Promise<unknown> | undefined;
        try {
          renderer.setRenderTarget?.(getScreenCompileTarget(renderer));
          pInteractive = compileSceneAsync(renderer, warmScene, camera);
        } finally {
          if (sessionActive()) {
            if (savedDepth !== undefined) setRendererDepthFlag(renderer, savedDepth);
            renderer.toneMapping = savedTone;
            renderer.outputColorSpace = savedColorSpace;
            renderer.setRenderTarget?.(null);
          }
        }
        await pInteractive;
        if (!sessionActive()) return;
        markAltInteractiveReady();
        if (
          isReady() &&
          isVisible() &&
          (getCurrentPrecisionMode() === altMode ||
            (altMode === 0 && getForceInteractiveF32()))
        ) {
          onScheduleFrame();
        }

        warmMesh.material = altAccumMat;
        warmRT = new RenderTarget(1, 1, rtOptions);
        initRenderTargetSafe(renderer, warmRT);
        let pAccum: Promise<unknown> | undefined;
        const curDepth = getRendererDepthFlag(renderer);
        const curTone = renderer.toneMapping;
        const curColorSpace = renderer.outputColorSpace;
        try {
          setRendererDepthFlag(renderer, false);
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
          renderer.setRenderTarget?.(warmRT);
          pAccum = compileSceneAsync(renderer, warmScene, camera);
        } finally {
          if (sessionActive()) {
            if (curDepth !== undefined) setRendererDepthFlag(renderer, curDepth);
            renderer.toneMapping = curTone;
            renderer.outputColorSpace = curColorSpace;
            renderer.setRenderTarget?.(null);
          }
        }
        await pAccum;
        if (!sessionActive()) return;
        markAltAccumReady();
        if (isReady() && getCurrentPrecisionMode() === altMode) {
          onAltAccumInvalidated();
          if (isVisible()) {
            onScheduleFrame();
          }
        }
      } catch {
        // Non-fatal pre-warm fallback: alternate precision pipeline compiles on demand
        if (sessionActive()) {
          markAltInteractiveReady();
          markAltAccumReady();
          if (isReady() && getCurrentPrecisionMode() === altMode) {
            onAltAccumInvalidated();
          } else if (
            isReady() &&
            isVisible() &&
            altMode === 0 &&
            getForceInteractiveF32()
          ) {
            onScheduleFrame();
          }
        }
      } finally {
        warmScene.remove(warmMesh);
        warmRT?.dispose?.();
      }
    })();
  }

  /**
   * Disposes all materials and the placeholder texture. Must be called strictly
   * AFTER ping-pong `RenderTarget`s and `WebGPURenderer` are disposed.
   */
  dispose(): void {
    this.interactiveF32Mat.dispose?.();
    this.accumF32Mat.dispose?.();
    this.splitDf64InteractiveMat.dispose?.();
    this.splitDf64AccumMat.dispose?.();
    this.blitMat.dispose?.();
    if (this.fmaMaterials) {
      this.fmaMaterials.interactiveMat.dispose?.();
      this.fmaMaterials.accumMat.dispose?.();
      this.fmaMaterials = null;
    }
    this.placeholderTex.dispose?.();
  }
}
