/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useViewportDpr } from './useViewportDpr';

describe('useViewportDpr', () => {
  const origMatchMedia = window.matchMedia;
  const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

  afterEach(() => {
    window.matchMedia = origMatchMedia;
    if (origDpr) {
      Object.defineProperty(window, 'devicePixelRatio', origDpr);
    }
    vi.restoreAllMocks();
  });

  it('tracks live resolution dppx media query changes and updates devicePixelRatio', () => {
    let changeHandler: (() => void) | null = null;
    const addEventListener = vi.fn((ev: string, fn: () => void) => {
      if (ev === 'change') changeHandler = fn;
    });
    const removeEventListener = vi.fn();
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('1dppx'),
      media: query,
      addEventListener,
      removeEventListener,
    })) as any;
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    const settleTimeRef = { current: 1 };
    const setIsSettledQualityLocked = vi.fn();
    const { result, unmount } = renderHook(() =>
      useViewportDpr({
        fractalType: 0,
        currentView: { position: [0, 0, -4], zoom: 1 },
        activeDf64: false,
        tierInfo: null,
        settleTimeRef,
        setIsSettledQualityLocked,
      }),
    );

    expect(result.current.devicePixelRatio).toBe(1);

    act(() => {
      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
      changeHandler?.();
    });

    expect(result.current.devicePixelRatio).toBe(2);
    expect(setIsSettledQualityLocked).toHaveBeenCalledWith(false);
    expect(settleTimeRef.current).toBe(0);
    expect(removeEventListener).toHaveBeenCalled();

    unmount();
  });

  it('supports legacy addListener/removeListener and keeps per-fractal precision hysteresis', () => {
    let legacyHandler: (() => void) | null = null;
    const addListener = vi.fn((fn: () => void) => {
      legacyHandler = fn;
    });
    const removeListener = vi.fn();
    window.matchMedia = vi.fn((query: string) => ({
      matches: false,
      media: query,
      addListener,
      removeListener,
    })) as any;
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    const { result, rerender, unmount } = renderHook(
      ({ fractalType, zoom }) =>
        useViewportDpr({
          fractalType,
          currentView: { position: [0, 0, -1 / zoom], zoom },
          activeDf64: false,
          tierInfo: null,
          settleTimeRef: { current: 0 },
          setIsSettledQualityLocked: vi.fn(),
        }),
      { initialProps: { fractalType: 0, zoom: 3000 } },
    );

    // Fractal 0 enters df64 at 3000x
    expect(result.current.isDeepZoom).toBe(true);
    // Inside [1800, 2400] hysteresis band, fractal 0 stays in df64
    rerender({ fractalType: 0, zoom: 2000 });
    expect(result.current.isDeepZoom).toBe(true);
    // Fractal 1 at 2000x starts in f32 (independent hysteresis state)
    rerender({ fractalType: 1, zoom: 2000 });
    expect(result.current.isDeepZoom).toBe(false);

    act(() => {
      Object.defineProperty(window, 'devicePixelRatio', { value: 1.5, configurable: true });
      legacyHandler?.();
    });
    expect(result.current.devicePixelRatio).toBe(1.5);
    expect(removeListener).toHaveBeenCalled();

    unmount();
  });

  it('rebinds the dppx media query listener when resize detects a DPR change without mql firing', () => {
    const queries: string[] = [];
    window.matchMedia = vi.fn((query: string) => {
      queries.push(query);
      return {
        matches: true,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    }) as any;
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    const { result, unmount } = renderHook(() =>
      useViewportDpr({
        fractalType: 0,
        currentView: { position: [0, 0, -4], zoom: 1 },
        activeDf64: false,
        tierInfo: null,
        settleTimeRef: { current: 1 },
        setIsSettledQualityLocked: vi.fn(),
      }),
    );

    expect(queries.some((q) => q.includes('1dppx'))).toBe(true);
    act(() => {
      Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
      window.dispatchEvent(new Event('resize'));
    });

    expect(result.current.devicePixelRatio).toBe(2);
    expect(queries.some((q) => q.includes('2dppx'))).toBe(true);
    unmount();
  });

  it('tracks pointer:coarse change, >5px resize threshold, visibilitychange, handleDprChange, and missing matchMedia', () => {
    let coarseHandler: ((e: MediaQueryListEvent) => void) | null = null;
    window.matchMedia = vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: (ev: string, fn: (e: MediaQueryListEvent) => void) => {
        if (query.includes('pointer: coarse') && ev === 'change') coarseHandler = fn;
      },
      removeEventListener: vi.fn(),
    })) as any;
    const origInnerW = window.innerWidth;
    const origInnerH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 700, configurable: true });

    const settleTimeRef = { current: 1 };
    const setIsSettledQualityLocked = vi.fn();
    const { result, unmount } = renderHook(() =>
      useViewportDpr({
        fractalType: 0,
        currentView: { position: [0, 0, -4], zoom: 1 },
        activeDf64: false,
        df64Kernel: 'split',
        tierInfo: null,
        settleTimeRef,
        setIsSettledQualityLocked,
      }),
    );

    // <= 5px resize is ignored
    act(() => {
      Object.defineProperty(window, 'innerWidth', { value: 1004, configurable: true });
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.viewportSize.width).toBe(1000);
    expect(setIsSettledQualityLocked).not.toHaveBeenCalled();

    // > 5px resize updates viewportSize and unlocks settled state
    act(() => {
      Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.viewportSize.width).toBe(1200);
    expect(setIsSettledQualityLocked).toHaveBeenCalledWith(false);
    expect(settleTimeRef.current).toBe(0);

    // pointer: coarse toggle
    act(() => {
      coarseHandler?.({ matches: true } as MediaQueryListEvent);
    });
    expect(result.current.isTouchDevice).toBe(true);

    // handleDprChange updates ref synchronously
    act(() => {
      result.current.handleDprChange(1.25);
    });
    expect(result.current.dprRef.current).toBe(1.25);

    // visibilitychange updates isVisible
    const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.isVisible).toBe(false);
    if (origVis) Object.defineProperty(document, 'visibilityState', origVis);
    else delete (document as { visibilityState?: unknown }).visibilityState;

    unmount();

    // Missing window.matchMedia still mounts cleanly
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    const { result: noMqlResult, unmount: unmountNoMql } = renderHook(() =>
      useViewportDpr({
        fractalType: 0,
        currentView: { position: [0, 0, -4], zoom: 1 },
        activeDf64: false,
        tierInfo: null,
        settleTimeRef: { current: 0 },
        setIsSettledQualityLocked: vi.fn(),
      }),
    );
    expect(noMqlResult.current.isVisible).toBe(true);
    unmountNoMql();

    Object.defineProperty(window, 'innerWidth', { value: origInnerW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origInnerH, configurable: true });
  });
});
