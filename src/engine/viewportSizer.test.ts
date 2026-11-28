/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi } from 'vitest';
import { getGpuTierConfig } from '../utils/gpuTier';
import { ViewportSizer } from './viewportSizer';

describe('ViewportSizer', () => {
  it('computes initial DPR buffer and defers settled DPR transition until flushPendingCanvasResize', () => {
    const tier = getGpuTierConfig('mobile-high');
    const sizer = new ViewportSizer(false);

    const pre = sizer.computePreInitBuffer(412, 915, 3.5, 1.0, false, tier);
    expect(pre.dpr).toBe(2.25);
    expect(pre.physW).toBe(Math.floor(412 * 2.25));
    expect(pre.physH).toBe(Math.floor(915 * 2.25));

    sizer.recordInitialConfigured(412, 915, pre.dpr, pre.physW, pre.physH, pre.safeW, pre.safeH);
    sizer.hasPresentedFrame = true;

    // Entering interactive drops DPR to 1.5 immediately
    sizer.markInteractingSync(true);
    const intRes = sizer.configureViewportSize({
      width: 412,
      height: 915,
      devicePixelRatio: 3.5,
      settled: false,
      scale: 1.0,
      isDeepZoom: false,
      tier,
      isInteracting: true,
      applyCanvasImmediately: true,
    });
    expect(intRes.changed).toBe(true);
    expect(intRes.dpr).toBe(1.5);
    expect(intRes.immediateResize).not.toBeNull();
    expect(sizer.pendingCanvasResize).toBeNull();

    // Settling without applyCanvasImmediately defers swapchain resize without setting screenDirty
    sizer.isDprSettled = true;
    const setRes = sizer.configureViewportSize({
      width: 412,
      height: 915,
      devicePixelRatio: 3.5,
      settled: true,
      scale: 1.0,
      isDeepZoom: false,
      tier,
      isInteracting: false,
      applyCanvasImmediately: false,
    });
    expect(setRes.changed).toBe(true);
    expect(setRes.dpr).toBe(2.25);
    expect(setRes.immediateResize).toBeNull();
    expect(setRes.markScreenDirty).toBe(false);
    expect(sizer.pendingCanvasResize).not.toBeNull();

    const applySpy = vi.fn();
    expect(sizer.flushPendingCanvasResize(applySpy)).toBe(true);
    expect(applySpy).toHaveBeenCalledWith(412, 915, 2.25, 1.5);
    expect(sizer.flushPendingCanvasResize(applySpy)).toBe(false);
  });

  it('arms and cancels DPR settle debounce timers cleanly', () => {
    vi.useFakeTimers();
    try {
      const sizer = new ViewportSizer(true);
      const onSettle = vi.fn();

      sizer.armDprSettleTimer(onSettle, 150);
      vi.advanceTimersByTime(100);
      expect(onSettle).not.toHaveBeenCalled();

      // Re-arming clears prior timer
      sizer.armDprSettleTimer(onSettle, 150);
      vi.advanceTimersByTime(100);
      expect(onSettle).not.toHaveBeenCalled();

      vi.advanceTimersByTime(50);
      expect(onSettle).toHaveBeenCalledTimes(1);

      sizer.armDprSettleTimer(onSettle, 150);
      sizer.clearDprSettleTimer();
      vi.advanceTimersByTime(200);
      expect(onSettle).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
