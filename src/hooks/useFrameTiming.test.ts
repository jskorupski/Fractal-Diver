/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { REFINING_SHOW_DELAY_MS, useFrameTiming } from './useFrameTiming';

describe('useFrameTiming', () => {
  let nowMs = 1000;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = 1000;
    nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  });

  afterEach(() => {
    nowSpy.mockRestore();
    vi.useRealTimers();
  });

  const makeDeps = (overrides: Partial<Parameters<ReturnType<typeof useFrameTiming>['syncRuntimeDeps']>[0]> = {}) => ({
    fractalType: 0,
    onFrameTime: vi.fn(() => true as boolean | 'waiting'),
    overrideKnobs: vi.fn(() => true),
    resetKnobs: vi.fn(),
    resetSettledTiles: vi.fn(),
    lastActualMoveTimeRef: { current: 0 },
    ...overrides,
  });

  it('delays refining indicator by REFINING_SHOW_DELAY_MS, cancels when locked/stopped, and cleans up on unmount', () => {
    const { result, unmount } = renderHook(() => useFrameTiming({ isDragging: false }));

    act(() => {
      result.current.handleSettledRenderActiveChange(true);
    });
    expect(result.current.isRefiningVisible).toBe(false);

    act(() => {
      vi.advanceTimersByTime(REFINING_SHOW_DELAY_MS - 1);
    });
    expect(result.current.isRefiningVisible).toBe(false);

    // Calling true again while timer is already armed is a no-op
    act(() => {
      result.current.handleSettledRenderActiveChange(true);
      vi.advanceTimersByTime(1);
    });
    expect(result.current.isRefiningVisible).toBe(true);

    // Locking clears refining indicator immediately
    act(() => {
      result.current.setIsSettledQualityLocked(true);
    });
    expect(result.current.isRefiningVisible).toBe(false);

    // Turning active before timer fires cancels cleanly
    act(() => {
      result.current.setIsSettledQualityLocked(false);
    });
    act(() => {
      result.current.handleSettledRenderActiveChange(true);
      result.current.handleSettledRenderActiveChange(false);
      vi.advanceTimersByTime(REFINING_SHOW_DELAY_MS + 10);
    });
    expect(result.current.isRefiningVisible).toBe(false);

    // Unmount with pending timer does not fire after teardown
    act(() => {
      result.current.handleSettledRenderActiveChange(true);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(REFINING_SHOW_DELAY_MS + 10);
    });
  });

  it('resets FPS telemetry and settled lock when fractalType changes', () => {
    const deps0 = makeDeps({ fractalType: 0 });
    const deps1 = makeDeps({ fractalType: 1 });
    const { result } = renderHook(() => useFrameTiming({ isDragging: false }));

    act(() => {
      result.current.syncRuntimeDeps(deps0);
      result.current.settleTimeRef.current = 1.0;
      result.current.tileCountRef.current = 8;
      result.current.handleFrameTime(1 / 60, false);
      nowMs += 1100;
      result.current.handleFrameTime(1 / 60, false);
      result.current.handleFrameTime(0.016, false, {
        mode: 'settled-slice',
        tileCount: 8,
        sampleIndex: 0,
        tileIndex: 7,
        completedAccumulation: true,
      });
    });

    expect(result.current.isSettledQualityLocked).toBe(true);
    expect(result.current.fpsRef.current).toBeGreaterThan(0);
    expect(result.current.tileCountRef.current).toBe(8);

    act(() => {
      result.current.syncRuntimeDeps(deps1);
    });
    expect(result.current.isSettledQualityLocked).toBe(false);
    expect(result.current.fpsRef.current).toBe(0);
    expect(result.current.tileCountRef.current).toBe(1);
  });

  it('supersedes camera transition epochs and auto-clears after 2500ms or first stationary frame', () => {
    const deps = makeDeps();
    const { result } = renderHook(() => useFrameTiming({ isDragging: false }));
    act(() => {
      result.current.syncRuntimeDeps(deps);
      result.current.startCameraTransition();
    });
    expect(result.current.isTransitioning).toBe(true);

    // Second call supersedes first timer epoch
    act(() => {
      vi.advanceTimersByTime(1500);
      result.current.startCameraTransition();
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.isTransitioning).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.isTransitioning).toBe(false);

    // Stationary non-slice frame cancels transition early and skips forwarding
    act(() => {
      result.current.startCameraTransition();
      (deps.onFrameTime as ReturnType<typeof vi.fn>).mockClear();
      result.current.handleFrameTime(0.016, false);
    });
    expect(result.current.isTransitioning).toBe(false);
    expect(deps.onFrameTime).not.toHaveBeenCalled();
  });

  it('skips settled unlock on no-op knob edits and preserves controller pre-split on handleResetDebugKnobs', () => {
    const overrideKnobs = vi.fn((knobs: Record<string, unknown>) => Boolean(knobs.settledSteps !== 100));
    const resetKnobs = vi.fn();
    const resetSettledTiles = vi.fn();
    const deps = makeDeps({ overrideKnobs, resetKnobs, resetSettledTiles });
    const { result } = renderHook(() => useFrameTiming({ isDragging: false }));

    act(() => {
      result.current.syncRuntimeDeps(deps);
      result.current.settleTimeRef.current = 1.0;
      result.current.setIsSettledQualityLocked(true);
    });

    // No-op edit (overrideKnobs returns false) keeps settled lock untouched
    act(() => {
      result.current.handleUpdateDebugKnobs({ settledSteps: 100 });
    });
    expect(overrideKnobs).toHaveBeenCalledWith({ settledSteps: 100 });
    expect(result.current.isSettledQualityLocked).toBe(true);

    // Real settled edit unlocks quality and resets settleTimeRef
    act(() => {
      result.current.handleUpdateDebugKnobs({ settledSteps: 240 });
    });
    expect(result.current.isSettledQualityLocked).toBe(false);
    expect(result.current.settleTimeRef.current).toBe(0);

    // handleResetDebugKnobs resets tileCountRef without calling resetSettledTiles (preserves K=8/K=4 pre-split)
    act(() => {
      result.current.settleTimeRef.current = 1.0;
      result.current.tileCountRef.current = 8;
      result.current.setIsSettledQualityLocked(true);
      result.current.handleResetDebugKnobs();
    });
    expect(resetKnobs).toHaveBeenCalledTimes(1);
    expect(resetSettledTiles).not.toHaveBeenCalled();
    expect(result.current.tileCountRef.current).toBe(1);
    expect(result.current.settleTimeRef.current).toBe(0);
    expect(result.current.isSettledQualityLocked).toBe(false);

    // handleAccumulationInvalidated explicitly calls resetSettledTiles
    act(() => {
      result.current.handleAccumulationInvalidated();
    });
    expect(resetSettledTiles).toHaveBeenCalledTimes(1);
  });

  it('guards 100ms isActuallyMoving on direct lock and recovers FPS after long idle gaps', () => {
    const onFrameTime = vi.fn(() => false as boolean | 'waiting');
    const lastActualMoveTimeRef = { current: nowMs };
    const deps = makeDeps({ onFrameTime, lastActualMoveTimeRef });
    const { result } = renderHook(() => useFrameTiming({ isDragging: false }));

    act(() => {
      result.current.syncRuntimeDeps(deps);
      result.current.settleTimeRef.current = 1.0;
      // Within 100ms of last actual move -> must not lock yet
      result.current.handleFrameTime(0.016, false);
    });
    expect(result.current.isSettledQualityLocked).toBe(false);
    expect(result.current.fpsRef.current).toBe(63);

    // Long idle gap (>1500ms) re-seeds FPS from delta rather than dividing by idle gap
    act(() => {
      nowMs += 2000;
      result.current.handleFrameTime(1 / 30, false);
    });
    expect(result.current.isSettledQualityLocked).toBe(true);
    expect(result.current.fpsRef.current).toBe(30);

    // Locked stationary frame is ignored completely
    onFrameTime.mockClear();
    act(() => {
      result.current.handleFrameTime(0.016, false);
    });
    expect(onFrameTime).not.toHaveBeenCalled();
  });
});
