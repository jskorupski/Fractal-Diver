/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import { buildDefaultViewState, type FractalViewState } from '../utils/debugBridge';
import { useDebugBridge } from './useDebugBridge';

function setupBridge() {
  const fractalTypeRef = { current: 0 };
  const initialView = buildDefaultViewState('0');
  const fractalViewsRef = {
    current: { 0: initialView, 4: buildDefaultViewState('4') } as Record<number, FractalViewState>,
  };
  const viewHistoryRef = { current: [] as unknown[] };
  const redoHistoryRef = { current: [] as unknown[] };
  const isInsideFractalRef = { current: false };
  const isSettledQualityLockedRef = { current: true };
  const settleTimeRef = { current: 1 };
  const renderCountRef = { current: 5 };
  const fpsRef = { current: 60 };
  const dprRef = { current: 1.5 };
  const viewportSizeRef = { current: { width: 1280, height: 720 } };
  const panelsRef = {
    current: { paramsEnabled: false, slicerExpanded: false, debugExpanded: false },
  };

  const setParamsEnabled = vi.fn();
  const setSlicerExpanded = vi.fn();
  const setWorldPickerOpen = vi.fn();
  const setOverflowOpen = vi.fn();
  const setDebugExpanded = vi.fn();
  const setIsSettledQualityLocked = vi.fn((locked: React.SetStateAction<boolean>) => {
    isSettledQualityLockedRef.current =
      typeof locked === 'function' ? locked(isSettledQualityLockedRef.current) : locked;
  });
  const startCameraTransition = vi.fn();
  const resetTilesAndRef = vi.fn();
  const syncInsideForView = vi.fn();
  const onBeforeCameraJumpRef = { current: vi.fn() };
  const patchFractalView = vi.fn(
    (type: number, updater: (cur: FractalViewState) => FractalViewState) => {
      const cur = fractalViewsRef.current[type];
      if (!cur) return;
      fractalViewsRef.current[type] = updater(cur);
    },
  );

  const hook = renderHook(() =>
    useDebugBridge({
      views: {
        fractalTypeRef,
        fractalViewsRef,
        viewHistoryRef: viewHistoryRef as any,
        redoHistoryRef: redoHistoryRef as any,
        setViewHistory: vi.fn(),
        setRedoHistory: vi.fn(),
        setFractalType: vi.fn((t: React.SetStateAction<number>) => {
          fractalTypeRef.current = typeof t === 'function' ? t(fractalTypeRef.current) : t;
        }),
        setFractalViews: vi.fn(),
        setIsInsideFractal: vi.fn(),
        isInsideFractalRef,
        setCameraJumpId: vi.fn(),
        patchFractalView,
        syncInsideForView,
      },
      timing: {
        isSettledQualityLockedRef,
        settleTimeRef,
        renderCountRef,
        fpsRef,
        setIsSettledQualityLocked,
        startCameraTransition,
        resetTilesAndRef,
      },
      viewport: { dprRef, viewportSizeRef },
      overlays: {
        panelsRef,
        setParamsEnabled,
        setSlicerExpanded,
        setWorldPickerOpen,
        setOverflowOpen,
        setDebugExpanded,
      },
      onBeforeCameraJumpRef,
    }),
  );

  return {
    hook,
    fractalViewsRef,
    isSettledQualityLockedRef,
    settleTimeRef,
    setParamsEnabled,
    setSlicerExpanded,
    setWorldPickerOpen,
    setOverflowOpen,
    setDebugExpanded,
    setIsSettledQualityLocked,
    syncInsideForView,
    onBeforeCameraJumpRef,
    patchFractalView,
  };
}

describe('useDebugBridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('toggles mutually exclusive panels via setPanels({ slicerExpanded / paramsEnabled })', () => {
    const s = setupBridge();
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    act(() => {
      bridge.setPanels({ slicerExpanded: true });
    });
    expect(s.setSlicerExpanded).toHaveBeenCalledWith(true);
    expect(s.setParamsEnabled).toHaveBeenCalledWith(false);
    expect(s.setWorldPickerOpen).toHaveBeenCalledWith(false);
    expect(s.setOverflowOpen).toHaveBeenCalledWith(false);

    act(() => {
      bridge.setPanels({ paramsEnabled: true, debugExpanded: true });
    });
    expect(s.setParamsEnabled).toHaveBeenCalledWith(true);
    expect(s.setSlicerExpanded).toHaveBeenCalledWith(false);
    expect(s.setDebugExpanded).toHaveBeenCalledWith(true);

    s.hook.unmount();
    expect(window.__FRACTAL_DIVER_DEBUG__).toBeUndefined();
  });

  it('reads/merges RenderConfig and handles concurrent state drift in setView updater', () => {
    const s = setupBridge();
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    expect(bridge.getRenderConfig?.()).toEqual(DEFAULT_RENDER_CONFIG);

    act(() => {
      bridge.setRenderConfig?.({ lighting: { keyIntensity: 1.8 }, flags: { aoEnabled: false } });
    });
    expect(s.settleTimeRef.current).toBe(0);
    expect(s.setIsSettledQualityLocked).toHaveBeenCalledWith(false);
    expect(bridge.getRenderConfig?.()?.lighting.keyIntensity).toBe(1.8);
    expect(bridge.getRenderConfig?.()?.flags.aoEnabled).toBe(false);

    // Simulate concurrent view mutation before functional updater runs (cur !== curSnap branch)
    s.patchFractalView.mockImplementationOnce((type, updater) => {
      const concurrent: FractalViewState = {
        ...s.fractalViewsRef.current[type],
        parameters: {
          ...s.fractalViewsRef.current[type].parameters,
          param2: 0.75,
        },
      };
      s.fractalViewsRef.current[type] = updater(concurrent);
    });

    act(() => {
      bridge.setView({
        position: [0, 0, -3],
        focusDist: 3,
        parameters: { param1: 10 },
        renderConfig: { material: { exposure: 2.0 } },
      });
    });

    const updated = s.fractalViewsRef.current[0];
    expect(updated.focusDist).toBe(3);
    expect(updated.parameters.param1).toBe(10);
    expect(updated.parameters.param2).toBe(0.75);
    expect(updated.renderConfig?.material.exposure).toBe(2.0);
    // syncInsideForView receives the resolved post-drift view and onBeforeCameraJumpRef ran
    expect(s.onBeforeCameraJumpRef.current).toHaveBeenCalledTimes(1);
    expect(s.syncInsideForView).toHaveBeenLastCalledWith(
      0,
      expect.objectContaining({
        parameters: expect.objectContaining({ param1: 10, param2: 0.75 }),
      }),
      expect.objectContaining({ param1: 10, param2: 0.75 }),
      expect.any(Object),
    );
  });

  it('guards null setView inputs and syncs inside state when setRenderConfig flips slicerInvert while enabled', () => {
    const s = setupBridge();
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    act(() => {
      bridge.setView(null as unknown as Parameters<typeof bridge.setView>[0]);
      bridge.setRenderConfig?.(null as unknown as Parameters<NonNullable<typeof bridge.setRenderConfig>>[0]);
    });
    expect(s.patchFractalView).not.toHaveBeenCalled();

    s.fractalViewsRef.current[0] = {
      ...s.fractalViewsRef.current[0],
      slicer: { enabled: true, axis: 2, offset: 0 },
    };
    act(() => {
      bridge.setRenderConfig?.({ flags: { slicerInvert: true } });
    });
    expect(s.syncInsideForView).toHaveBeenCalledWith(
      0,
      expect.any(Object),
      expect.any(Object),
      expect.objectContaining({ enabled: true, invert: true }),
    );
  });

  it('handles paramsEnabled mutual exclusion, fractal-only setView sync, invalid resetView, and missing activeView', () => {
    const s = setupBridge();
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    act(() => {
      bridge.setPanels({ paramsEnabled: true });
    });
    expect(s.setParamsEnabled).toHaveBeenCalledWith(true);
    expect(s.setSlicerExpanded).toHaveBeenCalledWith(false);
    expect(s.setWorldPickerOpen).toHaveBeenCalledWith(false);
    expect(s.setOverflowOpen).toHaveBeenCalledWith(false);

    // Switching fractal via setView with no deltas still syncs inside state
    s.syncInsideForView.mockClear();
    act(() => {
      bridge.setView({ fractalType: 4 });
    });
    expect(s.syncInsideForView).toHaveBeenCalledTimes(1);

    // Invalid fractal types on resetView / setView are safe no-ops
    s.patchFractalView.mockClear();
    act(() => {
      bridge.resetView(99);
      bridge.setView({ fractalType: 99 });
    });
    expect(s.patchFractalView).not.toHaveBeenCalled();

    // Switching to valid fractal without cached view resets inside flag and returns null snapshots
    delete s.fractalViewsRef.current[3];
    act(() => {
      bridge.setFractalType(3);
    });
    expect(s.hook.result.current).toBeUndefined();
    expect(bridge.getState().renderConfig).toBeNull();
    expect(bridge.getState().view).toBeNull();
    expect(bridge.getRenderConfig?.()).toBeNull();
  });

  it('mutually excludes DebugPanel and dock panels on compact viewports via setPanels', () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 768 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1024 });
    try {
      const s = setupBridge();
      const bridge = window.__FRACTAL_DIVER_DEBUG__!;

      act(() => {
        bridge.setPanels({ debugExpanded: true });
      });
      expect(s.setDebugExpanded).toHaveBeenCalledWith(true);
      expect(s.setParamsEnabled).toHaveBeenCalledWith(false);
      expect(s.setSlicerExpanded).toHaveBeenCalledWith(false);
      expect(s.setWorldPickerOpen).toHaveBeenCalledWith(false);
      expect(s.setOverflowOpen).toHaveBeenCalledWith(false);

      s.setDebugExpanded.mockClear();
      act(() => {
        bridge.setPanels({ paramsEnabled: true });
      });
      expect(s.setDebugExpanded).toHaveBeenCalledWith(false);

      s.setDebugExpanded.mockClear();
      act(() => {
        bridge.setPanels({ slicerExpanded: true });
      });
      expect(s.setDebugExpanded).toHaveBeenCalledWith(false);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origW });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
    }
  });
});
