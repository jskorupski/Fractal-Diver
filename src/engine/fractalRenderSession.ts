/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { getFractalDefinition } from '../fractals/catalog';
import { computePrecisionMode, splitVec3To3Limbs, type Vec3Tuple } from '../utils/cpuFractalDE';
import { isSplitDf64Kernel } from '../utils/dpr';
import {
  buildAccumSignature,
  createAccumRtOptions,
  createFullscreenTriangleGeometry,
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
  MAX_SPLIT_F32_FALLBACK_DPR,
  MAX_SPLIT_F32_FALLBACK_ZOOM,
  type FrameTimeSliceMeta,
} from './performanceController';
import { CameraSmoother, resolveTargetCamera } from './cameraSmoother';
import { ViewportSizer } from './viewportSizer';
import { PipelineManager } from './pipelineManager';
import { AccumScheduler, type SettledSliceRenderContext } from './accumScheduler';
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
export const INTERACTIVE_GPU_PROBE_TIMEOUT_MS = 1500;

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
  onWebGpuUnavailableChange?: (unavailable: boolean) => void;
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
  private pipelineManager: PipelineManager;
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
  private deviceLostCount = 0;
  private healthyFramesSinceInit = 0;
  private pendingHiddenRetry = false;
  private rendererSession = 0;
  private initChain: Promise<void> | null = null;
  private pendingDisposePromise: Promise<void> | null = null;
  private disposed = false;
  private disposeEpoch = 0;
  private warmModeFn: ((fractalType: number, mode: 0 | 1) => void) | null = null;
  private interactiveGpuProbeInFlight = false;
  private interactiveGpuProbeStartMs = 0;
  private lastInteractiveGpuDeltaSec = 0;
  private interactiveGpuProbeGen = 0;
  private settledRenderActive = false;

  private offscreenTilePending = false;
  private offscreenTileToken = 0;
  private offscreenTileTimer: ReturnType<typeof setTimeout> | null = null;
  private offscreenTileChannel: MessageChannel | null = null;
  private lastRafYieldMs = -1;

  // Scratch inputs to avoid per-frame object churn
  private readonly prepareInputScratch: {
    cameraPosition?: Vec3Tuple;
    focusDist?: number;
    zoom?: number;
    offset?: THREE.Vector3;
    rotation: THREE.Quaternion;
    fractalType: number;
    focalLength?: number;
    cameraJumpId?: number;
    wallSlideId?: number;
  };
  private readonly advanceInputScratch = {
    isInteracting: false,
    interactionType: 0,
    wallSlideId: undefined as number | undefined,
  };
  private readonly precisionInputScratch: {
    fractalType: number;
    rawMode: 0 | 1;
    precisionDemand: number;
    zoomVal: number;
    forceInteractiveF32: boolean;
    maxF32FallbackZoom: number;
    isActivelyMoving: boolean;
    wantsDirectBranch: boolean;
    onWarmMode: (targetFractal: number, targetMode: 0 | 1) => void;
  };
  private readonly uniformWriteScratch: {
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
  };

  // Cached accumSig inputs across settled tiles
  private cachedAccumSig = '';
  private sigFractalType = -1;
  private sigPosX = Number.NaN;
  private sigPosY = Number.NaN;
  private sigPosZ = Number.NaN;
  private sigFocusDist = Number.NaN;
  private sigRotX = Number.NaN;
  private sigRotY = Number.NaN;
  private sigRotZ = Number.NaN;
  private sigRotW = Number.NaN;
  private sigPrecisionMode = -1;
  private sigSettledIters = -1;
  private sigSettledSteps = -1;
  private sigSettledEps = Number.NaN;
  private sigSlicerEnabled = false;
  private sigSlicerOffset = Number.NaN;
  private sigSlicerAxis = -1;
  private sigFocalLength = Number.NaN;
  private sigParam1 = Number.NaN;
  private sigParam2 = Number.NaN;
  private sigParam3 = Number.NaN;
  private sigBaseColor: string | undefined = undefined;
  private sigAccentColor: string | undefined = undefined;
  private sigRenderConfig: RenderConfig | undefined = undefined;
  private sigPhysW = -1;
  private sigPhysH = -1;

  // Cached last direct interactive render snapshot for pointer-up skip
  private hasLastDirectRender = false;
  private directFractalType = -1;
  private directPosX = Number.NaN;
  private directPosY = Number.NaN;
  private directPosZ = Number.NaN;
  private directFocusDist = Number.NaN;
  private directRotX = Number.NaN;
  private directRotY = Number.NaN;
  private directRotZ = Number.NaN;
  private directRotW = Number.NaN;
  private directPrecisionMode = -1;
  private directAdaptiveIters = -1;
  private directInteractiveSteps = -1;
  private directInteractiveEps = Number.NaN;
  private directSlicerEnabled = false;
  private directSlicerOffset = Number.NaN;
  private directSlicerAxis = -1;
  private directFocalLength = Number.NaN;
  private directParam1 = Number.NaN;
  private directParam2 = Number.NaN;
  private directParam3 = Number.NaN;
  private directBaseColor: string | undefined = undefined;
  private directAccentColor: string | undefined = undefined;
  private directRenderConfig: RenderConfig | undefined = undefined;
  private directPhysW = -1;
  private directPhysH = -1;
  private df64KernelMode: Df64KernelMode | null = null;

  // Cached last locked blit inputs to skip redundant repaints on unrelated prop churn
  private hasLastLockedRender = false;
  private lockedFractalType = -1;
  private lockedPosX = Number.NaN;
  private lockedPosY = Number.NaN;
  private lockedPosZ = Number.NaN;
  private lockedFocusDist = Number.NaN;
  private lockedRotX = Number.NaN;
  private lockedRotY = Number.NaN;
  private lockedRotZ = Number.NaN;
  private lockedRotW = Number.NaN;
  private lockedPrecisionMode = -1;
  private lockedSettledIters = -1;
  private lockedSettledSteps = -1;
  private lockedSettledEps = Number.NaN;
  private lockedSlicerEnabled = false;
  private lockedSlicerOffset = Number.NaN;
  private lockedSlicerAxis = -1;
  private lockedFocalLength = Number.NaN;
  private lockedParam1 = Number.NaN;
  private lockedParam2 = Number.NaN;
  private lockedParam3 = Number.NaN;
  private lockedBaseColor: string | undefined = undefined;
  private lockedAccentColor: string | undefined = undefined;
  private lockedRenderConfig: RenderConfig | undefined = undefined;
  private lockedPhysW = -1;
  private lockedPhysH = -1;
  private lockedAccumValid = false;
  private lockedLastTarget = -1;

  private readonly interactiveMetaScratch: FrameTimeSliceMeta = {
    mode: 'interactive',
    completedAccumulation: false,
    tileIndex: 0,
    tileCount: 1,
    sampleIndex: 0,
    targetSamples: 1,
    isMoving: false,
  };
  private settledSliceCtxScratch: SettledSliceRenderContext | null = null;

  // Pre-bound callbacks for AccumScheduler
  private readonly getCurrentSessionTokenBound = () => this.rendererSession;
  private readonly isReadyBound = () => this.isReady;
  private readonly isScreenDirtyBound = () => this.screenDirty;
  private readonly isVisibleBound = () => this.props.isVisible;
  private readonly isInteractingBound = () => this.props.isInteracting;
  private readonly isDprSettledBound = () => this.viewportSizer.isDprSettled;
  private readonly isSettledQualityLockedBound = () => Boolean(this.props.isSettledQualityLocked);
  private buildUniformInit(p: FractalRenderSessionProps) {
    const initCam = resolveTargetCamera(p);
    const initLimbs = splitVec3To3Limbs(initCam.position);
    const initZoom = 5.0 / initCam.focusDist;
    const initW = (typeof window !== 'undefined' ? window.innerWidth : 1) || 1;
    const initH = (typeof window !== 'undefined' ? window.innerHeight : 1) || 1;
    return {
      width: initW,
      height: initH,
      fractalType: p.fractalType,
      hi: initLimbs.hi,
      lo: initLimbs.lo,
      sub: initLimbs.sub,
      worldScale: initCam.focusDist / 5.0,
      log2Zoom: Math.log2(initZoom),
      rotation: this.cameraSmoother.smoothedRotation,
      precisionMode: this.cameraSmoother.precisionMode,
      interacting: p.isInteracting ? 1.0 : 0.0,
      interactionType: p.interactionType,
      adaptiveIterations: p.adaptiveIterations,
      adaptiveSettledIterations: p.adaptiveSettledIterations,
      settleTime: p.settleTimeRef.current,
      interactiveSteps: p.interactiveSteps,
      settledSteps: p.settledSteps,
      interactiveEpsilon: p.interactiveEpsilon,
      settledEpsilon: p.settledEpsilon,
      slicerEnabled: p.slicerEnabled,
      slicerOffset: p.slicerOffset,
      slicerAxis: p.slicerAxis,
      param0: this.cameraSmoother.smoothedFocalLength,
      param1: p.parameters.param1,
      param2: p.parameters.param2,
      param3: p.parameters.param3,
      baseColor: p.parameters.baseColor,
      accentColor: p.parameters.accentColor,
      renderConfig: p.renderConfig,
    };
  }

  private recordHealthyFrame(): void {
    if (this.deviceLostCount > 0) {
      this.healthyFramesSinceInit += 1;
      if (this.healthyFramesSinceInit >= 10) {
        this.deviceLostCount = 0;
        this.healthyFramesSinceInit = 0;
      }
    }
  }

  private readonly onPresentedFrameBound = () => {
    this.viewportSizer.hasPresentedFrame = true;
    this.recordHealthyFrame();
  };
  private readonly setSettleTimeBound = (progress: number) => {
    this.props.settleTimeRef.current = progress;
  };
  private readonly onFrameTimeBound = (delta: number, meta: FrameTimeSliceMeta) => {
    this.callbacks.onFrameTime?.(delta, false, meta);
  };
  private readonly onResetFrameClockBound = () => {
    this.lastFrameTime = null;
  };
  private readonly onSettledIdleBound = () => {
    this.setSettledRenderActive(false);
  };
  private readonly onWarmModeBound = (targetFractal: number, targetMode: 0 | 1) => {
    this.warmModeFn?.(targetFractal, targetMode);
  };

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

    this.pipelineManager = new PipelineManager(this.buildUniformInit(initialProps));

    this.prepareInputScratch = {
      cameraPosition: initialProps.cameraPosition,
      focusDist: initialProps.focusDist,
      zoom: initialProps.zoom,
      offset: initialProps.offset,
      rotation: initialProps.rotation,
      fractalType: initialProps.fractalType,
      focalLength: initialProps.focalLength,
      cameraJumpId: initialProps.cameraJumpId,
      wallSlideId: initialProps.wallSlideId,
    };
    this.precisionInputScratch = {
      fractalType: initialProps.fractalType,
      rawMode: this.cameraSmoother.precisionMode,
      precisionDemand: 1,
      zoomVal: initZoom,
      forceInteractiveF32: Boolean(initialProps.forceInteractiveF32),
      maxF32FallbackZoom: MAX_F32_FALLBACK_ZOOM,
      isActivelyMoving: false,
      wantsDirectBranch: true,
      onWarmMode: this.onWarmModeBound,
    };
    this.uniformWriteScratch = {
      fractalType: initialProps.fractalType,
      hi: initLimbs.hi,
      lo: initLimbs.lo,
      sub: initLimbs.sub,
      worldScale: initCam.focusDist / 5.0,
      log2Zoom: Math.log2(initZoom),
      rotation: this.cameraSmoother.smoothedRotation,
      precisionMode: this.cameraSmoother.precisionMode,
      interactionType: initialProps.interactionType,
      adaptiveIterations: initialProps.adaptiveIterations,
      adaptiveSettledIterations: initialProps.adaptiveSettledIterations,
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
    };
  }

  get initialDf64(): boolean {
    return this.cameraSmoother.precisionMode === 1;
  }

  hasWarmedAlt(): boolean {
    return this.pipelineManager.hasWarmedAltFor(
      this.props.fractalType,
      this.cameraSmoother.precisionMode,
    );
  }

  warmAltPipelines(): void {
    const altMode: 0 | 1 = this.cameraSmoother.precisionMode === 1 ? 0 : 1;
    this.warmModeFn?.(this.props.fractalType, altMode);
  }

  syncProps(nextProps: FractalRenderSessionProps, nextCallbacks: FractalRenderSessionCallbacks): void {
    this.props = nextProps;
    this.callbacks = nextCallbacks;
    if (nextProps.isInteracting || nextProps.isSettledQualityLocked || !nextProps.isVisible) {
      this.cancelOffscreenTileWake();
    }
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

  private resetInteractiveGpuProbe(): void {
    this.interactiveGpuProbeGen += 1;
    this.interactiveGpuProbeInFlight = false;
    this.interactiveGpuProbeStartMs = 0;
    this.lastInteractiveGpuDeltaSec = 0;
  }

  onFractalTypeChanged(): void {
    this.accumScheduler.invalidate();
    this.hasLastDirectRender = false;
    this.hasLastLockedRender = false;
    this.resetInteractiveGpuProbe();
    this.screenDirty = true;
    if (this.isReady) {
      const targetCam = resolveTargetCamera(this.props);
      const targetMode = computePrecisionMode(
        targetCam.position,
        5.0 / targetCam.focusDist,
        0,
      );
      this.warmModeFn?.(this.props.fractalType, targetMode);
    }
  }

  onRenderPropsChanged(isVisible: boolean): void {
    if (isVisible) {
      this.accumScheduler.noteVisible();
      if (this.pendingHiddenRetry && !this.disposed && !this.isReady) {
        this.pendingHiddenRetry = false;
        this.callbacks.onRetry();
        return;
      }
      if (this.props.isInteracting || this.props.isSettledQualityLocked) {
        this.cancelOffscreenTileWake();
        this.setSettledRenderActive(false);
      }
      this.scheduleFrame();
    } else {
      this.accumScheduler.noteHidden();
      this.setSettledRenderActive(false);
      this.lastFrameTime = null;
      this.lastRafYieldMs = -1;
      this.hasLastDirectRender = false;
      this.hasLastLockedRender = false;
      this.resetInteractiveGpuProbe();
      this.cancelScheduledFrame();
    }
  }

  onSettledLockChanged(isSettledQualityLocked: boolean | undefined, isVisible: boolean): void {
    if (isSettledQualityLocked || !isVisible) {
      this.cancelOffscreenTileWake();
      this.setSettledRenderActive(false);
    }
    if (!isSettledQualityLocked && isVisible && this.isReady) {
      this.scheduleFrame();
    }
  }

  syncInteractionDpr(): void {
    if (!this.isReady) return;
    if (this.props.isInteracting) {
      this.cancelOffscreenTileWake();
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

  private cancelOffscreenTileWake(): void {
    this.offscreenTilePending = false;
    this.offscreenTileToken += 1;
    if (this.offscreenTileTimer !== null) {
      clearTimeout(this.offscreenTileTimer);
      this.offscreenTileTimer = null;
    }
  }

  private closeOffscreenTileChannel(): void {
    if (this.offscreenTileChannel) {
      this.offscreenTileChannel.port1.onmessage = null;
      this.offscreenTileChannel.port1.close?.();
      this.offscreenTileChannel.port2.close?.();
      this.offscreenTileChannel = null;
    }
  }

  private cancelScheduledFrame(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.cancelOffscreenTileWake();
  }

  scheduleFrame = (): void => {
    if (!this.isReady || !this.props.isVisible || this.rafId !== null) {
      return;
    }
    this.cancelOffscreenTileWake();
    this.rafId = window.requestAnimationFrame((timestamp) => {
      this.rafId = null;
      this.lastRafYieldMs = performance.now();
      this.renderFrame(timestamp, false);
    });
  };

  scheduleNextTile = (): void => {
    if (
      !this.isReady ||
      !this.props.isVisible ||
      this.props.isInteracting ||
      this.props.isSettledQualityLocked ||
      this.rafId !== null ||
      this.offscreenTilePending
    ) {
      return;
    }
    const nowMs = performance.now();
    if (this.lastRafYieldMs < 0 || nowMs - this.lastRafYieldMs >= 48) {
      this.scheduleFrame();
      return;
    }
    this.offscreenTilePending = true;
    const token = ++this.offscreenTileToken;
    if (typeof MessageChannel !== 'undefined') {
      if (!this.offscreenTileChannel) {
        const ch = new MessageChannel();
        ch.port1.onmessage = (ev: MessageEvent<number>) => {
          if (!this.offscreenTilePending || ev.data !== this.offscreenTileToken) return;
          this.offscreenTilePending = false;
          this.renderFrame(performance.now(), true);
        };
        this.offscreenTileChannel = ch;
      }
      this.offscreenTileChannel.port2.postMessage(token);
    } else {
      this.offscreenTileTimer = setTimeout(() => {
        this.offscreenTileTimer = null;
        if (!this.offscreenTilePending || token !== this.offscreenTileToken) return;
        this.offscreenTilePending = false;
        this.renderFrame(performance.now(), true);
      }, 0);
    }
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
      isSplitKernel: isSplitDf64Kernel(this.df64KernelMode),
      tier: this.tier,
      isInteracting: this.props.isInteracting,
      applyCanvasImmediately,
    });
    if (!res.changed) return false;
    if (!settled) {
      this.resetInteractiveGpuProbe();
    }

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
      this.hasLastDirectRender = false;
      this.hasLastLockedRender = false;
    }

    this.callbacks.onDprChange?.(res.dpr);
    return true;
  }

  private matchesLastDirectRender(
    p: FractalRenderSessionProps,
    camFrame: {
      position: Vec3Tuple;
      focusDist: number;
      rotation: THREE.Quaternion;
      focalLength: number;
    },
    effectivePrecisionMode: 0 | 1,
    physW: number,
    physH: number,
  ): boolean {
    return (
      this.hasLastDirectRender &&
      this.directFractalType === Math.floor(p.fractalType) &&
      this.directPosX === camFrame.position[0] &&
      this.directPosY === camFrame.position[1] &&
      this.directPosZ === camFrame.position[2] &&
      this.directFocusDist === camFrame.focusDist &&
      this.directRotX === camFrame.rotation.x &&
      this.directRotY === camFrame.rotation.y &&
      this.directRotZ === camFrame.rotation.z &&
      this.directRotW === camFrame.rotation.w &&
      this.directPrecisionMode === effectivePrecisionMode &&
      this.directAdaptiveIters === p.adaptiveIterations &&
      this.directInteractiveSteps === p.interactiveSteps &&
      this.directInteractiveEps === p.interactiveEpsilon &&
      this.directSlicerEnabled === p.slicerEnabled &&
      this.directSlicerOffset === p.slicerOffset &&
      this.directSlicerAxis === Math.floor(p.slicerAxis) &&
      this.directFocalLength === camFrame.focalLength &&
      this.directParam1 === p.parameters.param1 &&
      this.directParam2 === p.parameters.param2 &&
      this.directParam3 === p.parameters.param3 &&
      this.directBaseColor === (p.parameters.baseColor || '#ffffff') &&
      this.directAccentColor === (p.parameters.accentColor || '#ffffff') &&
      this.directRenderConfig === p.renderConfig &&
      this.directPhysW === physW &&
      this.directPhysH === physH
    );
  }

  private recordLastDirectRender(
    p: FractalRenderSessionProps,
    camFrame: {
      position: Vec3Tuple;
      focusDist: number;
      rotation: THREE.Quaternion;
      focalLength: number;
    },
    effectivePrecisionMode: 0 | 1,
    physW: number,
    physH: number,
  ): void {
    this.hasLastDirectRender = true;
    this.directFractalType = Math.floor(p.fractalType);
    this.directPosX = camFrame.position[0];
    this.directPosY = camFrame.position[1];
    this.directPosZ = camFrame.position[2];
    this.directFocusDist = camFrame.focusDist;
    this.directRotX = camFrame.rotation.x;
    this.directRotY = camFrame.rotation.y;
    this.directRotZ = camFrame.rotation.z;
    this.directRotW = camFrame.rotation.w;
    this.directPrecisionMode = effectivePrecisionMode;
    this.directAdaptiveIters = p.adaptiveIterations;
    this.directInteractiveSteps = p.interactiveSteps;
    this.directInteractiveEps = p.interactiveEpsilon;
    this.directSlicerEnabled = p.slicerEnabled;
    this.directSlicerOffset = p.slicerOffset;
    this.directSlicerAxis = Math.floor(p.slicerAxis);
    this.directFocalLength = camFrame.focalLength;
    this.directParam1 = p.parameters.param1;
    this.directParam2 = p.parameters.param2;
    this.directParam3 = p.parameters.param3;
    this.directBaseColor = p.parameters.baseColor || '#ffffff';
    this.directAccentColor = p.parameters.accentColor || '#ffffff';
    this.directRenderConfig = p.renderConfig;
    this.directPhysW = physW;
    this.directPhysH = physH;
  }

  private getOrBuildAccumSig(
    p: FractalRenderSessionProps,
    camFrame: {
      position: Vec3Tuple;
      focusDist: number;
      rotation: THREE.Quaternion;
      focalLength: number;
    },
    effectivePrecisionMode: 0 | 1,
    physW: number,
    physH: number,
  ): string {
    const fType = Math.floor(p.fractalType);
    const sAxis = Math.floor(p.slicerAxis);
    const baseHex = p.parameters.baseColor || '#ffffff';
    const accentHex = p.parameters.accentColor || '#ffffff';
    if (
      this.cachedAccumSig &&
      this.sigFractalType === fType &&
      this.sigPosX === camFrame.position[0] &&
      this.sigPosY === camFrame.position[1] &&
      this.sigPosZ === camFrame.position[2] &&
      this.sigFocusDist === camFrame.focusDist &&
      this.sigRotX === camFrame.rotation.x &&
      this.sigRotY === camFrame.rotation.y &&
      this.sigRotZ === camFrame.rotation.z &&
      this.sigRotW === camFrame.rotation.w &&
      this.sigPrecisionMode === effectivePrecisionMode &&
      this.sigSettledIters === p.adaptiveSettledIterations &&
      this.sigSettledSteps === p.settledSteps &&
      this.sigSettledEps === p.settledEpsilon &&
      this.sigSlicerEnabled === p.slicerEnabled &&
      this.sigSlicerOffset === p.slicerOffset &&
      this.sigSlicerAxis === sAxis &&
      this.sigFocalLength === camFrame.focalLength &&
      this.sigParam1 === p.parameters.param1 &&
      this.sigParam2 === p.parameters.param2 &&
      this.sigParam3 === p.parameters.param3 &&
      this.sigBaseColor === baseHex &&
      this.sigAccentColor === accentHex &&
      this.sigRenderConfig === p.renderConfig &&
      this.sigPhysW === physW &&
      this.sigPhysH === physH
    ) {
      return this.cachedAccumSig;
    }
    const sig = buildAccumSignature({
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
    this.cachedAccumSig = sig;
    this.sigFractalType = fType;
    this.sigPosX = camFrame.position[0];
    this.sigPosY = camFrame.position[1];
    this.sigPosZ = camFrame.position[2];
    this.sigFocusDist = camFrame.focusDist;
    this.sigRotX = camFrame.rotation.x;
    this.sigRotY = camFrame.rotation.y;
    this.sigRotZ = camFrame.rotation.z;
    this.sigRotW = camFrame.rotation.w;
    this.sigPrecisionMode = effectivePrecisionMode;
    this.sigSettledIters = p.adaptiveSettledIterations;
    this.sigSettledSteps = p.settledSteps;
    this.sigSettledEps = p.settledEpsilon;
    this.sigSlicerEnabled = p.slicerEnabled;
    this.sigSlicerOffset = p.slicerOffset;
    this.sigSlicerAxis = sAxis;
    this.sigFocalLength = camFrame.focalLength;
    this.sigParam1 = p.parameters.param1;
    this.sigParam2 = p.parameters.param2;
    this.sigParam3 = p.parameters.param3;
    this.sigBaseColor = baseHex;
    this.sigAccentColor = accentHex;
    this.sigRenderConfig = p.renderConfig;
    this.sigPhysW = physW;
    this.sigPhysH = physH;
    return sig;
  }

  private renderFrame(timestamp?: number, isOffscreenTileWake = false): void {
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

    if (isOffscreenTileWake && (p.isInteracting || p.isSettledQualityLocked)) {
      return;
    }

    const now =
      typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : performance.now();

    const prepIn = this.prepareInputScratch;
    prepIn.cameraPosition = p.cameraPosition;
    prepIn.focusDist = p.focusDist;
    prepIn.zoom = p.zoom;
    prepIn.offset = p.offset;
    prepIn.rotation = p.rotation;
    prepIn.fractalType = p.fractalType;
    prepIn.focalLength = p.focalLength;
    prepIn.cameraJumpId = p.cameraJumpId;
    prepIn.wallSlideId = p.wallSlideId;
    const prepared = this.cameraSmoother.prepareFrame(prepIn);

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

    const advIn = this.advanceInputScratch;
    advIn.isInteracting = p.isInteracting;
    advIn.interactionType = p.interactionType;
    advIn.wallSlideId = p.wallSlideId;
    const camFrame = this.cameraSmoother.advanceFrame(prepared, advIn, rawDelta);

    if (camFrame.df64Changed) {
      this.callbacks.onPrecisionModeChange?.(camFrame.isDf64Now);
    }

    // Transition settled -> interactive DPR before evaluating isSplitMobileEmergency
    // so Frame 1 never reads stale settled lastConfigured.dpr above 10k×.
    if ((p.isInteracting || isStillSmoothing) && this.viewportSizer.isDprSettled) {
      this.viewportSizer.clearDprSettleTimer();
      this.viewportSizer.isDprSettled = false;
      const interactiveScale = p.interactiveResolutionScale ?? 1.0;
      this.resolutionScale = interactiveScale;
      this.configureViewportSize(false, interactiveScale, camFrame.rawMode === 1, true);
    }

    const precIn = this.precisionInputScratch;
    precIn.fractalType = p.fractalType;
    precIn.rawMode = camFrame.rawMode;
    precIn.precisionDemand = camFrame.precisionDemand;
    precIn.zoomVal = camFrame.zoomVal;
    precIn.forceInteractiveF32 = Boolean(p.forceInteractiveF32);
    const activeDef = getFractalDefinition(p.fractalType);
    const isSplitMobileEmergency =
      isSplitDf64Kernel(this.df64KernelMode) &&
      (this.tier.id === 'mobile-high' || this.tier.id === 'mobile-low') &&
      this.viewportSizer.lastConfigured !== null &&
      this.viewportSizer.lastConfigured.dpr <= MAX_SPLIT_F32_FALLBACK_DPR + 1e-6;
    precIn.maxF32FallbackZoom = !activeDef.perfProfile.allowDeepInteractiveF32
      ? 0
      : isSplitMobileEmergency
        ? MAX_SPLIT_F32_FALLBACK_ZOOM + 1e-6
        : MAX_F32_FALLBACK_ZOOM;
    precIn.isActivelyMoving = isActivelyMoving;
    precIn.wantsDirectBranch = wantsDirectBranch;
    const { effectivePrecisionMode, mustWaitForPrecision, mustWaitForFractal } =
      this.pipelineManager.resolvePrecisionAndTriggerWarmup(precIn);

    const uIn = this.uniformWriteScratch;
    uIn.fractalType = p.fractalType;
    uIn.hi = camFrame.limbs.hi;
    uIn.lo = camFrame.limbs.lo;
    uIn.sub = camFrame.limbs.sub;
    uIn.worldScale = camFrame.focusDist / 5.0;
    uIn.log2Zoom = Math.log2(camFrame.zoomVal);
    uIn.rotation = camFrame.rotation;
    uIn.precisionMode = effectivePrecisionMode;
    uIn.interactionType = p.interactionType;
    uIn.adaptiveIterations = p.adaptiveIterations;
    uIn.adaptiveSettledIterations = p.adaptiveSettledIterations;
    uIn.interactiveSteps = p.interactiveSteps;
    uIn.settledSteps = p.settledSteps;
    uIn.interactiveEpsilon = p.interactiveEpsilon;
    uIn.settledEpsilon = p.settledEpsilon;
    uIn.slicerEnabled = p.slicerEnabled;
    uIn.slicerOffset = p.slicerOffset;
    uIn.slicerAxis = p.slicerAxis;
    uIn.param0 = camFrame.focalLength;
    uIn.param1 = p.parameters.param1;
    uIn.param2 = p.parameters.param2;
    uIn.param3 = p.parameters.param3;
    uIn.baseColor = p.parameters.baseColor;
    uIn.accentColor = p.parameters.accentColor;
    uIn.renderConfig = p.renderConfig;
    writeFractalUniforms(this.pipelineManager.uniforms, uIn);

    const precisionChanged = effectivePrecisionMode !== this.lastEffectivePrecisionMode;
    this.lastEffectivePrecisionMode = effectivePrecisionMode;
    if (camFrame.rawPrecisionChanged || precisionChanged) {
      const settledNow = this.viewportSizer.isDprSettled;
      if (!settledNow) {
        this.resetInteractiveGpuProbe();
      }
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
    if (mustWaitForFractal) {
      this.accumScheduler.invalidate();
      this.hasLastDirectRender = false;
      this.accumScheduler.wasSettledPass = false;
      if (!p.isSettledQualityLocked) {
        p.settleTimeRef.current = 0;
      }
      this.setSettledRenderActive(!isActivelyMoving && !p.isSettledQualityLocked);
      this.lastFrameTime = null;
      return;
    }

    const { interactiveMat: activeInteractiveMat, accumMat: activeAccumMat } =
      this.pipelineManager.getActiveMaterials(p.fractalType, effectivePrecisionMode);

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
        this.hasLastDirectRender = false;
        const fType = Math.floor(p.fractalType);
        const sAxis = Math.floor(p.slicerAxis);
        const baseHex = p.parameters.baseColor || '#ffffff';
        const accentHex = p.parameters.accentColor || '#ffffff';
        const accumValidNow = Boolean(this.accumScheduler.accumValid && this.accumScheduler.accumRT);
        const lastTargetNow = this.accumScheduler.lastCompletedTarget;
        if (
          !this.screenDirty &&
          this.viewportSizer.hasPresentedFrame &&
          this.hasLastLockedRender &&
          this.lockedFractalType === fType &&
          this.lockedPosX === camFrame.position[0] &&
          this.lockedPosY === camFrame.position[1] &&
          this.lockedPosZ === camFrame.position[2] &&
          this.lockedFocusDist === camFrame.focusDist &&
          this.lockedRotX === camFrame.rotation.x &&
          this.lockedRotY === camFrame.rotation.y &&
          this.lockedRotZ === camFrame.rotation.z &&
          this.lockedRotW === camFrame.rotation.w &&
          this.lockedPrecisionMode === effectivePrecisionMode &&
          this.lockedSettledIters === p.adaptiveSettledIterations &&
          this.lockedSettledSteps === p.settledSteps &&
          this.lockedSettledEps === p.settledEpsilon &&
          this.lockedSlicerEnabled === p.slicerEnabled &&
          this.lockedSlicerOffset === p.slicerOffset &&
          this.lockedSlicerAxis === sAxis &&
          this.lockedFocalLength === camFrame.focalLength &&
          this.lockedParam1 === p.parameters.param1 &&
          this.lockedParam2 === p.parameters.param2 &&
          this.lockedParam3 === p.parameters.param3 &&
          this.lockedBaseColor === baseHex &&
          this.lockedAccentColor === accentHex &&
          this.lockedRenderConfig === p.renderConfig &&
          this.lockedPhysW === physW &&
          this.lockedPhysH === physH &&
          this.lockedAccumValid === accumValidNow &&
          this.lockedLastTarget === lastTargetNow
        ) {
          this.lastFrameTime = null;
          return;
        }
        if (accumValidNow && this.accumScheduler.accumRT) {
          this.pipelineManager.blitTexNode.value =
            this.accumScheduler.accumRT[lastTargetNow].texture;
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
          renderer.setRenderTarget?.(null);
          resetRendererInfo(renderer);
          updateRendererNodeFrame(renderer);
          renderer.render(scene, camera);
          this.viewportSizer.hasPresentedFrame = true;
          this.recordHealthyFrame();
        } finally {
          mesh.material = activeInteractiveMat;
        }
        this.hasLastLockedRender = true;
        this.lockedFractalType = fType;
        this.lockedPosX = camFrame.position[0];
        this.lockedPosY = camFrame.position[1];
        this.lockedPosZ = camFrame.position[2];
        this.lockedFocusDist = camFrame.focusDist;
        this.lockedRotX = camFrame.rotation.x;
        this.lockedRotY = camFrame.rotation.y;
        this.lockedRotZ = camFrame.rotation.z;
        this.lockedRotW = camFrame.rotation.w;
        this.lockedPrecisionMode = effectivePrecisionMode;
        this.lockedSettledIters = p.adaptiveSettledIterations;
        this.lockedSettledSteps = p.settledSteps;
        this.lockedSettledEps = p.settledEpsilon;
        this.lockedSlicerEnabled = p.slicerEnabled;
        this.lockedSlicerOffset = p.slicerOffset;
        this.lockedSlicerAxis = sAxis;
        this.lockedFocalLength = camFrame.focalLength;
        this.lockedParam1 = p.parameters.param1;
        this.lockedParam2 = p.parameters.param2;
        this.lockedParam3 = p.parameters.param3;
        this.lockedBaseColor = baseHex;
        this.lockedAccentColor = accentHex;
        this.lockedRenderConfig = p.renderConfig;
        this.lockedPhysW = physW;
        this.lockedPhysH = physH;
        this.lockedAccumValid = accumValidNow;
        this.lockedLastTarget = lastTargetNow;
        this.screenDirty = false;
        this.lastFrameTime = null;
        return;
      }

      if (
        !mustWaitForPrecision &&
        !p.isInteracting &&
        !isStillSmoothing &&
        !this.screenDirty &&
        !this.viewportSizer.isDprSettled &&
        this.viewportSizer.hasPresentedFrame &&
        this.matchesLastDirectRender(p, camFrame, effectivePrecisionMode, physW, physH)
      ) {
        this.lastFrameTime = null;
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
        this.pipelineManager.isF32InteractiveReady(p.fractalType);

      uniforms.uniformInteracting.value =
        isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision ? 1.0 : 0.0;
      uniforms.uniformSettleTime.value =
        isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision
          ? 0.0
          : p.settleTimeRef.current;
      uniforms.uniformSampleIndex.value = 0;
      uniforms.uniformJitter.value.set(0, 0);
      mesh.material = useScreenDirtyF32Preview
        ? this.pipelineManager.getF32InteractiveMat(p.fractalType)
        : activeInteractiveMat;

      if (
        this.interactiveGpuProbeInFlight &&
        this.interactiveGpuProbeStartMs > 0 &&
        performance.now() - this.interactiveGpuProbeStartMs >= INTERACTIVE_GPU_PROBE_TIMEOUT_MS
      ) {
        this.resetInteractiveGpuProbe();
      }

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
        renderer.setRenderTarget?.(null);
        resetRendererInfo(renderer);
        updateRendererNodeFrame(renderer);
        renderer.render(scene, camera);
        this.viewportSizer.hasPresentedFrame = true;
        this.recordHealthyFrame();
      } finally {
        mesh.material = activeInteractiveMat;
      }
      this.hasLastLockedRender = false;
      this.screenDirty = false;
      if (!mustWaitForPrecision && !useScreenDirtyF32Preview) {
        this.recordLastDirectRender(p, camFrame, effectivePrecisionMode, physW, physH);
      } else {
        this.hasLastDirectRender = false;
      }

      if (canProbeGpu && queue?.onSubmittedWorkDone) {
        this.interactiveGpuProbeInFlight = true;
        this.interactiveGpuProbeStartMs = gpuSubmitMs;
        const probeSession = this.rendererSession;
        const probeGen = this.interactiveGpuProbeGen;
        queue.onSubmittedWorkDone().then(
          () => {
            if (
              this.rendererSession !== probeSession ||
              this.interactiveGpuProbeGen !== probeGen
            ) {
              return;
            }
            this.interactiveGpuProbeInFlight = false;
            this.interactiveGpuProbeStartMs = 0;
            if (this.props.isVisible) {
              this.lastInteractiveGpuDeltaSec = Math.min(
                1.0,
                Math.max(0.001, (performance.now() - gpuSubmitMs) / 1000),
              );
            }
          },
          () => {
            if (
              this.rendererSession === probeSession &&
              this.interactiveGpuProbeGen === probeGen
            ) {
              this.interactiveGpuProbeInFlight = false;
              this.interactiveGpuProbeStartMs = 0;
            }
          },
        );
      }

      const reportedDelta = Math.min(1.0, Math.max(rawDelta, measuredGpuDelta));
      const isSyntheticFirstFrame = !hadPrevFrameClock && measuredGpuDelta <= 0;
      const gpuProbePending = this.interactiveGpuProbeInFlight && measuredGpuDelta <= 0;
      const meta = this.interactiveMetaScratch;
      meta.mode = 'interactive';
      meta.completedAccumulation = false;
      meta.tileIndex = 0;
      meta.tileCount = 1;
      meta.sampleIndex = 0;
      meta.targetSamples = 1;
      meta.isMoving = isStillSmoothing;
      if (isSyntheticFirstFrame) meta.isSyntheticFirstFrame = true;
      else delete meta.isSyntheticFirstFrame;
      if (gpuProbePending) meta.gpuProbePending = true;
      else delete meta.gpuProbePending;
      if (measuredGpuDelta > 0) meta.gpuDeltaSec = measuredGpuDelta;
      else delete meta.gpuDeltaSec;
      this.callbacks.onFrameTime?.(reportedDelta, isStillSmoothing, meta);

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
    this.hasLastDirectRender = false;
    this.hasLastLockedRender = false;
    this.lastInteractiveGpuDeltaSec = 0;
    const accumSig = this.getOrBuildAccumSig(p, camFrame, effectivePrecisionMode, physW, physH);

    this.setSettledRenderActive(true);
    let sliceCtx = this.settledSliceCtxScratch;
    if (!sliceCtx) {
      sliceCtx = {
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
        getCurrentSessionToken: this.getCurrentSessionTokenBound,
        isReady: this.isReadyBound,
        isScreenDirty: this.isScreenDirtyBound,
        isVisible: this.isVisibleBound,
        isInteracting: this.isInteractingBound,
        isDprSettled: this.isDprSettledBound,
        isSettledQualityLocked: this.isSettledQualityLockedBound,
        flushPendingCanvasResize: this.flushPendingCanvasResize,
        onPresentedFrame: this.onPresentedFrameBound,
        setSettleTime: this.setSettleTimeBound,
        onFrameTime: this.onFrameTimeBound,
        onScheduleFrame: this.scheduleFrame,
        onScheduleNextTile: this.scheduleNextTile,
        onResetFrameClock: this.onResetFrameClockBound,
        onSettledIdle: this.onSettledIdleBound,
      };
      this.settledSliceCtxScratch = sliceCtx;
    } else {
      sliceCtx.renderer = renderer;
      sliceCtx.scene = scene;
      sliceCtx.camera = camera;
      sliceCtx.mesh = mesh;
      sliceCtx.activeInteractiveMat = activeInteractiveMat;
      sliceCtx.activeAccumMat = activeAccumMat;
      sliceCtx.blitMat = this.pipelineManager.blitMat;
      sliceCtx.uniforms = this.pipelineManager.uniforms;
      sliceCtx.historyTexNode = this.pipelineManager.historyTexNode;
      sliceCtx.blitTexNode = this.pipelineManager.blitTexNode;
      sliceCtx.accumSig = accumSig;
      sliceCtx.fractalType = p.fractalType;
      sliceCtx.effectivePrecisionMode = effectivePrecisionMode;
      sliceCtx.zoomVal = camFrame.zoomVal;
      sliceCtx.physW = physW;
      sliceCtx.physH = physH;
      sliceCtx.settledTileCountProp = p.settledTileCount;
      sliceCtx.targetSettledSamplesProp = p.targetSettledSamples;
      sliceCtx.tier = this.tier;
      sliceCtx.rawDelta = rawDelta;
      sliceCtx.sessionToken = this.rendererSession;
    }
    this.accumScheduler.renderSettledSlice(sliceCtx);
  }

  /**
   * Initializes `WebGPURenderer`, ping-pong `RenderTarget`s, FMA probe, and pre-warming
   * for the provided `<canvas>` and container. Returns a cleanup function that tears down
   * the session's `RenderTarget`s, geometry, and renderer in strict order.
   */
  attachCanvas(canvas: HTMLCanvasElement, container: HTMLDivElement | null): () => void {
    this.disposed = false;
    this.disposeEpoch += 1;
    this.canvasEl = canvas;
    this.containerEl = container;
    this.viewportSizer.resetForNewSession();
    this.accumScheduler.resetForNewSession();
    if (this.pipelineManager.isDisposed) {
      this.pipelineManager = new PipelineManager(this.buildUniformInit(this.props));
    } else {
      this.pipelineManager.disposeWarmResources();
      this.pipelineManager.resetSessionReadiness();
    }
    this.hasLastDirectRender = false;
    this.hasLastLockedRender = false;
    this.healthyFramesSinceInit = 0;
    this.pendingHiddenRetry = false;
    this.warmModeFn = null;

    const sessionToken = ++this.rendererSession;
    let active = true;
    let initSettled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let localRenderer: WebGPURenderer | null = null;
    let geometry: THREE.BufferGeometry | null = null;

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
        isSplitDf64Kernel(this.df64KernelMode),
      );

      const r = new WebGPURenderer({
        canvas,
        antialias: false,
        alpha: false,
        depth: false,
        powerPreference: 'high-performance',
      });
      r.outputColorSpace = THREE.LinearSRGBColorSpace;
      r.toneMapping = THREE.NoToneMapping;
      setDrawingBufferSizeFallback(r, preInit.safeW, preInit.safeH, preInit.dpr);

      localRenderer = r;
      this.renderer = r;

      const initTask = r.init();
      let resolveChain!: () => void;
      const chainPromise = new Promise<void>((resolve) => {
        resolveChain = resolve;
      });
      this.initChain = chainPromise;

      const finishChain = (disposePromise?: Promise<void>) => {
        const settleChain = () => {
          if (this.initChain === chainPromise) {
            this.initChain = null;
          }
          resolveChain();
        };
        if (disposePromise) {
          this.pendingDisposePromise = disposePromise;
          disposePromise.finally(() => {
            if (this.pendingDisposePromise === disposePromise) {
              this.pendingDisposePromise = null;
            }
            settleChain();
          });
        } else {
          settleChain();
        }
      };

      initTask
        .then(() => {
          initSettled = true;
          stopInternalAnimationLoop(r);
          if (!active) {
            finishChain(safeDisposeRenderer(r));
            return;
          }

          if (isWebGLBackend(r)) {
            this.isReady = false;
            this.callbacks.onReadyChange(false);
            this.callbacks.onWebGpuUnavailableChange?.(true);
            this.callbacks.onStatusChange(
              'WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.',
              true,
            );
            if (localRenderer === r) localRenderer = null;
            if (this.renderer === r) this.renderer = null;
            finishChain(safeDisposeRenderer(r));
            return;
          }

          finishChain();

          this.initFailureCount = 0;
          this.callbacks.onWebGpuUnavailableChange?.(false);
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
              this.resetInteractiveGpuProbe();
              this.props.settleTimeRef.current = 0;
              this.cancelScheduledFrame();
              this.callbacks.onReadyChange(false);
              this.callbacks.onAccumulationInvalidated?.();
              if (!this.props.isVisible) {
                this.pendingHiddenRetry = true;
                this.callbacks.onStatusChange(
                  'WEBGPU DEVICE LOST. WILL RESTART WHEN VISIBLE...',
                  true,
                );
                return;
              }
              this.deviceLostCount += 1;
              if (this.deviceLostCount > MAX_INIT_RETRIES) {
                this.callbacks.onWebGpuUnavailableChange?.(true);
                this.callbacks.onStatusChange(
                  'WEBGPU DEVICE LOST REPEATEDLY. PLEASE RELOAD OR CHECK BROWSER SETTINGS.',
                  true,
                );
                return;
              }
              const retryDelayMs = 1000 * (1 << (this.deviceLostCount - 1));
              this.callbacks.onStatusChange('WEBGPU DEVICE LOST. RESTARTING...', true);
              retryTimer = setTimeout(() => {
                retryTimer = null;
                if (!active) return;
                if (!this.props.isVisible) {
                  this.pendingHiddenRetry = true;
                  return;
                }
                this.callbacks.onRetry();
              }, retryDelayMs);
            });
          }

          const detectedTier = detectGpuTier(r);
          this.tier = detectedTier;
          this.callbacks.onTierDetected?.(detectedTier);

          const sessionActive = () =>
            active && !deviceLost && this.rendererSession === sessionToken;

          const setupPipelineAndCompile = (
            kernelMode: Df64KernelMode,
            fmaProbePromise: Promise<Df64KernelMode> | null,
          ) => {
            if (!sessionActive()) return;
            this.pipelineManager.setFmaProbePromise(fmaProbePromise);
            this.pipelineManager.activateKernelMode(kernelMode);
            if (!fmaProbePromise) {
              this.df64KernelMode = kernelMode;
              this.callbacks.onDf64KernelChange?.(kernelMode);
            }

            geometry = createFullscreenTriangleGeometry();
            const initPrecision = this.cameraSmoother.precisionMode;
            const initFractalType = this.props.fractalType;
            const { interactiveMat: initInteractiveMat, accumMat: initAccumMat } =
              this.pipelineManager.getActiveMaterials(initFractalType, initPrecision);

            const mesh = new THREE.Mesh(geometry, initInteractiveMat);
            mesh.frustumCulled = false;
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
              isSplitDf64Kernel(this.df64KernelMode),
            );

            if (
              initBuf.safeW !== preInit.safeW ||
              initBuf.safeH !== preInit.safeH ||
              initBuf.dpr !== preInit.dpr
            ) {
              setDrawingBufferSizeFallback(r, initBuf.safeW, initBuf.safeH, initBuf.dpr);
            }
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

            this.warmModeFn = (targetFractalType: number, targetMode: 0 | 1) => {
              this.pipelineManager.warmFractalMode({
                fractalType: targetFractalType,
                mode: targetMode,
                renderer: r,
                camera,
                geometry,
                rtOptions,
                sessionActive,
                isReady: this.isReadyBound,
                getCurrentFractalType: () => this.props.fractalType,
                getCurrentPrecisionMode: () => this.cameraSmoother.precisionMode,
                getForceInteractiveF32: () => Boolean(this.props.forceInteractiveF32),
                isVisible: this.isVisibleBound,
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
              fractalType: initFractalType,
              initPrecision,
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

          const initPrecision = this.cameraSmoother.precisionMode;
          const canProbeFma = canProbeHardwareFma(device);
          if (initPrecision === 0) {
            const fmaProbePromise = canProbeFma
              ? probeHardwareFmaKernel(device).then((kernelMode) => {
                  if (sessionActive()) {
                    this.df64KernelMode = kernelMode;
                    const kernelChanged = this.pipelineManager.activateKernelMode(kernelMode);
                    this.callbacks.onDf64KernelChange?.(kernelMode);
                    const inDf64 =
                      this.cameraSmoother.precisionMode === 1 ||
                      this.lastEffectivePrecisionMode === 1;
                    if (kernelChanged && inDf64) {
                      this.accumScheduler.invalidate({ clearSignature: true });
                      this.screenDirty = true;
                      this.hasLastDirectRender = false;
                      this.hasLastLockedRender = false;
                      if (!this.props.isSettledQualityLocked) {
                        this.props.settleTimeRef.current = 0;
                      } else {
                        this.callbacks.onAccumulationInvalidated?.();
                      }
                    }
                    if (!this.props.isSettledQualityLocked || (kernelChanged && inDf64)) {
                      this.scheduleFrame();
                    }
                  }
                  return kernelMode;
                })
              : null;
            setupPipelineAndCompile('split', fmaProbePromise);
          } else if (canProbeFma) {
            void probeHardwareFmaKernel(device).then((kernelMode) => {
              setupPipelineAndCompile(kernelMode, null);
            });
          } else {
            setupPipelineAndCompile('split', null);
          }
        })
        .catch((err) => {
          initSettled = true;
          if (!active) {
            finishChain(safeDisposeRenderer(r));
            return;
          }
          if (localRenderer === r) localRenderer = null;
          if (this.renderer === r) this.renderer = null;
          finishChain(safeDisposeRenderer(r));
          console.error('WebGPU Initialization Failed:', err);
          const hasWebGpuApi =
            typeof navigator !== 'undefined' && Boolean((navigator as { gpu?: unknown }).gpu);
          const errMsg = err instanceof Error ? err.message : String(err ?? '');
          const isPermanentUnavailable =
            !hasWebGpuApi ||
            /unable to create webgpu adapter|no webgpu adapter|requestadapter.*(?:null|failed|unavailable)|webgpu.*(?:not supported|disabled|unavailable)/i.test(
              errMsg,
            );
          if (isPermanentUnavailable) {
            this.callbacks.onWebGpuUnavailableChange?.(true);
            this.callbacks.onStatusChange(
              'WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.',
              true,
            );
            return;
          }
          if (!this.props.isVisible) {
            this.pendingHiddenRetry = true;
            this.callbacks.onStatusChange(
              'WEBGPU INITIALIZATION PAUSED. WILL RETRY WHEN VISIBLE...',
              true,
            );
            return;
          }
          this.initFailureCount += 1;
          if (this.initFailureCount > MAX_INIT_RETRIES) {
            this.callbacks.onWebGpuUnavailableChange?.(true);
            this.callbacks.onStatusChange(
              'WEBGPU INITIALIZATION FAILED. PLEASE RELOAD OR CHECK BROWSER SETTINGS.',
              true,
            );
            return;
          }
          this.callbacks.onStatusChange('WEBGPU INITIALIZATION FAILED. RETRYING...', true);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!active) return;
            if (!this.props.isVisible) {
              this.pendingHiddenRetry = true;
              return;
            }
            this.callbacks.onRetry();
          }, 3000);
        });
    };

    const waitBeforeStart = this.initChain ?? this.pendingDisposePromise;
    if (waitBeforeStart !== null) {
      void waitBeforeStart.finally(() => {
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
      this.lastRafYieldMs = -1;
      this.hasLastDirectRender = false;
      this.hasLastLockedRender = false;
      this.resetInteractiveGpuProbe();
      this.warmModeFn = null;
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
      if (initSettled && localRenderer) {
        const disposePromise = safeDisposeRenderer(localRenderer);
        if (disposePromise) {
          this.pendingDisposePromise = disposePromise;
          const prevChain = this.initChain ?? Promise.resolve();
          const chainWithDispose = prevChain
            .then(() => disposePromise)
            .finally(() => {
              if (this.pendingDisposePromise === disposePromise) {
                this.pendingDisposePromise = null;
              }
              if (this.initChain === chainWithDispose) {
                this.initChain = null;
              }
            });
          this.initChain = chainWithDispose;
        }
      }
      if (this.renderer === localRenderer) {
        this.renderer = null;
      }
      this.callbacks.onReadyChange(false);
    };
  }

  /**
   * Final teardown called on component unmount strictly after `attachCanvas`'s cleanup
   * has disposed `accumRT` and `WebGPURenderer` (waits for async `Renderer.dispose()` when pending).
   */
  dispose(): void {
    this.disposed = true;
    this.pendingHiddenRetry = false;
    const epoch = ++this.disposeEpoch;
    this.resetInteractiveGpuProbe();
    this.setSettledRenderActive(false);
    this.viewportSizer.clearDprSettleTimer();
    this.cancelScheduledFrame();
    this.closeOffscreenTileChannel();
    const waitTeardown = this.pendingDisposePromise ?? this.initChain;
    if (waitTeardown) {
      void waitTeardown.finally(() => {
        if (this.pendingDisposePromise === waitTeardown) {
          this.pendingDisposePromise = null;
        }
        if (this.disposed && this.disposeEpoch === epoch) {
          this.pipelineManager.dispose();
        }
      });
    } else {
      this.pipelineManager.dispose();
    }
  }
}
