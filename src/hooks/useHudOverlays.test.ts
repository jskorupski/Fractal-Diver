/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isCompactViewport, useHudOverlays } from './useHudOverlays';

describe('useHudOverlays', () => {
  const origInnerWidth = window.innerWidth;
  const origInnerHeight = window.innerHeight;

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
    vi.restoreAllMocks();
  });

  it('handles localStorage read failure gracefully and keeps dismissWhisper idempotent', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    const { result } = renderHook(() => useHudOverlays({ isInteracting: false }));
    expect(result.current.whisperDismissed).toBe(true);

    act(() => {
      result.current.dismissWhisper();
    });
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('replaces active navNotice timer, clears after 2200ms, and cancels timer on unmount', () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const { result, unmount } = renderHook(() => useHudOverlays({ isInteracting: false }));

    act(() => {
      result.current.showNavNotice('First notice');
    });
    expect(result.current.navNotice).toBe('First notice');

    act(() => {
      vi.advanceTimersByTime(1000);
      result.current.showNavNotice('Second notice');
    });
    expect(result.current.navNotice).toBe('Second notice');

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.navNotice).toBe('Second notice');

    act(() => {
      vi.advanceTimersByTime(750);
    });
    expect(result.current.navNotice).toBeNull();

    act(() => {
      result.current.showNavNotice('Mounted notice');
    });
    clearSpy.mockClear();
    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });

  it('enforces DebugPanel mutual exclusion on compact viewports and ignores null outside pointerdown targets', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    expect(isCompactViewport()).toBe(true);

    const { result } = renderHook(() => useHudOverlays({ isInteracting: false }));
    act(() => {
      result.current.setDebugExpanded(true);
    });
    expect(result.current.debugExpanded).toBe(true);

    act(() => {
      result.current.handleToggleSculptPopover();
    });
    expect(result.current.paramsEnabled).toBe(true);
    expect(result.current.debugExpanded).toBe(false);

    act(() => {
      result.current.setDebugExpanded(true);
      result.current.handleCloseDebug();
    });
    expect(result.current.debugExpanded).toBe(false);

    // Overflow toggle keeps DebugPanel open on compact viewports
    act(() => {
      result.current.setDebugExpanded(true);
      result.current.closeOverlays('overflow');
    });
    expect(result.current.debugExpanded).toBe(true);

    // Null target pointerdown must not close open panels
    act(() => {
      result.current.setParamsEnabled(true);
      const evt = new Event('pointerdown');
      Object.defineProperty(evt, 'target', { value: null });
      document.dispatchEvent(evt);
    });
    expect(result.current.paramsEnabled).toBe(true);

    // Wide desktop viewport keeps DebugPanel open when Sculpt opens
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    expect(isCompactViewport()).toBe(false);
    act(() => {
      result.current.setDebugExpanded(true);
      result.current.handleToggleSculptPopover();
    });
    expect(result.current.debugExpanded).toBe(true);
  });
});
