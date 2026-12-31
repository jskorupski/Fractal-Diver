/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  NodeMaterial,
  RenderTarget,
  type WebGPURenderer,
} from 'three/webgpu';
import type { textureLoad } from 'three/tsl';
import { getFractalDefinition } from '../fractals/catalog';
import {
  createAccumRtOptions,
  halton,
  type FractalUniformMap,
} from '../utils/fractalPipeline';
import type { GpuTierConfig } from '../utils/gpuTier';
import type { FrameTimeSliceMeta } from './performanceController';
import {
  getRendererQueue,
  initRenderTargetSafe,
  resetRendererInfo,
  updateRendererNodeFrame,
} from './threeWebGpuInterop';

export interface SettledSliceRenderContext {
  renderer: WebGPURenderer;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  mesh: THREE.Mesh;
  activeInteractiveMat: NodeMaterial;
  activeAccumMat: NodeMaterial;
  blitMat: NodeMaterial;
  uniforms: FractalUniformMap;
  historyTexNode: ReturnType<typeof textureLoad>;
  blitTexNode: ReturnType<typeof textureLoad>;
  accumSig: string;
  fractalType: number;
  effectivePrecisionMode: 0 | 1;
  zoomVal: number;
  physW: number;
  physH: number;
  settledTileCountProp: number | undefined;
  targetSettledSamplesProp: number | undefined;
  tier: GpuTierConfig;
  rawDelta: number;
  sessionToken: number;
  getCurrentSessionToken: () => number;
  isReady: () => boolean;
  isScreenDirty: () => boolean;
  isVisible: () => boolean;
  isInteracting: () => boolean;
  isDprSettled: () => boolean;
  isSettledQualityLocked: () => boolean;
  flushPendingCanvasResize: (renderer: WebGPURenderer) => void;
  onPresentedFrame: () => void;
  setSettleTime: (progress: number) => void;
  onFrameTime: (delta: number, sliceMeta: FrameTimeSliceMeta) => void;
  onScheduleFrame: () => void;
  onScheduleNextTile?: () => void;
  onResetFrameClock: () => void;
  onSettledIdle: () => void;
}

/**
 * Owns ping-pong accumulation `RenderTarget`s (`accumRT[0..1]`), horizontal scissor
 * tiling (`K in {1..32}` driven by `df64TileFloor` in `src/fractals/catalog.ts`),
 * mid-sample exact-multiple `K` upgrades, sample time-budget capping (`3s/4s`), and
 * `queue.onSubmittedWorkDone()` epoch-guarded slice pacing.
 */
export class AccumScheduler {
  accumRT: [RenderTarget, RenderTarget] | null = null;
  accumRtSize = { physW: 1, physH: 1 };
  pingPong: 0 | 1 = 0;
  lastCompletedTarget: 0 | 1 = 0;
  sampleIndex = 0;
  accumStartMs = 0;
  sampleStartMs = 0;
  tileIndex = 0;
  activeTileCount = 1;
  accumValid = false;
  lastAccumSignature = '';
  settledSliceInFlight = false;
  pendingSettledWake = false;
  wasSettledPass = false;
  accumEpoch = 0;
  private hiddenAtMs: number | null = null;

  private readonly sliceMetaScratch: FrameTimeSliceMeta = {
    mode: 'settled-slice',
    completedAccumulation: false,
    tileIndex: 0,
    tileCount: 1,
    sampleIndex: 0,
    targetSamples: 1,
    isMoving: false,
  };

  resetForNewSession(): void {
    this.settledSliceInFlight = false;
    this.pendingSettledWake = false;
    this.wasSettledPass = false;
    this.sampleStartMs = 0;
    this.hiddenAtMs = null;
  }

  noteHidden(nowMs: number = performance.now()): void {
    if (this.hiddenAtMs === null) {
      this.hiddenAtMs = nowMs;
    }
  }

  noteVisible(nowMs: number = performance.now()): void {
    if (this.hiddenAtMs !== null) {
      const hiddenDur = Math.max(0, nowMs - this.hiddenAtMs);
      this.hiddenAtMs = null;
      if (this.accumStartMs > 0) this.accumStartMs += hiddenDur;
      if (this.sampleStartMs > 0) this.sampleStartMs += hiddenDur;
    }
  }

  initTargets(
    renderer: WebGPURenderer,
    physW: number,
    physH: number,
    rtOptions: ReturnType<typeof createAccumRtOptions>,
    historyTexNode: ReturnType<typeof textureLoad>,
    blitTexNode: ReturnType<typeof textureLoad>,
  ): RenderTarget {
    const rt0 = new RenderTarget(physW, physH, rtOptions);
    const rt1 = new RenderTarget(physW, physH, rtOptions);
    initRenderTargetSafe(renderer, rt0);
    initRenderTargetSafe(renderer, rt1);
    this.accumRT = [rt0, rt1];
    this.accumRtSize = { physW, physH };
    this.pingPong = 0;
    this.lastCompletedTarget = 0;
    this.sampleIndex = 0;
    this.tileIndex = 0;
    this.activeTileCount = 1;
    this.accumValid = false;
    historyTexNode.value = rt1.texture;
    blitTexNode.value = rt0.texture;
    return rt0;
  }

  invalidate(options?: { clearSignature?: boolean }): void {
    if (options?.clearSignature) {
      this.lastAccumSignature = '';
    }
    this.sampleIndex = 0;
    this.tileIndex = 0;
    this.activeTileCount = 1;
    this.accumValid = false;
    this.hiddenAtMs = null;
    this.accumEpoch += 1;
    if (this.settledSliceInFlight) {
      this.pendingSettledWake = true;
    }
  }

  handleViewportResize(
    renderer: WebGPURenderer,
    settled: boolean,
    physChanged: boolean,
    physW: number,
    physH: number,
    onInvalidateSettle: () => void,
  ): void {
    if (!this.accumRT) return;
    const rtNeedsResize =
      settled &&
      (this.accumRtSize.physW !== physW || this.accumRtSize.physH !== physH);
    if (!physChanged && !rtNeedsResize) return;

    if (rtNeedsResize) {
      for (const rt of this.accumRT) {
        rt.setSize(physW, physH);
        initRenderTargetSafe(renderer, rt);
      }
      this.accumRtSize = { physW, physH };
    }
    this.invalidate();
    onInvalidateSettle();
  }

  disposeTargets(
    historyTexNode: ReturnType<typeof textureLoad>,
    blitTexNode: ReturnType<typeof textureLoad>,
    placeholderTex: THREE.DataTexture,
  ): void {
    if (!this.accumRT) return;
    historyTexNode.value = placeholderTex;
    blitTexNode.value = placeholderTex;
    this.accumRT[0].dispose?.();
    this.accumRT[1].dispose?.();
    this.accumRT = null;
  }

  renderSettledSlice(ctx: SettledSliceRenderContext): void {
    this.wasSettledPass = true;

    if (this.lastAccumSignature !== ctx.accumSig) {
      this.lastAccumSignature = ctx.accumSig;
      this.invalidate();
    }

    if (this.settledSliceInFlight) {
      this.pendingSettledWake = true;
      return;
    }

    const accumRT = this.accumRT;
    if (!accumRT) return;

    if (this.accumRtSize.physW !== ctx.physW || this.accumRtSize.physH !== ctx.physH) {
      for (const rt of accumRT) {
        rt.setSize(ctx.physW, ctx.physH);
        initRenderTargetSafe(ctx.renderer, rt);
      }
      this.accumRtSize = { physW: ctx.physW, physH: ctx.physH };
      this.invalidate();
    }

    const rawTileCount =
      typeof ctx.settledTileCountProp === 'number' && Number.isFinite(ctx.settledTileCountProp)
        ? ctx.settledTileCountProp
        : 1;
    const rawRequestedK = Math.max(1, Math.min(32, Math.floor(rawTileCount)));

    let minDf64K = 1;
    if (ctx.effectivePrecisionMode === 1) {
      const tileFloor = getFractalDefinition(ctx.fractalType).perfProfile.df64TileFloor;
      const bucket =
        ctx.zoomVal >= tileFloor.highZoomThreshold ? tileFloor.highZoom : tileFloor.default;
      minDf64K = ctx.tier.id === 'desktop-high' ? bucket.desktop : bucket.mobile;
    }

    const requestedK = Math.min(Math.max(rawRequestedK, minDf64K), Math.max(1, ctx.physH));
    if (this.tileIndex === 0) {
      this.activeTileCount = requestedK;
    } else if (
      requestedK > this.activeTileCount &&
      this.activeTileCount > 0 &&
      requestedK % this.activeTileCount === 0
    ) {
      const ratio = requestedK / this.activeTileCount;
      this.tileIndex = this.tileIndex * ratio;
      this.activeTileCount = requestedK;
    }

    const K = Math.min(this.activeTileCount, Math.max(1, ctx.physH));
    const df64SampleCap = ctx.tier.id === 'desktop-high' ? 4 : 2;
    const rawSampleTarget =
      typeof ctx.targetSettledSamplesProp === 'number' &&
      Number.isFinite(ctx.targetSettledSamplesProp)
        ? ctx.targetSettledSamplesProp
        : ctx.tier.defaultSettledSamples;
    const requestedSamples = Math.max(1, Math.floor(rawSampleTarget));
    const baseTargetSamples =
      ctx.effectivePrecisionMode === 1
        ? Math.min(requestedSamples, df64SampleCap)
        : requestedSamples;
    const kCapSamples =
      K >= 16
        ? ctx.tier.id === 'desktop-high'
          ? 3
          : 2
        : K >= 8
          ? 4
          : 8;

    const sliceStartMs = performance.now();
    let effectiveTargetSamples = Math.max(
      this.sampleIndex + 1,
      K >= 4 ? Math.min(baseTargetSamples, kCapSamples) : baseTargetSamples,
    );

    const sampleIdx = Math.min(this.sampleIndex, effectiveTargetSamples - 1);
    const tileIdx = this.tileIndex;
    if (sampleIdx === 0 && tileIdx === 0) {
      this.accumStartMs = sliceStartMs;
    }
    if (tileIdx === 0) {
      this.sampleStartMs = sliceStartMs;
    }
    const isLastTileOfSample = tileIdx >= K - 1;
    if (
      isLastTileOfSample &&
      K >= 2 &&
      sampleIdx + 1 < effectiveTargetSamples &&
      this.accumStartMs > 0 &&
      this.sampleStartMs > 0
    ) {
      const sampleElapsedMs = Math.max(0, sliceStartMs - this.sampleStartMs);
      const estLastTileMs = tileIdx > 0 ? sampleElapsedMs / tileIdx : 0;
      const estCurrentSampleMs = estLastTileMs * K;
      const estTotalAfterThisSampleMs =
        Math.max(0, sliceStartMs - this.accumStartMs) + estLastTileMs;
      const maxSettleBudgetMs = ctx.tier.id === 'desktop-high' ? 4000 : 3000;
      if (estTotalAfterThisSampleMs + estCurrentSampleMs > maxSettleBudgetMs) {
        effectiveTargetSamples = sampleIdx + 1;
      }
    }

    const writeIdx = this.pingPong;
    const readIdx: 0 | 1 = writeIdx === 0 ? 1 : 0;
    const writeRT = accumRT[writeIdx];
    const readRT = accumRT[readIdx];

    const jitterX = sampleIdx === 0 ? 0 : halton(sampleIdx, 2) - 0.5;
    const jitterY = sampleIdx === 0 ? 0 : halton(sampleIdx, 3) - 0.5;

    ctx.uniforms.uniformInteracting.value = 0.0;
    ctx.uniforms.uniformSettleTime.value = 1.0;
    ctx.uniforms.uniformSampleIndex.value = sampleIdx;
    ctx.uniforms.uniformJitter.value.set(jitterX, jitterY);
    ctx.historyTexNode.value = readRT.texture;

    const y0 = Math.floor((tileIdx * ctx.physH) / K);
    const y1 = Math.floor(((tileIdx + 1) * ctx.physH) / K);
    const tileH = y1 - y0;

    const { renderer, scene, camera, mesh } = ctx;
    const prevAutoClear = renderer.autoClear;
    let updatedFrameNodes = false;

    if (tileH > 0) {
      mesh.material = ctx.activeAccumMat;
      try {
        renderer.autoClear = false;
        renderer.setRenderTarget?.(writeRT);
        if (K > 1) {
          writeRT.scissor?.set(0, y0, ctx.physW, tileH);
          writeRT.scissorTest = true;
        } else {
          writeRT.scissorTest = false;
        }
        resetRendererInfo(renderer);
        updateRendererNodeFrame(renderer);
        updatedFrameNodes = true;
        renderer.render(scene, camera);
      } finally {
        writeRT.scissorTest = false;
        writeRT.scissor?.set(0, 0, ctx.physW, ctx.physH);
        renderer.setRenderTarget?.(null);
        renderer.autoClear = prevAutoClear;
        mesh.material = ctx.activeInteractiveMat;
      }
    }

    if (isLastTileOfSample) {
      ctx.blitTexNode.value = writeRT.texture;
      mesh.material = ctx.blitMat;
      try {
        ctx.flushPendingCanvasResize(renderer);
        renderer.setRenderTarget?.(null);
        if (!updatedFrameNodes) {
          resetRendererInfo(renderer);
          updateRendererNodeFrame(renderer);
        }
        renderer.render(scene, camera);
        ctx.onPresentedFrame();
      } finally {
        mesh.material = ctx.activeInteractiveMat;
      }
      this.lastCompletedTarget = writeIdx;
      this.accumValid = true;
      this.pingPong = readIdx;
      this.tileIndex = 0;
      this.sampleIndex = sampleIdx + 1;
    } else {
      this.tileIndex = tileIdx + 1;
    }

    const completedUnits = sampleIdx * K + tileIdx + 1;
    const totalUnits = effectiveTargetSamples * K;
    const progress = Math.min(1.0, completedUnits / Math.max(1, totalUnits));
    ctx.setSettleTime(progress);

    const completedAccumulation = isLastTileOfSample && sampleIdx + 1 >= effectiveTargetSamples;
    const sliceMeta = this.sliceMetaScratch;
    sliceMeta.mode = 'settled-slice';
    sliceMeta.completedAccumulation = completedAccumulation;
    sliceMeta.tileIndex = tileIdx;
    sliceMeta.tileCount = K;
    sliceMeta.sampleIndex = sampleIdx;
    sliceMeta.targetSamples = effectiveTargetSamples;
    sliceMeta.isMoving = false;

    const queue = getRendererQueue(renderer);
    const submittedEpoch = this.accumEpoch;
    if (queue && typeof queue.onSubmittedWorkDone === 'function') {
      this.settledSliceInFlight = true;
      queue.onSubmittedWorkDone().then(
        () => {
          if (ctx.getCurrentSessionToken() !== ctx.sessionToken) return;
          this.settledSliceInFlight = false;
          this.pendingSettledWake = false;
          if (!ctx.isReady()) {
            ctx.onSettledIdle();
            return;
          }
          if (this.accumEpoch !== submittedEpoch || ctx.isScreenDirty()) {
            if (ctx.isVisible() && !ctx.isSettledQualityLocked()) {
              ctx.onScheduleFrame();
            } else {
              ctx.onSettledIdle();
              ctx.onResetFrameClock();
            }
            return;
          }
          if (!ctx.isVisible()) {
            ctx.onSettledIdle();
            ctx.onResetFrameClock();
            return;
          }
          if (ctx.isInteracting() || !ctx.isDprSettled()) {
            ctx.onSettledIdle();
            ctx.onScheduleFrame();
            return;
          }
          const gpuDelta = Math.min(
            1.0,
            Math.max(0.001, (performance.now() - sliceStartMs) / 1000),
          );
          ctx.onFrameTime(gpuDelta, sliceMeta);
          if (!completedAccumulation && ctx.isVisible() && !ctx.isSettledQualityLocked()) {
            if (!isLastTileOfSample && ctx.onScheduleNextTile) {
              ctx.onScheduleNextTile();
            } else {
              ctx.onScheduleFrame();
            }
          } else {
            ctx.onSettledIdle();
            if (completedAccumulation) {
              ctx.onResetFrameClock();
            }
          }
        },
        () => {
          if (ctx.getCurrentSessionToken() !== ctx.sessionToken) return;
          this.settledSliceInFlight = false;
          const hadPendingWake = this.pendingSettledWake;
          this.pendingSettledWake = false;
          if (
            ctx.isReady() &&
            hadPendingWake &&
            ctx.isVisible() &&
            !ctx.isSettledQualityLocked()
          ) {
            ctx.onScheduleFrame();
          } else {
            ctx.onSettledIdle();
            if (!hadPendingWake || ctx.isSettledQualityLocked()) {
              ctx.onResetFrameClock();
            }
          }
        },
      );
    } else {
      ctx.onFrameTime(Math.min(ctx.rawDelta, 1.0), sliceMeta);
      if (!completedAccumulation && ctx.isVisible() && !ctx.isSettledQualityLocked()) {
        ctx.onScheduleFrame();
      } else {
        ctx.onSettledIdle();
        if (completedAccumulation) {
          ctx.onResetFrameClock();
        }
      }
    }
  }
}
