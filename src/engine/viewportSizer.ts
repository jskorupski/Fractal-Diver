/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { calculateTargetDpr, getDeepZoomDprBudget } from '../utils/dpr';
import type { GpuTierConfig } from '../utils/gpuTier';

/**
 * Pure viewport/canvas DPR sizer and deferred Sample-0 resize state machine.
 * Keeps `interactive <-> settled` swapchain resizes atomic with the rendered frame
 * so WebGPU canvases never flash black mid-transition.
 */

export interface ConfiguredViewport {
  width: number;
  height: number;
  dpr: number;
  physW: number;
  physH: number;
}

export interface CanvasBufferSpec {
  width: number;
  height: number;
  dpr: number;
}

export interface ConfigureViewportInput {
  width: number;
  height: number;
  devicePixelRatio: number;
  settled: boolean;
  scale: number;
  isDeepZoom: boolean;
  isSplitKernel?: boolean;
  tier: GpuTierConfig;
  isInteracting: boolean;
  applyCanvasImmediately: boolean;
}

export interface ConfigureViewportResult {
  changed: boolean;
  dpr: number;
  physW: number;
  physH: number;
  cssSizeChanged: boolean;
  physChanged: boolean;
  immediateResize: (CanvasBufferSpec & { prevDpr?: number }) | null;
  markScreenDirty: boolean;
}

export type BufferResizeFn = (
  width: number,
  height: number,
  dpr: number,
  prevDpr?: number,
) => void;

export const DPR_SETTLE_DELAY_MS = 150;

export class ViewportSizer {
  isDprSettled: boolean;
  lastConfigured: ConfiguredViewport | null = null;
  size: { physW: number; physH: number } = { physW: 1, physH: 1 };
  appliedCanvas: CanvasBufferSpec | null = null;
  pendingCanvasResize: CanvasBufferSpec | null = null;
  hasPresentedFrame = false;
  dprSettleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(isInteracting: boolean = false) {
    this.isDprSettled = !isInteracting;
  }

  markInteractingSync(isInteracting: boolean): void {
    if (isInteracting) {
      this.isDprSettled = false;
    }
  }

  getEffectiveDprSettled(isInteracting: boolean): boolean {
    return this.isDprSettled && !isInteracting;
  }

  resetForNewSession(): void {
    this.lastConfigured = null;
    this.appliedCanvas = null;
    this.pendingCanvasResize = null;
    this.hasPresentedFrame = false;
  }

  computePreInitBuffer(
    width: number,
    height: number,
    devicePixelRatio: number,
    resolutionScale: number,
    isDeepZoom: boolean,
    tier: GpuTierConfig,
    isSplitKernel: boolean = false,
  ): { dpr: number; physW: number; physH: number; safeW: number; safeH: number } {
    const budget = isDeepZoom
      ? getDeepZoomDprBudget(tier.id, tier.dprBudget, isSplitKernel)
      : tier.dprBudget;
    const dpr = calculateTargetDpr(
      width,
      height,
      devicePixelRatio,
      this.isDprSettled,
      resolutionScale,
      budget,
    );
    const physW = Math.max(1, Math.floor(width * dpr));
    const physH = Math.max(1, Math.floor(height * dpr));
    const safeW = Math.max(width, Math.ceil(1 / Math.max(0.01, dpr)));
    const safeH = Math.max(height, Math.ceil(1 / Math.max(0.01, dpr)));
    return { dpr, physW, physH, safeW, safeH };
  }

  recordInitialConfigured(
    width: number,
    height: number,
    dpr: number,
    physW: number,
    physH: number,
    safeW: number,
    safeH: number,
  ): void {
    this.lastConfigured = { width, height, dpr, physW, physH };
    this.appliedCanvas = { width: safeW, height: safeH, dpr };
    this.pendingCanvasResize = null;
    this.size = { physW, physH };
  }

  configureViewportSize(input: ConfigureViewportInput): ConfigureViewportResult {
    const activeBudget = input.isDeepZoom
      ? getDeepZoomDprBudget(input.tier.id, input.tier.dprBudget, Boolean(input.isSplitKernel))
      : input.tier.dprBudget;
    const prevDpr = !input.settled ? this.lastConfigured?.dpr : undefined;
    const nextDpr = calculateTargetDpr(
      input.width,
      input.height,
      input.devicePixelRatio,
      input.settled,
      input.scale,
      activeBudget,
      prevDpr,
    );
    const physW = Math.max(1, Math.floor(input.width * nextDpr));
    const physH = Math.max(1, Math.floor(input.height * nextDpr));
    const safeW = Math.max(input.width, Math.ceil(1 / Math.max(0.01, nextDpr)));
    const safeH = Math.max(input.height, Math.ceil(1 / Math.max(0.01, nextDpr)));

    const prev = this.lastConfigured;
    if (prev && prev.width === input.width && prev.height === input.height && prev.dpr === nextDpr) {
      return {
        changed: false,
        dpr: nextDpr,
        physW,
        physH,
        cssSizeChanged: false,
        physChanged: false,
        immediateResize: null,
        markScreenDirty: false,
      };
    }

    const cssSizeChanged = !prev || prev.width !== input.width || prev.height !== input.height;
    const physChanged = !prev || prev.physW !== physW || prev.physH !== physH;
    this.lastConfigured = {
      width: input.width,
      height: input.height,
      dpr: nextDpr,
      physW,
      physH,
    };
    this.size = { physW, physH };

    if (input.applyCanvasImmediately || !this.hasPresentedFrame) {
      const prevAppliedDpr = this.appliedCanvas?.dpr;
      this.appliedCanvas = { width: safeW, height: safeH, dpr: nextDpr };
      this.pendingCanvasResize = null;
      return {
        changed: true,
        dpr: nextDpr,
        physW,
        physH,
        cssSizeChanged,
        physChanged,
        immediateResize: { width: safeW, height: safeH, dpr: nextDpr, prevDpr: prevAppliedDpr },
        markScreenDirty: true,
      };
    }

    this.pendingCanvasResize = { width: safeW, height: safeH, dpr: nextDpr };
    const markScreenDirty = !(input.settled && !cssSizeChanged && !input.isInteracting);
    return {
      changed: true,
      dpr: nextDpr,
      physW,
      physH,
      cssSizeChanged,
      physChanged,
      immediateResize: null,
      markScreenDirty,
    };
  }

  flushPendingCanvasResize(applyBufferSize: BufferResizeFn): boolean {
    const pend = this.pendingCanvasResize;
    if (!pend) return false;
    this.pendingCanvasResize = null;
    const applied = this.appliedCanvas;
    if (
      !applied ||
      applied.width !== pend.width ||
      applied.height !== pend.height ||
      applied.dpr !== pend.dpr
    ) {
      applyBufferSize(pend.width, pend.height, pend.dpr, applied?.dpr);
      this.appliedCanvas = pend;
      return true;
    }
    return false;
  }

  armDprSettleTimer(onSettle: () => void, delayMs: number = DPR_SETTLE_DELAY_MS): void {
    this.clearDprSettleTimer();
    this.dprSettleTimer = setTimeout(() => {
      this.dprSettleTimer = null;
      onSettle();
    }, delayMs);
  }

  clearDprSettleTimer(): void {
    if (this.dprSettleTimer !== null) {
      clearTimeout(this.dprSettleTimer);
      this.dprSettleTimer = null;
    }
  }
}
