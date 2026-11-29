/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { splitVec3To3Limbs, type Vec3Tuple } from '../utils/cpuFractalDE';
import {
  buildAccumSignature,
  createAccumRtOptions,
  writeFractalUniforms,
} from '../utils/fractalPipeline';
import type { RenderConfig } from '../renderConfig/types';
import {
  canProbeHardwareFma,
  detectGpuTier,
  getGpuTierConfig,
  probeHardwareFmaKernel,
  type Df64KernelMode,
  type GpuTierConfig,
} from '../utils/gpuTier';
import {
  MAX_F32_FALLBACK_ZOOM,
  type FrameTimeSliceMeta,
} from './performanceController';
import { CameraSmoother, resolveTargetCamera } from './cameraSmoother';
import { ViewportSizer } from './viewportSizer';
import { PipelineManager } from './pipelineManager';
import { AccumScheduler } from './accumScheduler';
import {
  getRendererDevice,
  getRendererQueue,
  hasRendererFeature,
  isWebGLBackend,
  resetRendererInfo,
  safeDisposeRenderer,
  setDrawingBufferSizeFallback,
  stopInternalAnimationLoop,
  updateRendererNodeFrame,
} from './threeWebGpuInterop';

export const MAX_INIT_RETRIES = 3;

export interface FractalRenderSessionProps {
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
  isInteracting: boolean;
  interactionType: number;
  adaptiveIterations: number;
  adaptiveSettledIterations: number;
  interactiveSteps: number;
  settledSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  interactiveResolutionScale?: number;
  settledResolutionScale?: number;
  settledTileCount?: number;
  targetSettledSamples?: number;
  forceInteractiveF32?: boolean;
  isSettledQualityLocked?: boolean;
  settleTimeRef: { current: number };
  isVisible: boolean;
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  cameraJumpId?: number;
  wallSlideId?: number;
  focalLength?: number;
  renderConfig?: RenderConfig;
}

export interface FractalRenderSessionCallbacks {
  onReadyChange: (ready: boolean) => void;
  onStatusChange: (message: string, isError: boolean) => void;
  onRetry: () => void;
  onDprChange?: (dpr: number) => void;
  onTierDetected?: (tier: GpuTierConfig) => void;
  onPrecisionModeChange?: (isDf64: boolean) => void;
  onDf64KernelChange?: (kernel: Df64KernelMode) => void;
  onAccumulationInvalidated?: () => void;
  onSettledRenderActiveChange?: (active: boolean) => void;
  onFrameTime?: (delta: number, isMoving: boolean, meta?: FrameTimeSliceMeta) => void;
}

/**
 * Framework-free WebGPU rendering session controller.
 * Orchestrates `WebGPURenderer` initialization, `<StrictMode>` `initChain` serialization,
 * `device.lost` retries, demand-scheduled RAF smoothing, ping-pong slice accumulation,
 * `0`-idle RAF/GPU locking, and strictly ordered disposal.
 */
export class FractalRenderSession {
  private props: FractalRenderSessionProps;
  private callbacks: FractalRenderSessionCallbacks;

  private readonly cameraSmoother: CameraSmoother;
  private readonly viewportSizer: ViewportSizer;
  private readonly pipelineManager: PipelineManager;
  private readonly accumScheduler = new AccumScheduler();

  private tier: GpuTierConfig = getGpuTierConfig('mobile-high');
  private lastEffectivePrecisionMode: 0 | 1;
  private resolutionScale: number;

  private renderer: WebGPURenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.OrthographicCamera | null = null;
  private mesh: THREE.Mesh | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private containerEl: HTMLDivElement | null = null;

  private isReady = false;
  private screenDirty = true;
  private rafId: number | null = null;
  private lastFrameTime: number | null = null;
  private initFailureCount = 0;
  private rendererSession = 0;
  private initChain: Promise<void> | null = null;
  private warmAltFn: (() => void) | null = null;
  private interactiveGpuProbeInFlight = false;
  private lastInteractiveGpuDeltaSec = 0;
  private settledRenderActive = false;

  constructor(
    initialProps: FractalRenderSessionProps,
    callbacks: FractalRenderSessionCallbacks,
  ) {
    this.props = initialProps;
    this.callbacks = callbacks;

    this.cameraSmoother = new CameraSmoother({
      cameraPosition: initialProps.cameraPosition,
      focusDist: initialProps.focusDist,
      zoom: initialProps.zoom,
      offset: initialProps.offset,
      rotation: initialProps.rotation,
      focalLength: initialProps.focalLength,
      fractalType: initialProps.fractalType,
      cameraJumpId: initialProps.cameraJumpId,
      wallSlideId: initialProps.wallSlideId,
    });
    this.lastEffectivePrecisionMode = this.cameraSmoother.precisionMode;

    this.viewportSizer = new ViewportSizer(initialProps.isInteracting);
    this.resolutionScale = this.viewportSizer.getEffectiveDprSettled(initialProps.isInteracting)
      ? (initialProps.settledResolutionScale ?? 1)
      : (initialProps.interactiveResolutionScale ?? 1);

    const initCam = resolveTargetCamera(initialProps);
    const initLimbs = splitVec3To3Limbs(initCam.position);
    const initZoom = 5.0 / initCam.focusDist;
    const initW = (typeof window !== 'undefined' ? window.innerWidth : 1) || 1;
    const initH = (typeof window !== 'undefined' ? window.innerHeight : 1) || 1;

    this.pipelineManager = new PipelineManager({
      width: initW,
      height: initH,
      fractalType: initialProps.fractalType,
      hi: initLimbs.hi,
      lo: initLimbs.lo,
      sub: initLimbs.sub,
      worldScale: initCam.focusDist / 5.0,
      log2Zoom: Math.log2(initZoom),
      rotation: this.cameraSmoother.smoothedRotation,
      precisionMode: this.cameraSmoother.precisionMode,
      interacting: initialProps.isInteracting ? 1.0 : 0.0,
      interactionType: initialProps.interactionType,
      adaptiveIterations: initialProps.adaptiveIterations,
      adaptiveSettledIterations: initialProps.adaptiveSettledIterations,
      settleTime: initialProps.settleTimeRef.current,
      interactiveSteps: initialProps.interactiveSteps,
      settledSteps: initialProps.settledSteps,
      interactiveEpsilon: initialProps.interactiveEpsilon,
      settledEpsilon: initialProps.settledEpsilon,
      slicerEnabled: initialProps.slicerEnabled,
      slicerOffset: initialProps.slicerOffset,
      slicerAxis: initialProps.slicerAxis,
      param0: this.cameraSmoother.smoothedFocalLength,
      param1: initialProps.parameters.param1,
      param2: initialProps.parameters.param2,
      param3: initialProps.parameters.param3,
      baseColor: initialProps.parameters.baseColor,
      accentColor: initialProps.parameters.accentColor,
      renderConfig: initialProps.renderConfig,
    });
  }

  get initialDf64(): boolean {
    return this.cameraSmoother.precisionMode === 1;
  }

  hasWarmedAlt(): boolean {
    return this.pipelineManager.hasWarmedAlt;
  }

  warmAltPipelines(): void {
    this.warmAltFn?.();
  }

  syncProps(nextProps: FractalRenderSessionProps, nextCallbacks: FractalRenderSessionCallbacks): void {
    this.props = nextProps;
    this.callbacks = nextCallbacks;
    this.viewportSizer.markInteractingSync(nextProps.isInteracting);
    const effectiveSettled = this.viewportSizer.getEffectiveDprSettled(nextProps.isInteracting);
    this.resolutionScale = effectiveSettled
      ? (nextProps.settledResolutionScale ?? 1)
      : (nextProps.interactiveResolutionScale ?? 1);
  }

  private setSettledRenderActive(active: boolean): void {
    if (this.settledRenderActive === active) return;
    this.settledRenderActive = active;
    this.callbacks.onSettledRenderActiveChange?.(active);
  }

  onFractalTypeChanged(): void {
    this.accumScheduler.invalidate();
    this.screenDirty = true;
  }

  onRenderPropsChanged(isVisible: boolean): void {
    if (isVisible) {
      if (this.props.isInteracting || this.props.isSettledQualityLocked) {
        this.setSettledRenderActive(false);
      }
      this.scheduleFrame();
    } else {
      this.setSettledRenderActive(false);
      this.lastFrameTime = null;
      this.interactiveGpuProbeInFlight = false;
      this.lastInteractiveGpuDeltaSec = 0;
      this.cancelScheduledFrame();
    }
  }

  onSettledLockChanged(isSettledQualityLocked: boolean | undefined, isVisible: boolean): void {
    if (isSettledQualityLocked || !isVisible) {
      this.setSettledRenderActive(false);
    }
    if (!isSettledQualityLocked && isVisible && this.isReady) {
      this.scheduleFrame();
    }
  }

  syncInteractionDpr(): void {
    if (!this.isReady) return;
    if (this.props.isInteracting) {
      this.setSettledRenderActive(false);
      this.viewportSizer.clearDprSettleTimer();
      this.viewportSizer.isDprSettled = false;
      this.syncSizeAndDpr();
      return;
    }
    const resizedOnSync = this.syncSizeAndDpr();
    if (!this.viewportSizer.isDprSettled && !this.cameraSmoother.isStillSmoothing) {
      if (this.viewportSizer.dprSettleTimer === null) {
        this.armDprSettleTimer();
      }
    } else if (
      !resizedOnSync &&
      this.viewportSizer.isDprSettled &&
      !this.props.isSettledQualityLocked
    ) {
      this.scheduleFrame();
    }
  }

  syncSizeAndDpr(): boolean {
    if (!this.isReady || !this.canvasEl) return false;
    const p = this.props;
    const effectiveSettled = this.viewportSizer.getEffectiveDprSettled(p.isInteracting);
    this.viewportSizer.isDprSettled = effectiveSettled;
    const targetScale = effectiveSettled
      ? (p.settledResolutionScale ?? 1)
      : (p.interactiveResolutionScale ?? 1);
    this.resolutionScale = targetScale;
    if (this.configureViewportSize(effectiveSettled, targetScale, this.cameraSmoother.precisionMode === 1)) {
      this.scheduleFrame();
      return true;
    }
    return false;
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  scheduleFrame = (): void => {
    if (!this.isReady || !this.props.isVisible || this.rafId !== null) {
      return;
    }
    this.rafId = window.requestAnimationFrame((timestamp) => {
      this.rafId = null;
      this.renderFrame(timestamp);
    });
  };

  private armDprSettleTimer(): void {
    this.viewportSizer.armDprSettleTimer(() => {
      if (!this.props.isInteracting && !this.cameraSmoother.isStillSmoothing) {
        this.viewportSizer.isDprSettled = true;
        const resized = this.syncSizeAndDpr();
        if (!resized && !this.props.isSettledQualityLocked) {
          this.scheduleFrame();
        }
      }
    });
  }

  private flushPendingCanvasResize = (renderer: WebGPURenderer): void => {
    this.viewportSizer.flushPendingCanvasResize((w, h, dpr, prevDpr) => {
      setDrawingBufferSizeFallback(renderer, w, h, dpr, prevDpr);
    });
  };

  private getViewportDims(): { width: number; height: number } {
    const width =
      this.containerEl?.clientWidth ||
      window.innerWidth ||
      this.canvasEl?.clientWidth ||
      1;
    const height =
      this.containerEl?.clientHeight ||
      window.innerHeight ||
      this.canvasEl?.clientHeight ||
      1;
    return { width, height };
  }

  private configureViewportSize(
    settled: boolean,
    scale: number,
    isDeepZoom = false,
    applyCanvasImmediately = false,
  ): boolean {
    const renderer = this.renderer;
    if (!this.canvasEl || !renderer) return false;
    const { width, height } = this.getViewportDims();
    const res = this.viewportSizer.configureViewportSize({
      width,
      height,
      devicePixelRatio: window.devicePixelRatio,
      settled,
      scale,
      isDeepZoom,
      tier: this.tier,
      isInteracting: this.props.isInteracting,
      applyCanvasImmediately,
    });
    if (!res.changed) return false;

    this.pipelineManager.uniforms.uniformResolution.value.set(res.physW, res.physH);
    this.accumScheduler.handleViewportResize(
      renderer,
      settled,
      res.physChanged,
      res.physW,
      res.physH,
      () => {
        this.props.settleTimeRef.current = 0;
        if (this.props.isSettledQualityLocked) {
          this.callbacks.onAccumulationInvalidated?.();
        }
      },
    );

    if (res.immediateResize) {
      setDrawingBufferSizeFallback(
        renderer,
        res.immediateResize.width,
        res.immediateResize.height,
        res.immediateResize.dpr,
        res.immediateResize.prevDpr,
      );
    }
    if (res.markScreenDirty) {
      this.screenDirty = true;
    }

    this.callbacks.onDprChange?.(res.dpr);
    return true;
  }

  private renderFrame(timestamp?: number): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    const mesh = this.mesh;
    const p = this.props;

    if (!this.isReady || !renderer || !scene || !camera || !mesh || !p.isVisible) {
      this.setSettledRenderActive(false);
      this.lastFrameTime = null;
      return;
    }

    const now =
      typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : performance.now();

    const prepared = this.cameraSmoother.prepareFrame({
      cameraPosition: p.cameraPosition,
      focusDist: p.focusDist,
      zoom: p.zoom,
      offset: p.offset,
      rotation: p.rotation,
      fractalType: p.fractalType,
      focalLength: p.focalLength,
      cameraJumpId: p.cameraJumpId,
      wallSlideId: p.wallSlideId,
    });

    const isStillSmoothing = prepared.isStillSmoothing;
    const isActivelyMoving = p.isInteracting || isStillSmoothing;
    const wantsDirectBranch =
      isActivelyMoving ||
      !this.viewportSizer.isDprSettled ||
      Boolean(p.isSettledQualityLocked) ||
      this.screenDirty ||
      !this.accumScheduler.accumRT;

    if (this.accumScheduler.wasSettledPass && wantsDirectBranch) {
      this.lastFrameTime = null;
      this.accumScheduler.wasSettledPass = false;
    }

    const hadPrevFrameClock = this.lastFrameTime !== null;
    const rawDelta =
      this.lastFrameTime === null
        ? 1 / 60
        : Math.max(0, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;

    const camFrame = this.cameraSmoother.advanceFrame(
      prepared,
      {
        isInteracting: p.isInteracting,
        interactionType: p.interactionType,
        wallSlideId: p.wallSlideId,
      },
      rawDelta,
    );

    if (camFrame.df64Changed) {
      this.callbacks.onPrecisionModeChange?.(camFrame.isDf64Now);
    }

    const { effectivePrecisionMode, mustWaitForPrecision } =
      this.pipelineManager.resolvePrecisionAndTriggerWarmup({
        rawMode: camFrame.rawMode,
        precisionDemand: camFrame.precisionDemand,
        zoomVal: camFrame.zoomVal,
        forceInteractiveF32: Boolean(p.forceInteractiveF32),
        maxF32FallbackZoom: MAX_F32_FALLBACK_ZOOM,
        isActivelyMoving,
        wantsDirectBranch,
        onWarmAlt: () => this.warmAltFn?.(),
      });

    writeFractalUniforms(this.pipelineManager.uniforms, {
      fractalType: p.fractalType,
      hi: camFrame.limbs.hi,
      lo: camFrame.limbs.lo,
      sub: camFrame.limbs.sub,
      worldScale: camFrame.focusDist / 5.0,
      log2Zoom: Math.log2(camFrame.zoomVal),
      rotation: camFrame.rotation,
      precisionMode: effectivePrecisionMode,
      interactionType: p.interactionType,
      adaptiveIterations: p.adaptiveIterations,
      adaptiveSettledIterations: p.adaptiveSettledIterations,
      interactiveSteps: p.interactiveSteps,
      settledSteps: p.settledSteps,
      interactiveEpsilon: p.interactiveEpsilon,
      settledEpsilon: p.settledEpsilon,
      slicerEnabled: p.slicerEnabled,
      slicerOffset: p.slicerOffset,
      slicerAxis: p.slicerAxis,
      param0: camFrame.focalLength,
      param1: p.parameters.param1,
      param2: p.parameters.param2,
      param3: p.parameters.param3,
      baseColor: p.parameters.baseColor,
      accentColor: p.parameters.accentColor,
      renderConfig: p.renderConfig,
    });

    const precisionChanged = effectivePrecisionMode !== this.lastEffectivePrecisionMode;
    this.lastEffectivePrecisionMode = effectivePrecisionMode;
    if ((p.isInteracting || isStillSmoothing) && this.viewportSizer.isDprSettled) {
      this.viewportSizer.clearDprSettleTimer();
      this.viewportSizer.isDprSettled = false;
      const interactiveScale = p.interactiveResolutionScale ?? 1.0;
      this.resolutionScale = interactiveScale;
      this.configureViewportSize(false, interactiveScale, camFrame.rawMode === 1, true);
    } else if (camFrame.rawPrecisionChanged || precisionChanged) {
      const settledNow = this.viewportSizer.isDprSettled;
      const targetScale = settledNow
        ? (p.settledResolutionScale ?? 1.0)
        : (p.interactiveResolutionScale ?? 1.0);
      this.resolutionScale = targetScale;
      this.configureViewportSize(
        settledNow,
        targetScale,
        camFrame.rawMode === 1,
        !settledNow || this.screenDirty,
      );
    }

    if (!p.isInteracting && isStillSmoothing) {
      this.viewportSizer.clearDprSettleTimer();
    } else if (
      !p.isInteracting &&
      !isStillSmoothing &&
      !this.viewportSizer.isDprSettled &&
      this.viewportSizer.dprSettleTimer === null
    ) {
      this.armDprSettleTimer();
    }

    const { physW, physH } = this.viewportSizer.size;
    const { interactiveMat: activeInteractiveMat, accumMat: activeAccumMat } =
      this.pipelineManager.getActiveMaterials(effectivePrecisionMode);

    // 1. Direct interactive / smoothing / pre-DPR-settle / locked-repaint / screenDirty / waiting-for-pipeline pass
    if (wantsDirectBranch || mustWaitForPrecision) {
      this.setSettledRenderActive(
        mustWaitForPrecision && !isActivelyMoving && !p.isSettledQualityLocked,
      );
      this.accumScheduler.wasSettledPass = false;
      const uniforms = this.pipelineManager.uniforms;

      if (
        p.isSettledQualityLocked &&
        !isActivelyMoving &&
        this.viewportSizer.isDprSettled &&
        !mustWaitForPrecision
      ) {
        if (this.accumScheduler.accumValid && this.accumScheduler.accumRT) {
          this.pipelineManager.blitTexNode.value =
            this.accumScheduler.accumRT[this.accumScheduler.lastCompletedTarget].texture;
          mesh.material = this.pipelineManager.blitMat;
        } else {
          uniforms.uniformInteracting.value = 0.0;
          uniforms.uniformSettleTime.value = p.settleTimeRef.current;
          uniforms.uniformSampleIndex.value = 0;
          uniforms.uniformJitter.value.set(0, 0);
          mesh.material = activeInteractiveMat;
        }
        try {
          this.flushPendingCanvasResize(renderer);
          renderer.setScissorTest?.(false);
          renderer.setRenderTarget?.(null);
          resetRendererInfo(renderer);
          updateRendererNodeFrame(renderer);
          renderer.render(scene, camera);
          this.viewportSizer.hasPresentedFrame = true;
        } finally {
          mesh.material = activeInteractiveMat;
        }
        this.screenDirty = false;
        if (isStillSmoothing) {
          this.scheduleFrame();
        } else {
          this.lastFrameTime = null;
        }
        return;
      }

      this.accumScheduler.invalidate();
      if (mustWaitForPrecision && !p.isSettledQualityLocked) {
        p.settleTimeRef.current = 0;
      }

      const isSettledScreenDirtyDf64 =
        !isActivelyMoving &&
        this.viewportSizer.isDprSettled &&
        !p.isSettledQualityLocked &&
        effectivePrecisionMode === 1;
      const useScreenDirtyF32Preview =
        isSettledScreenDirtyDf64 &&
        camFrame.precisionDemand < 2000 &&
        this.pipelineManager.f32InteractiveReady;

      uniforms.uniformInteracting.value =
        isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision ? 1.0 : 0.0;
      uniforms.uniformSettleTime.value =
        isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision
          ? 0.0
          : p.settleTimeRef.current;
      uniforms.uniformSampleIndex.value = 0;
      uniforms.uniformJitter.value.set(0, 0);
      mesh.material = useScreenDirtyF32Preview
        ? this.pipelineManager.interactiveF32Mat
        : activeInteractiveMat;

      const measuredGpuDelta = this.lastInteractiveGpuDeltaSec;
      this.lastInteractiveGpuDeltaSec = 0;
      const queue =
        isActivelyMoving && !this.interactiveGpuProbeInFlight
          ? getRendererQueue(renderer)
          : null;
      const canProbeGpu = Boolean(queue && typeof queue.onSubmittedWorkDone === 'function');
      const gpuSubmitMs = canProbeGpu ? performance.now() : 0;

      try {
        this.flushPendingCanvasResize(renderer);
        renderer.setScissorTest?.(false);
        renderer.setRenderTarget?.(null);
        resetRendererInfo(renderer);
        updateRendererNodeFrame(renderer);
        renderer.render(scene, camera);
        this.viewportSizer.hasPresentedFrame = true;
      } finally {
        mesh.material = activeInteractiveMat;
      }
      this.screenDirty = false;

      if (canProbeGpu && queue?.onSubmittedWorkDone) {
        this.interactiveGpuProbeInFlight = true;
        const probeSession = this.rendererSession;
        queue.onSubmittedWorkDone().then(
          () => {
            if (this.rendererSession !== probeSession) return;
            this.interactiveGpuProbeInFlight = false;
            if (this.props.isVisible) {
              this.lastInteractiveGpuDeltaSec = Math.min(
                1.0,
                Math.max(0.001, (performance.now() - gpuSubmitMs) / 1000),
              );
            }
          },
          () => {
            if (this.rendererSession === probeSession) {
              this.interactiveGpuProbeInFlight = false;
            }
          },
        );
      }

      const reportedDelta = Math.min(1.0, Math.max(rawDelta, measuredGpuDelta));
      const isSyntheticFirstFrame = !hadPrevFrameClock && measuredGpuDelta <= 0;
      this.callbacks.onFrameTime?.(reportedDelta, isStillSmoothing, {
        mode: 'interactive',
        completedAccumulation: false,
        tileIndex: 0,
        tileCount: 1,
        sampleIndex: 0,
        targetSamples: 1,
        isMoving: isStillSmoothing,
        ...(isSyntheticFirstFrame ? { isSyntheticFirstFrame: true } : {}),
      });

      const latest = this.props;
      const shouldPauseWaitingForPipeline =
        mustWaitForPrecision && !isStillSmoothing && !latest.isInteracting;
      const shouldPauseWaitingForDprSettle =
        !isStillSmoothing &&
        !latest.isInteracting &&
        !this.viewportSizer.isDprSettled &&
        !this.screenDirty;
      if (
        !shouldPauseWaitingForPipeline &&
        !shouldPauseWaitingForDprSettle &&
        (isStillSmoothing || latest.isInteracting || !latest.isSettledQualityLocked)
      ) {
        this.scheduleFrame();
      } else {
        this.lastFrameTime = null;
      }
      return;
    }

    // 2. Settled progressive multi-pass ping-pong accumulation + scissor tiling
    const accumSig = buildAccumSignature({
      fractalType: p.fractalType,
      position: camFrame.position,
      focusDist: camFrame.focusDist,
      rotation: camFrame.rotation,
      precisionMode: effectivePrecisionMode,
      adaptiveSettledIterations: p.adaptiveSettledIterations,
      settledSteps: p.settledSteps,
      settledEpsilon: p.settledEpsilon,
      slicerEnabled: p.slicerEnabled,
      slicerOffset: p.slicerOffset,
      slicerAxis: p.slicerAxis,
      focalLength: camFrame.focalLength,
      param1: p.parameters.param1,
      param2: p.parameters.param2,
      param3: p.parameters.param3,
      baseColor: p.parameters.baseColor,
      accentColor: p.parameters.accentColor,
      renderConfig: p.renderConfig,
      physW,
      physH,
    });

    this.setSettledRenderActive(true);
    this.accumScheduler.renderSettledSlice({
      renderer,
      scene,
      camera,
      mesh,
      activeInteractiveMat,
      activeAccumMat,
      blitMat: this.pipelineManager.blitMat,
      uniforms: this.pipelineManager.uniforms,
      historyTexNode: this.pipelineManager.historyTexNode,
      blitTexNode: this.pipelineManager.blitTexNode,
      accumSig,
      fractalType: p.fractalType,
      effectivePrecisionMode,
      zoomVal: camFrame.zoomVal,
      physW,
      physH,
      settledTileCountProp: p.settledTileCount,
      targetSettledSamplesProp: p.targetSettledSamples,
      tier: this.tier,
      rawDelta,
      sessionToken: this.rendererSession,
      getCurrentSessionToken: () => this.rendererSession,
      isReady: () => this.isReady,
      isScreenDirty: () => this.screenDirty,
      isVisible: () => this.props.isVisible,
      isInteracting: () => this.props.isInteracting,
      isDprSettled: () => this.viewportSizer.isDprSettled,
      isSettledQualityLocked: () => Boolean(this.props.isSettledQualityLocked),
      flushPendingCanvasResize: this.flushPendingCanvasResize,
      onPresentedFrame: () => {
        this.viewportSizer.hasPresentedFrame = true;
      },
      setSettleTime: (progress) => {
        this.props.settleTimeRef.current = progress;
      },
      onFrameTime: (delta, meta) => {
        this.callbacks.onFrameTime?.(delta, false, meta);
      },
      onScheduleFrame: this.scheduleFrame,
      onResetFrameClock: () => {
        this.lastFrameTime = null;
      },
      onSettledIdle: () => {
        this.setSettledRenderActive(false);
      },
    });
  }

  /**
   * Initializes `WebGPURenderer`, ping-pong `RenderTarget`s, FMA probe, and pre-warming
   * for the provided `<canvas>` and container. Returns a cleanup function that tears down
   * the session's `RenderTarget`s, geometry, and renderer in strict order.
   */
  attachCanvas(canvas: HTMLCanvasElement, container: HTMLDivElement | null): () => void {
    this.canvasEl = canvas;
    this.containerEl = container;
    this.viewportSizer.resetForNewSession();
    this.accumScheduler.resetForNewSession();
    this.pipelineManager.resetSessionReadiness();
    this.warmAltFn = null;

    const sessionToken = ++this.rendererSession;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let localRenderer: WebGPURenderer | null = null;
    let geometry: THREE.PlaneGeometry | null = null;

    const startRenderer = () => {
      if (!active) return;

      const { width: initialWidth, height: initialHeight } = this.getViewportDims();
      const preInit = this.viewportSizer.computePreInitBuffer(
        initialWidth,
        initialHeight,
        window.devicePixelRatio,
        this.resolutionScale,
        this.cameraSmoother.precisionMode === 1,
        this.tier,
      );

      const r = new WebGPURenderer({ canvas, antialias: false, depth: false });
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      setDrawingBufferSizeFallback(r, preInit.safeW, preInit.safeH, preInit.dpr);

      localRenderer = r;
      this.renderer = r;

      const initTask = r.init();
      const chainPromise = initTask
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          if (this.initChain === chainPromise) {
            this.initChain = null;
          }
        });
      this.initChain = chainPromise;

      initTask
        .then(() => {
          if (!active) {
            stopInternalAnimationLoop(r);
            r.dispose?.();
            return;
          }

          stopInternalAnimationLoop(r);

          if (isWebGLBackend(r)) {
            this.isReady = false;
            this.callbacks.onReadyChange(false);
            this.callbacks.onStatusChange(
              'WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.',
              true,
            );
            r.dispose?.();
            if (localRenderer === r) localRenderer = null;
            if (this.renderer === r) this.renderer = null;
            return;
          }

          this.initFailureCount = 0;
          this.callbacks.onStatusChange('INITIALIZING WEBGPU...', false);

          let deviceLost = false;
          const device = getRendererDevice(r);
          if (device?.lost) {
            device.lost.then((info: any) => {
              deviceLost = true;
              if (!active || info?.reason === 'destroyed') return;
              console.warn(
                `WebGPU Device Lost: ${info?.message}. Reason: ${info?.reason}. Restarting renderer...`,
              );
              this.isReady = false;
              this.accumScheduler.settledSliceInFlight = false;
              this.accumScheduler.pendingSettledWake = false;
              this.setSettledRenderActive(false);
              this.interactiveGpuProbeInFlight = false;
              this.lastInteractiveGpuDeltaSec = 0;
              this.props.settleTimeRef.current = 0;
              this.cancelScheduledFrame();
              this.callbacks.onReadyChange(false);
              this.callbacks.onAccumulationInvalidated?.();
              this.callbacks.onStatusChange('WEBGPU DEVICE LOST. RESTARTING...', true);
              retryTimer = setTimeout(() => {
                if (active) this.callbacks.onRetry();
              }, 1000);
            });
          }

          const detectedTier = detectGpuTier(r);
          this.tier = detectedTier;
          this.callbacks.onTierDetected?.(detectedTier);

          const sessionActive = () =>
            active && !deviceLost && this.rendererSession === sessionToken;

          const setupPipelineAndCompile = (kernelMode: Df64KernelMode) => {
            if (!sessionActive()) return;
            this.pipelineManager.activateKernelMode(kernelMode);
            this.callbacks.onDf64KernelChange?.(kernelMode);

            geometry = new THREE.PlaneGeometry(2, 2);
            const initPrecision = this.cameraSmoother.precisionMode;
            const { interactiveMat: initInteractiveMat, accumMat: initAccumMat } =
              this.pipelineManager.getActiveMaterials(initPrecision);

            const mesh = new THREE.Mesh(geometry, initInteractiveMat);
            const scene = new THREE.Scene();
            scene.add(mesh);
            const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);

            this.mesh = mesh;
            this.scene = scene;
            this.camera = camera;

            const { width, height } = this.getViewportDims();
            const initBuf = this.viewportSizer.computePreInitBuffer(
              width,
              height,
              window.devicePixelRatio,
              this.resolutionScale,
              initPrecision === 1,
              detectedTier,
            );

            setDrawingBufferSizeFallback(r, initBuf.safeW, initBuf.safeH, initBuf.dpr);
            this.pipelineManager.uniforms.uniformResolution.value.set(
              initBuf.physW,
              initBuf.physH,
            );

            const useFloat32 =
              detectedTier.useFloat32Accum && hasRendererFeature(r, 'float32-filterable');
            const rtOptions = createAccumRtOptions(useFloat32);
            const rt0 = this.accumScheduler.initTargets(
              r,
              initBuf.physW,
              initBuf.physH,
              rtOptions,
              this.pipelineManager.historyTexNode,
              this.pipelineManager.blitTexNode,
            );
            this.screenDirty = true;

            this.viewportSizer.recordInitialConfigured(
              width,
              height,
              initBuf.dpr,
              initBuf.physW,
              initBuf.physH,
              initBuf.safeW,
              initBuf.safeH,
            );
            this.callbacks.onDprChange?.(initBuf.dpr);

            this.warmAltFn = () => {
              this.pipelineManager.warmAltPipelines({
                renderer: r,
                camera,
                geometry,
                rtOptions,
                initInteractiveMat,
                sessionActive,
                isReady: () => this.isReady,
                getCurrentPrecisionMode: () => this.cameraSmoother.precisionMode,
                getForceInteractiveF32: () => Boolean(this.props.forceInteractiveF32),
                isVisible: () => this.props.isVisible,
                onAltAccumInvalidated: () => {
                  this.accumScheduler.invalidate({ clearSignature: true });
                  if (
                    this.props.isInteracting ||
                    !this.viewportSizer.isDprSettled ||
                    !this.viewportSizer.hasPresentedFrame
                  ) {
                    this.screenDirty = true;
                  }
                  if (this.props.isSettledQualityLocked) {
                    this.callbacks.onAccumulationInvalidated?.();
                  }
                },
                onScheduleFrame: this.scheduleFrame,
              });
            };

            this.pipelineManager.compileInitialPipelines({
              renderer: r,
              scene,
              camera,
              mesh,
              initInteractiveMat,
              initAccumMat,
              rt0,
              sessionActive,
              onFinishReady: () => {
                if (!sessionActive()) return;
                this.isReady = true;
                this.lastFrameTime = null;
                this.callbacks.onReadyChange(true);
                this.scheduleFrame();
              },
            });
          };

          if (canProbeHardwareFma(device)) {
            void probeHardwareFmaKernel(device).then(setupPipelineAndCompile);
          } else {
            setupPipelineAndCompile('split');
          }
        })
        .catch((err) => {
          if (!active) return;
          console.error('WebGPU Initialization Failed:', err);
          const hasWebGpuApi =
            typeof navigator !== 'undefined' && Boolean((navigator as { gpu?: unknown }).gpu);
          if (!hasWebGpuApi) {
            this.callbacks.onStatusChange(
              'WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.',
              true,
            );
            return;
          }
          this.initFailureCount += 1;
          if (this.initFailureCount > MAX_INIT_RETRIES) {
            this.callbacks.onStatusChange(
              'WEBGPU INITIALIZATION FAILED. PLEASE RELOAD OR CHECK BROWSER SETTINGS.',
              true,
            );
            return;
          }
          this.callbacks.onStatusChange('WEBGPU INITIALIZATION FAILED. RETRYING...', true);
          retryTimer = setTimeout(() => {
            if (active) this.callbacks.onRetry();
          }, 3000);
        });
    };

    if (this.initChain !== null) {
      this.initChain.then(() => {
        if (active) startRenderer();
      });
    } else {
      startRenderer();
    }

    return () => {
      active = false;
      this.isReady = false;
      this.viewportSizer.resetForNewSession();
      this.accumScheduler.resetForNewSession();
      this.setSettledRenderActive(false);
      this.lastFrameTime = null;
      this.interactiveGpuProbeInFlight = false;
      this.lastInteractiveGpuDeltaSec = 0;
      this.warmAltFn = null;
      this.pipelineManager.resetSessionReadiness();
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      this.cancelScheduledFrame();
      this.accumScheduler.disposeTargets(
        this.pipelineManager.historyTexNode,
        this.pipelineManager.blitTexNode,
        this.pipelineManager.placeholderTex,
      );
      geometry?.dispose();
      this.mesh = null;
      this.scene = null;
      this.camera = null;
      safeDisposeRenderer(localRenderer);
      if (this.renderer === localRenderer) {
        this.renderer = null;
      }
      this.callbacks.onReadyChange(false);
    };
  }

  /**
   * Final teardown called on component unmount strictly after `attachCanvas`'s cleanup
   * has disposed `accumRT` and `WebGPURenderer`.
   */
  dispose(): void {
    this.setSettledRenderActive(false);
    this.viewportSizer.clearDprSettleTimer();
    this.cancelScheduledFrame();
    this.pipelineManager.dispose();
  }
}
