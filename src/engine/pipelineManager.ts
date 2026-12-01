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
import { isValidFractalId } from '../fractals/catalog';
import {
  getRenderFractalDf64ForType,
  getRenderFractalF32ForType,
} from '../shaders/fractalEngine';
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

export interface FractalMaterialPair {
  interactiveMat: MeshBasicNodeMaterial;
  accumMat: MeshBasicNodeMaterial;
}

interface FractalPipelineEntry {
  fractalType: number;
  f32: FractalMaterialPair;
  splitDf64: FractalMaterialPair | null;
  fmaDf64: FractalMaterialPair | null;
  f32InteractiveReady: boolean;
  f32AccumReady: boolean;
  df64InteractiveReady: boolean;
  df64AccumReady: boolean;
  hasWarmedF32: boolean;
  hasWarmedDf64: boolean;
}

function normalizeFractalId(fractalType: number): number {
  const id = Math.floor(fractalType);
  return isValidFractalId(id) ? id : 0;
}

/**
 * Owns the 35-uniform TSL map, per-fractal `f32`/`df64`/`fma` + shared `blit` node
 * materials, initial `compileAsync` warmup, lazy hardware-`FMA` swap, and serialized
 * background shader compilation with synchronous renderer state restore.
 */
export class PipelineManager {
  readonly placeholderTex: THREE.DataTexture;
  readonly historyTexNode: ReturnType<typeof textureLoad>;
  readonly blitTexNode: ReturnType<typeof textureLoad>;
  readonly uniforms: FractalUniformMap;
  readonly blitMat: MeshBasicNodeMaterial;

  private readonly entries = new Map<number, FractalPipelineEntry>();
  private supportsCompileAsync: boolean | null = null;
  private compileQueue: Promise<void> | null = null;
  private fmaProbePromise: Promise<Df64KernelMode> | null = null;
  private warmRT: RenderTarget | null = null;
  private warmScene: THREE.Scene | null = null;
  private warmMesh: THREE.Mesh | null = null;

  hasFma = false;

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

    // Instantiate the initial fractal's f32 pair + shared blitMat; df64 pairs are created lazily on demand.
    const initFractalType = normalizeFractalId(uniformInit.fractalType);
    const initEntry = this.createEntry(initFractalType);
    this.entries.set(initFractalType, initEntry);
    this.blitMat = createBlitMaterial(this.blitTexNode);
  }

  private createMatPair(
    shaderFn: ReturnType<typeof getRenderFractalDf64ForType>,
  ): FractalMaterialPair {
    const interactiveMat = new MeshBasicNodeMaterial();
    interactiveMat.colorNode = buildFractalColorNode(shaderFn, this.uniforms) as any;
    return {
      interactiveMat,
      accumMat: createAccumMaterial(shaderFn, this.uniforms, this.historyTexNode),
    };
  }

  private createEntry(fractalType: number): FractalPipelineEntry {
    const f32ShaderFn = getRenderFractalF32ForType(fractalType);
    const f32InteractiveMat = new MeshBasicNodeMaterial();
    f32InteractiveMat.colorNode = buildFractalColorNode(f32ShaderFn, this.uniforms) as any;
    const f32AccumMat = createAccumMaterial(f32ShaderFn, this.uniforms, this.historyTexNode);

    const readyDefault = this.supportsCompileAsync === false;
    return {
      fractalType,
      f32: { interactiveMat: f32InteractiveMat, accumMat: f32AccumMat },
      splitDf64: null,
      fmaDf64: null,
      f32InteractiveReady: readyDefault,
      f32AccumReady: readyDefault,
      df64InteractiveReady: readyDefault,
      df64AccumReady: readyDefault,
      hasWarmedF32: readyDefault,
      hasWarmedDf64: readyDefault,
    };
  }

  private getOrCreateEntry(fractalType: number): FractalPipelineEntry {
    const id = normalizeFractalId(fractalType);
    let entry = this.entries.get(id);
    if (!entry) {
      entry = this.createEntry(id);
      this.entries.set(id, entry);
    }
    return entry;
  }

  private getDf64Pair(entry: FractalPipelineEntry): FractalMaterialPair {
    if (this.hasFma) {
      if (!entry.fmaDf64) {
        entry.fmaDf64 = this.createMatPair(getRenderFractalDf64ForType(entry.fractalType, true));
      }
      return entry.fmaDf64;
    }
    if (!entry.splitDf64) {
      entry.splitDf64 = this.createMatPair(getRenderFractalDf64ForType(entry.fractalType, false));
    }
    return entry.splitDf64;
  }

  setFmaProbePromise(promise: Promise<Df64KernelMode> | null): void {
    this.fmaProbePromise = promise;
  }

  activateKernelMode(kernelMode: Df64KernelMode): void {
    this.hasFma = kernelMode === 'fma';
  }

  getActiveMaterials(fractalType: number, precisionMode: 0 | 1): FractalMaterialPair {
    const entry = this.getOrCreateEntry(fractalType);
    return precisionMode === 1 ? this.getDf64Pair(entry) : entry.f32;
  }

  getF32InteractiveMat(fractalType: number): MeshBasicNodeMaterial {
    return this.getOrCreateEntry(fractalType).f32.interactiveMat;
  }

  isF32InteractiveReady(fractalType: number): boolean {
    return this.getOrCreateEntry(fractalType).f32InteractiveReady;
  }

  hasWarmedAltFor(fractalType: number, precisionMode: 0 | 1): boolean {
    const entry = this.getOrCreateEntry(fractalType);
    return precisionMode === 1 ? entry.hasWarmedF32 : entry.hasWarmedDf64;
  }

  resetSessionReadiness(): void {
    this.supportsCompileAsync = null;
    this.compileQueue = null;
    this.fmaProbePromise = null;
    for (const entry of this.entries.values()) {
      entry.f32InteractiveReady = false;
      entry.f32AccumReady = false;
      entry.df64InteractiveReady = false;
      entry.df64AccumReady = false;
      entry.hasWarmedF32 = false;
      entry.hasWarmedDf64 = false;
    }
  }

  disposeWarmResources(): void {
    if (this.warmScene && this.warmMesh) {
      this.warmScene.remove(this.warmMesh);
    }
    this.warmMesh = null;
    this.warmScene = null;
    this.warmRT?.dispose?.();
    this.warmRT = null;
  }

  resolvePrecisionAndTriggerWarmup(input: {
    fractalType: number;
    rawMode: 0 | 1;
    precisionDemand: number;
    zoomVal: number;
    forceInteractiveF32: boolean;
    maxF32FallbackZoom: number;
    isActivelyMoving: boolean;
    wantsDirectBranch: boolean;
    onWarmMode: (fractalType: number, mode: 0 | 1) => void;
  }): {
    effectivePrecisionMode: 0 | 1;
    mustWaitForPrecision: boolean;
    mustWaitForFractal: boolean;
  } {
    const entry = this.getOrCreateEntry(input.fractalType);
    const requestedMode: 0 | 1 =
      input.isActivelyMoving &&
      input.forceInteractiveF32 &&
      input.precisionDemand < input.maxF32FallbackZoom
        ? 0
        : input.rawMode;

    const needsDf64Warm =
      !entry.hasWarmedDf64 &&
      (!entry.df64InteractiveReady || !entry.df64AccumReady) &&
      (input.rawMode === 1 || (input.rawMode === 0 && input.precisionDemand >= 200));
    if (needsDf64Warm) {
      input.onWarmMode(entry.fractalType, 1);
    }

    const needsF32Warm =
      !entry.hasWarmedF32 &&
      (!entry.f32InteractiveReady || !entry.f32AccumReady) &&
      (input.rawMode === 0 ||
        requestedMode === 0 ||
        (input.rawMode === 1 && input.zoomVal <= 8000));
    if (needsF32Warm) {
      input.onWarmMode(entry.fractalType, 0);
    }

    let effectivePrecisionMode: 0 | 1 = requestedMode;
    if (effectivePrecisionMode === 1) {
      const needDf64Accum = !input.wantsDirectBranch;
      const df64Ready =
        entry.df64InteractiveReady && (!needDf64Accum || entry.df64AccumReady);
      if (
        !df64Ready &&
        entry.f32InteractiveReady &&
        (!needDf64Accum || entry.f32AccumReady)
      ) {
        effectivePrecisionMode = 0;
      }
    } else {
      const needF32Accum = !input.wantsDirectBranch;
      const f32Ready =
        entry.f32InteractiveReady && (!needF32Accum || entry.f32AccumReady);
      if (
        !f32Ready &&
        entry.df64InteractiveReady &&
        (!needF32Accum || entry.df64AccumReady)
      ) {
        effectivePrecisionMode = 1;
      }
    }

    const activeInteractiveReady =
      effectivePrecisionMode === 1
        ? entry.df64InteractiveReady
        : entry.f32InteractiveReady;
    const mustWaitForFractal = !activeInteractiveReady;

    const mustWaitForPrecision =
      requestedMode !== effectivePrecisionMode ||
      (!input.wantsDirectBranch &&
        (effectivePrecisionMode === 1 ? !entry.df64AccumReady : !entry.f32AccumReady));

    return { effectivePrecisionMode, mustWaitForPrecision, mustWaitForFractal };
  }

  compileInitialPipelines(ctx: {
    fractalType: number;
    initPrecision: 0 | 1;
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
      fractalType,
      initPrecision,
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

    const entry = this.getOrCreateEntry(fractalType);
    const markInitInteractiveReady = () => {
      if (initPrecision === 1) entry.df64InteractiveReady = true;
      else entry.f32InteractiveReady = true;
    };
    const markInitAccumReady = () => {
      if (initPrecision === 1) entry.df64AccumReady = true;
      else entry.f32AccumReady = true;
    };

    this.supportsCompileAsync = hasCompileAsync(renderer);
    if (!this.supportsCompileAsync) {
      for (const e of this.entries.values()) {
        e.f32InteractiveReady = true;
        e.f32AccumReady = true;
        e.df64InteractiveReady = true;
        e.df64AccumReady = true;
        e.hasWarmedF32 = true;
        e.hasWarmedDf64 = true;
      }
      onFinishReady();
      return;
    }

    if (initPrecision === 1) entry.hasWarmedDf64 = true;
    else entry.hasWarmedF32 = true;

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

  warmFractalMode(ctx: {
    fractalType: number;
    mode: 0 | 1;
    renderer: WebGPURenderer;
    camera: THREE.OrthographicCamera;
    geometry: THREE.PlaneGeometry | null;
    rtOptions: ReturnType<typeof createAccumRtOptions>;
    sessionActive: () => boolean;
    isReady: () => boolean;
    getCurrentFractalType: () => number;
    getCurrentPrecisionMode: () => 0 | 1;
    getForceInteractiveF32: () => boolean;
    isVisible: () => boolean;
    onAltAccumInvalidated: () => void;
    onScheduleFrame: () => void;
  }): void {
    const {
      fractalType,
      mode,
      renderer,
      camera,
      geometry,
      rtOptions,
      sessionActive,
      isReady,
      getCurrentFractalType,
      getCurrentPrecisionMode,
      getForceInteractiveF32,
      isVisible,
      onAltAccumInvalidated,
      onScheduleFrame,
    } = ctx;

    const id = normalizeFractalId(fractalType);
    const entry = this.getOrCreateEntry(id);

    if (!sessionActive() || !hasCompileAsync(renderer) || !geometry) {
      return;
    }
    const alreadyDone =
      mode === 1
        ? entry.hasWarmedDf64 || (entry.df64InteractiveReady && entry.df64AccumReady)
        : entry.hasWarmedF32 || (entry.f32InteractiveReady && entry.f32AccumReady);
    if (alreadyDone) {
      if (mode === 1) entry.hasWarmedDf64 = true;
      else entry.hasWarmedF32 = true;
      return;
    }
    if (mode === 1) entry.hasWarmedDf64 = true;
    else entry.hasWarmedF32 = true;

    const markInteractiveReady = () => {
      if (mode === 1) entry.df64InteractiveReady = true;
      else entry.f32InteractiveReady = true;
    };
    const markAccumReady = () => {
      if (mode === 1) entry.df64AccumReady = true;
      else entry.f32AccumReady = true;
    };

    const priorQueue = this.compileQueue;
    const runWarm = async () => {
      if (priorQueue) {
        await priorQueue;
        if (!sessionActive()) return;
        if (normalizeFractalId(getCurrentFractalType()) !== id) {
          if (mode === 1) {
            entry.hasWarmedDf64 = entry.df64InteractiveReady && entry.df64AccumReady;
          } else {
            entry.hasWarmedF32 = entry.f32InteractiveReady && entry.f32AccumReady;
          }
          return;
        }
      }

      if (mode === 1 && this.fmaProbePromise) {
        await this.fmaProbePromise;
        if (!sessionActive()) return;
        if (normalizeFractalId(getCurrentFractalType()) !== id) {
          entry.hasWarmedDf64 = entry.df64InteractiveReady && entry.df64AccumReady;
          return;
        }
      }

      const pair = mode === 1 ? this.getDf64Pair(entry) : entry.f32;
      let warmMesh = this.warmMesh;
      let warmScene = this.warmScene;
      if (!warmMesh || !warmScene) {
        warmMesh = new THREE.Mesh(geometry, pair.interactiveMat);
        warmScene = new THREE.Scene();
        warmScene.add(warmMesh);
        this.warmMesh = warmMesh;
        this.warmScene = warmScene;
      } else {
        if (warmMesh.geometry !== geometry) {
          warmMesh.geometry = geometry;
        }
        warmMesh.material = pair.interactiveMat;
      }

      try {
        if (!sessionActive()) return;
        const interactiveReady =
          mode === 1 ? entry.df64InteractiveReady : entry.f32InteractiveReady;

        if (!interactiveReady) {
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
          markInteractiveReady();
          if (
            isReady() &&
            isVisible() &&
            normalizeFractalId(getCurrentFractalType()) === id &&
            (getCurrentPrecisionMode() === mode ||
              (mode === 0 && getForceInteractiveF32()) ||
              !(getCurrentPrecisionMode() === 1
                ? entry.df64InteractiveReady
                : entry.f32InteractiveReady))
          ) {
            onScheduleFrame();
          }
        }

        if (normalizeFractalId(getCurrentFractalType()) !== id) {
          if (mode === 1) {
            entry.hasWarmedDf64 = entry.df64InteractiveReady && entry.df64AccumReady;
          } else {
            entry.hasWarmedF32 = entry.f32InteractiveReady && entry.f32AccumReady;
          }
          return;
        }

        const accumReady = mode === 1 ? entry.df64AccumReady : entry.f32AccumReady;
        if (!accumReady) {
          warmMesh.material = pair.accumMat;
          let warmRT = this.warmRT;
          if (!warmRT) {
            warmRT = new RenderTarget(1, 1, rtOptions);
            initRenderTargetSafe(renderer, warmRT);
            this.warmRT = warmRT;
          }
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
          markAccumReady();
          if (
            isReady() &&
            normalizeFractalId(getCurrentFractalType()) === id &&
            getCurrentPrecisionMode() === mode
          ) {
            onAltAccumInvalidated();
            if (isVisible()) {
              onScheduleFrame();
            }
          }
        }
      } catch {
        // Non-fatal pre-warm fallback: pipeline compiles on demand
        if (sessionActive()) {
          markInteractiveReady();
          markAccumReady();
          if (
            isReady() &&
            normalizeFractalId(getCurrentFractalType()) === id &&
            getCurrentPrecisionMode() === mode
          ) {
            onAltAccumInvalidated();
            if (isVisible()) {
              onScheduleFrame();
            }
          } else if (
            isReady() &&
            isVisible() &&
            normalizeFractalId(getCurrentFractalType()) === id &&
            mode === 0 &&
            getForceInteractiveF32()
          ) {
            onScheduleFrame();
          }
        }
      }
    };

    const tracked = runWarm().finally(() => {
      if (this.compileQueue === tracked) {
        this.compileQueue = null;
      }
    });
    this.compileQueue = tracked;
  }

  /**
   * Disposes all materials, reused 1×1 warmup resources, and the placeholder texture.
   * Must be called strictly AFTER ping-pong `RenderTarget`s and `WebGPURenderer` are disposed.
   */
  dispose(): void {
    this.disposeWarmResources();
    this.fmaProbePromise = null;
    for (const entry of this.entries.values()) {
      entry.f32.interactiveMat.dispose?.();
      entry.f32.accumMat.dispose?.();
      if (entry.splitDf64) {
        entry.splitDf64.interactiveMat.dispose?.();
        entry.splitDf64.accumMat.dispose?.();
        entry.splitDf64 = null;
      }
      if (entry.fmaDf64) {
        entry.fmaDf64.interactiveMat.dispose?.();
        entry.fmaDf64.accumMat.dispose?.();
        entry.fmaDf64 = null;
      }
    }
    this.entries.clear();
    this.blitMat.dispose?.();
    this.placeholderTex.dispose?.();
  }
}
