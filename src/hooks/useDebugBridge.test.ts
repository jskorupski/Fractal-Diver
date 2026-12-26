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
  });
});
