/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { act, renderHook } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import { buildDefaultViewState } from '../utils/debugBridge';
import type { ViewNavMode } from '../utils/viewHistory';
import { useFractalViews } from './useFractalViews';

function setupViews(bootView: Parameters<typeof useFractalViews>[0]['bootView'] = null) {
  const settleTimeRef = { current: 1 };
  const setIsSettledQualityLocked = vi.fn();
  const startCameraTransition = vi.fn();
  const resetTilesAndRef = vi.fn();
  const onFractalChangedOverlays = vi.fn();
  const onBeforeCameraJumpRef = { current: vi.fn() };
  const onRestoreNavModeRef = { current: vi.fn<(mode: ViewNavMode) => void>() };

  const hook = renderHook(() =>
    useFractalViews({
      bootView,
      settleTimeRef,
      setIsSettledQualityLocked,
      startCameraTransition,
      resetTilesAndRef,
      onFractalChangedOverlays,
      onBeforeCameraJumpRef,
      onRestoreNavModeRef,
    }),
  );

  return {
    hook,
    settleTimeRef,
    setIsSettledQualityLocked,
    startCameraTransition,
    resetTilesAndRef,
    onFractalChangedOverlays,
    onBeforeCameraJumpRef,
    onRestoreNavModeRef,
  };
}

describe('useFractalViews', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('handles patchFractalView missing target, no-op return, and concurrent state drift', () => {
    const s = setupViews();
    const initial = s.hook.result.current.fractalViews[0];

    act(() => {
      s.hook.result.current.patchFractalView(999, (cur) => cur);
      s.hook.result.current.patchFractalView(0, (cur) => cur);
    });
    expect(s.hook.result.current.fractalViews[0]).toBe(initial);

    // Trigger two functional updates back-to-back in the same React batch so the second sees cur !== curSnap
    act(() => {
      s.hook.result.current.patchFractalView(0, (cur) => ({
        ...cur,
        parameters: { ...cur.parameters, param1: 11 },
      }));
      s.hook.result.current.patchFractalView(0, (cur) => ({
        ...cur,
        parameters: { ...cur.parameters, param2: 0.7 },
      }));
    });
    expect(s.hook.result.current.fractalViews[0].parameters.param1).toBe(11);
    expect(s.hook.result.current.fractalViews[0].parameters.param2).toBe(0.7);
  });

  it('preserves slicerInvert on Sculpt Reset (handleResetParams) and records undoable waypoint', () => {
    const s = setupViews();
    const invRc = {
      ...DEFAULT_RENDER_CONFIG,
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 2.2 },
      flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: true, aoEnabled: false },
    };

    act(() => {
      s.hook.result.current.updateCurrentView({
        parameters: { param1: 14, baseColor: '#123456' },
        slicer: { enabled: true, axis: 2, offset: 0.25 },
        renderConfig: invRc,
      });
    });

    act(() => {
      s.hook.result.current.handleResetParams();
    });

    const after = s.hook.result.current.fractalViews[0];
    expect(after.parameters.param1).toBe(buildDefaultViewState('0').parameters.param1);
    expect(after.renderConfig.lighting.keyIntensity).toBe(DEFAULT_RENDER_CONFIG.lighting.keyIntensity);
    expect(after.renderConfig.flags.aoEnabled).toBe(DEFAULT_RENDER_CONFIG.flags.aoEnabled);
    // Slicer setting stays preserved
    expect(after.renderConfig.flags.slicerInvert).toBe(true);
    expect(s.hook.result.current.viewHistory).toHaveLength(1);

    // Repeating Sculpt Reset with nothing changed does not push duplicate history
    act(() => {
      s.hook.result.current.handleResetParams();
    });
    expect(s.hook.result.current.viewHistory).toHaveLength(1);

    // Undo restores previous Sculpt tweaks
    act(() => {
      s.hook.result.current.handleStepBack();
    });
    expect(s.hook.result.current.fractalViews[0].parameters.param1).toBe(14);
    expect(s.hook.result.current.fractalViews[0].renderConfig.lighting.keyIntensity).toBe(2.2);
  });

  it('resets isInsideFractalRef synchronously on resetView and ignores empty stepHistory / invalid fractal switches', () => {
    const s = setupViews();

    act(() => {
      s.hook.result.current.handleStepBack();
      s.hook.result.current.handleStepForward();
      s.hook.result.current.handleSelectFractal(0);
      s.hook.result.current.handleSelectFractal(99);
      s.hook.result.current.restoreDecodedView(99, buildDefaultViewState('0'));
    });
    expect(s.hook.result.current.fractalType).toBe(0);
    expect(s.onFractalChangedOverlays).not.toHaveBeenCalled();

    // Mark inside, mutate view, then resetView and confirm synchronous ref clear
    act(() => {
      s.hook.result.current.isInsideFractalRef.current = true;
      s.hook.result.current.setIsInsideFractal(true);
      s.hook.result.current.updateCurrentView({ parameters: { param1: 13 } });
    });

    act(() => {
      s.hook.result.current.resetView();
    });
    expect(s.hook.result.current.isInsideFractalRef.current).toBe(false);
    expect(s.hook.result.current.viewHistory).toHaveLength(1);
    expect(s.onBeforeCameraJumpRef.current).toHaveBeenCalledTimes(1);
    expect(s.resetTilesAndRef).toHaveBeenCalledTimes(1);
  });

  it('restores array rotation and navMode without gliding on same-camera parameter-only restoreDecodedView', () => {
    const s = setupViews();
    const cur = s.hook.result.current.fractalViews[0];
    s.startCameraTransition.mockClear();
    s.settleTimeRef.current = 1;
    s.setIsSettledQualityLocked.mockClear();

    act(() => {
      s.hook.result.current.restoreDecodedView(0, {
        position: [...cur.position],
        focusDist: cur.focusDist,
        rotation: [cur.rotation.x, cur.rotation.y, cur.rotation.z, cur.rotation.w],
        parameters: { ...cur.parameters, param1: 9.5 },
        slicer: { ...cur.slicer },
        renderConfig: cur.renderConfig,
      });
    });

    expect(s.startCameraTransition).not.toHaveBeenCalled();
    expect(s.settleTimeRef.current).toBe(0);
    expect(s.setIsSettledQualityLocked).toHaveBeenCalledWith(false);
    expect(s.hook.result.current.fractalViews[0].parameters.param1).toBe(9.5);

    // Changing navMode triggers glide and invokes onRestoreNavModeRef
    act(() => {
      s.hook.result.current.restoreDecodedView(0, {
        position: [...cur.position],
        focusDist: cur.focusDist,
        rotation: new THREE.Quaternion(0, 0, 0, 1),
        parameters: { ...cur.parameters },
        slicer: { ...cur.slicer },
        renderConfig: cur.renderConfig,
        navMode: 'fly',
      });
    });
    expect(s.onRestoreNavModeRef.current).toHaveBeenCalledWith('fly');
    expect(s.startCameraTransition).toHaveBeenCalledTimes(1);
  });

  it('handles missing target view on handleSelectFractal and handleResetParams safely', () => {
    const s = setupViews();
    act(() => {
      s.hook.result.current.handleSelectFractal(3);
    });
    expect(s.hook.result.current.fractalType).toBe(3);

    const viewsWithout5 = { ...s.hook.result.current.fractalViewsRef.current };
    delete viewsWithout5[5];
    s.hook.result.current.fractalViewsRef.current = viewsWithout5;

    act(() => {
      s.hook.result.current.handleSelectFractal(5);
    });
    expect(s.hook.result.current.isInsideFractalRef.current).toBe(false);

    act(() => {
      s.hook.result.current.handleResetParams();
    });
    expect(s.hook.result.current.fractalType).toBe(5);
  });
});
