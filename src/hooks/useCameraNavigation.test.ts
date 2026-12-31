/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { act, renderHook } from '@testing-library/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnchorReticleHandle } from '../components/AnchorReticle';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import {
  INSPECT_FOCAL_LENGTH,
  cameraToLegacy,
  getHomeFocusDist,
  getPrecisionMinFocusDist,
} from '../utils/cpuFractalDE';
import type { FractalViewState } from '../utils/debugBridge';
import { useCameraNavigation } from './useCameraNavigation';

function makeView(
  fractalType: number,
  overrides?: Partial<FractalViewState>,
): FractalViewState {
  const cfg = FRACTAL_CONFIGS[String(fractalType)];
  const rot = new THREE.Quaternion().setFromEuler(cfg.rotation).normalize();
  const focusDist = 5.0 / cfg.zoom;
  const pos: [number, number, number] = [0, 0, -focusDist];
  const leg = cameraToLegacy({ position: pos, rotation: rot, focusDist });
  return {
    zoom: leg.zoom,
    offset: leg.offset,
    rotation: leg.rotation,
    position: pos,
    focusDist,
    parameters: { qualityOffset: 0, ...cfg.parameters },
    slicer: { ...cfg.slicer },
    renderConfig: {
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting },
      material: { ...DEFAULT_RENDER_CONFIG.material },
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere },
      flags: { ...DEFAULT_RENDER_CONFIG.flags },
    },
    ...overrides,
  };
}

function setupNav(options?: {
  fractalType?: number;
  view?: FractalViewState;
  isUiFaded?: boolean;
  isInteracting?: boolean;
  viewport?: { width: number; height: number };
}) {
  const initialType = options?.fractalType ?? 0;
  const initialView = options?.view ?? makeView(initialType);
  const fractalTypeRef = { current: initialType };
  const fractalViewsRef: React.MutableRefObject<Record<number, FractalViewState>> = {
    current: { [initialType]: initialView },
  };
  const interactiveIterationsRef = {
    current: FRACTAL_CONFIGS[String(initialType)].defaultInteractiveIterations,
  };
  const isInsideFractalRef = { current: false };
  const isInteractingRef = { current: options?.isInteracting ?? false };
  const viewportSizeRef = { current: options?.viewport ?? { width: 1280, height: 720 } };
  const reticleShow = vi.fn();
  const reticleRef = { current: { show: reticleShow } as AnchorReticleHandle };

  const setIsInsideFractal = vi.fn((v: boolean) => {
    isInsideFractalRef.current = v;
  });
  const setIsInteracting = vi.fn((v: boolean) => {
    isInteractingRef.current = v;
  });
  const setInteractionType = vi.fn();
  const syncInsideForView = vi.fn();
  const patchFractalView = vi.fn((targetType: number, updater: (cur: FractalViewState) => FractalViewState) => {
    const cur = fractalViewsRef.current[targetType];
    if (cur) fractalViewsRef.current[targetType] = updater(cur);
  });
  const pushViewToHistory = vi.fn();
  const startCameraTransition = vi.fn();
  const setCameraJumpId = vi.fn();
  const setKeyboardDragResetNonce = vi.fn();
  const showNavNotice = vi.fn();
  const getActiveFocalLength = vi.fn(() => INSPECT_FOCAL_LENGTH);

  const hook = renderHook(
    ({
      fractalType = initialType,
      currentView = fractalViewsRef.current[fractalType] ?? initialView,
      isUiFaded = options?.isUiFaded ?? false,
    }: {
      fractalType?: number;
      currentView?: FractalViewState;
      isUiFaded?: boolean;
    }) => {
      fractalTypeRef.current = fractalType;
      return useCameraNavigation({
        fractalType,
        currentView,
        fractalTypeRef,
        fractalViewsRef,
        interactiveIterationsRef,
        isInsideFractalRef,
        setIsInsideFractal,
        isInteractingRef,
        setIsInteracting,
        setInteractionType,
        viewportSizeRef,
        reticleRef,
        isUiFaded,
        getActiveFocalLength,
        syncInsideForView,
        patchFractalView,
        pushViewToHistory,
        startCameraTransition,
        setCameraJumpId,
        setKeyboardDragResetNonce,
        showNavNotice,
      });
    },
    { initialProps: { fractalType: initialType, currentView: initialView, isUiFaded: options?.isUiFaded ?? false } as { fractalType?: number; currentView?: FractalViewState; isUiFaded?: boolean } },
  );

  return {
    hook,
    fractalTypeRef,
    fractalViewsRef,
    isInsideFractalRef,
    isInteractingRef,
    reticleShow,
    setIsInsideFractal,
    setIsInteracting,
    setInteractionType,
    syncInsideForView,
    patchFractalView,
    pushViewToHistory,
    startCameraTransition,
    setCameraJumpId,
    setKeyboardDragResetNonce,
    showNavNotice,
    getActiveFocalLength,
  };
}

function makePointerEvent(btnEl: HTMLButtonElement, overrides?: Partial<{ pointerType: string; button: number }>) {
  return {
    pointerType: overrides?.pointerType ?? 'mouse',
    button: overrides?.button ?? 0,
    currentTarget: btnEl,
  } as unknown as ReactPointerEvent<HTMLButtonElement>;
}

describe('useCameraNavigation', () => {
  let nowMs = 1000;
  let nextRafId = 1;
  let rafQueue: Map<number, FrameRequestCallback>;

  beforeEach(() => {
    nowMs = 1000;
    nextRafId = 1;
    rafQueue = new Map();
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafQueue.delete(id);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const flushRaf = (dtMs: number) => {
    nowMs += dtMs;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(nowMs);
    }
  };

  it('runs 160ms Fly-hold ramp via RAF, refreshes unsliced inside state on stop, and ignores right-click', () => {
    const ctx = setupNav({ fractalType: 0 });
    const btn = document.createElement('button');

    // Non-left mouse pointerdown is ignored
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn, { button: 2 }));
    });
    expect(ctx.patchFractalView).not.toHaveBeenCalled();

    // Left pointerdown fires immediate tap step and schedules RAF
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
    });
    const afterTapZ = ctx.fractalViewsRef.current[0].position[2];
    expect(afterTapZ).toBeGreaterThan(-5.0 / 1.2);
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);

    // Sub-160ms tick does not enter holding state
    act(() => flushRaf(100));
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);

    // Crossing 160ms enters holding mode and begins continuous repeat steps
    act(() => flushRaf(80));
    expect(ctx.hook.result.current.isFlyHolding).toBe(true);
    expect(ctx.hook.result.current.flyHoldDir).toBe(1);
    expect(ctx.setIsInteracting).toHaveBeenCalledWith(true);
    expect(ctx.setInteractionType).toHaveBeenCalledWith(2);

    const beforeHoldTickZ = ctx.fractalViewsRef.current[0].position[2];
    act(() => flushRaf(32));
    expect(ctx.fractalViewsRef.current[0].position[2]).toBeGreaterThan(beforeHoldTickZ);

    // Releasing inside button stops hold, refreshes unsliced inside state, and dedups trailing click
    const callsBeforeStop = ctx.syncInsideForView.mock.calls.length;
    const patchesBeforeRelease = ctx.patchFractalView.mock.calls.length;
    const upInside = new Event('pointerup');
    Object.defineProperty(upInside, 'target', { value: btn });
    act(() => {
      window.dispatchEvent(upInside);
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);
    expect(ctx.setIsInteracting).toHaveBeenLastCalledWith(false);
    expect(ctx.setInteractionType).toHaveBeenLastCalledWith(0);
    expect(ctx.syncInsideForView.mock.calls.length).toBe(callsBeforeStop + 1);

    // Trailing click immediately after in-bounds pointerup is deduplicated
    act(() => {
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBeforeRelease);

    // Next click after dedup executes normally
    act(() => {
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBeforeRelease + 1);
  });

  it('clears flyPointerHandledRef on pointerup outside, pointercancel, blur, toggleNavMode, and fractalType switch', () => {
    const ctx = setupNav({ fractalType: 0 });
    const btn = document.createElement('button');
    const outside = document.createElement('div');

    // Release outside clears flyPointerHandledRef immediately (no dedup swallowing next click)
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
    });
    const upOutside = new Event('pointerup');
    Object.defineProperty(upOutside, 'target', { value: outside });
    act(() => {
      window.dispatchEvent(upOutside);
    });
    const countAfterOutside = ctx.patchFractalView.mock.calls.length;
    act(() => {
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(countAfterOutside + 1);

    // pointercancel and blur stop active holds
    for (const evName of ['pointercancel', 'blur'] as const) {
      act(() => {
        ctx.hook.result.current.handleFlyPointerDown(-1)(makePointerEvent(btn));
        flushRaf(180);
      });
      expect(ctx.hook.result.current.isFlyHolding).toBe(true);
      act(() => {
        window.dispatchEvent(new Event(evName));
      });
      expect(ctx.hook.result.current.isFlyHolding).toBe(false);
    }

    // toggleNavMode stops active hold, emits notice, and re-syncs inside state for new focal length
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
      flushRaf(180);
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(true);
    const syncBeforeToggle = ctx.syncInsideForView.mock.calls.length;
    act(() => {
      ctx.hook.result.current.toggleNavMode();
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);
    expect(ctx.hook.result.current.navMode).toBe('fly');
    expect(ctx.showNavNotice).toHaveBeenCalledWith(expect.stringContaining('Fly mode'));
    expect(ctx.syncInsideForView.mock.calls.length).toBe(syncBeforeToggle + 1);

    // Toggle back to inspect skips Fly notice
    const noticeCount = ctx.showNavNotice.mock.calls.length;
    act(() => {
      ctx.hook.result.current.toggleNavMode();
    });
    expect(ctx.hook.result.current.navMode).toBe('inspect');
    expect(ctx.showNavNotice.mock.calls.length).toBe(noticeCount);

    // fractalType change stops active hold and clears pending dedup timer
    const view1 = makeView(1);
    ctx.fractalViewsRef.current[1] = view1;
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
      flushRaf(180);
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(true);
    ctx.hook.rerender({ fractalType: 1, currentView: view1 });
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);
    expect(rafQueue.size).toBe(0);
  });

  it('handles stopFlyHold(true) on sliced views, pointerup timer clear, and commitNavCam jumps', () => {
    const slicedView = makeView(0, { slicer: { enabled: true, axis: 2, offset: 0 } });
    const ctx = setupNav({ fractalType: 0, view: slicedView });
    const btn = document.createElement('button');

    // Sliced view skips syncInsideForView on stopFlyHold
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
      flushRaf(180);
    });
    const syncBefore = ctx.syncInsideForView.mock.calls.length;
    act(() => {
      ctx.hook.result.current.stopFlyHold(true);
    });
    expect(ctx.syncInsideForView.mock.calls.length).toBe(syncBefore);

    // Timer clears flyPointerHandledRef cleanly after 0ms timeout
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
    });
    const upInside = new Event('pointerup');
    Object.defineProperty(upInside, 'target', { value: btn });
    act(() => {
      window.dispatchEvent(upInside);
      vi.advanceTimersByTime(1);
    });
    const patchesBefore = ctx.patchFractalView.mock.calls.length;
    act(() => {
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBefore + 1);

    // handleZoomInOneLevel: valid zoom, empty sky notice, and precision limit silence
    act(() => {
      ctx.hook.result.current.handleZoomInOneLevel();
    });
    expect(ctx.reticleShow).toHaveBeenLastCalledWith(640, 360, 'dive');

    ctx.fractalViewsRef.current[0] = makeView(0, {
      position: [0, 20, -20],
      focusDist: 5,
    });
    act(() => {
      ctx.hook.result.current.handleZoomInOneLevel();
    });
    expect(ctx.showNavNotice).toHaveBeenCalledWith('Aim at fractal to zoom in');

    const noticesAtLimit = ctx.showNavNotice.mock.calls.length;
    const minD = getPrecisionMinFocusDist(0, [0, 0, -1]);
    ctx.fractalViewsRef.current[0] = makeView(0, {
      position: [0, 0, -1],
      focusDist: minD,
    });
    act(() => {
      ctx.hook.result.current.handleZoomInOneLevel();
    });
    expect(ctx.showNavNotice.mock.calls.length).toBe(noticesAtLimit);

    // handleSurfaceOneLevelClick & handleSurfaceToOverview
    ctx.fractalViewsRef.current[0] = makeView(0, {
      position: [0, 0, -1.5],
      focusDist: 0.5,
    });
    act(() => {
      ctx.hook.result.current.handleSurfaceOneLevelClick();
    });
    expect(ctx.reticleShow).toHaveBeenLastCalledWith(640, 360, 'surface');

    act(() => {
      ctx.hook.result.current.handleSurfaceToOverview();
    });
    expect(ctx.fractalViewsRef.current[0].focusDist).toBeCloseTo(getHomeFocusDist(0), 6);
  });

  it('handles handleRollStep waypoints/drag-reset and null-view guards cleanly', () => {
    const moveTimeRef = { current: 0 };
    const ctx = setupNav({ fractalType: 0, isInteracting: true });
    act(() => {
      ctx.hook.result.current.bindLastActualMoveTimeRef(moveTimeRef);
    });

    const rotBefore = ctx.fractalViewsRef.current[0].rotation.clone();
    act(() => {
      ctx.hook.result.current.handleRollStep(1, false);
    });
    expect(ctx.pushViewToHistory).toHaveBeenCalledTimes(1);
    expect(ctx.setKeyboardDragResetNonce).toHaveBeenCalledTimes(1);
    expect(moveTimeRef.current).toBe(nowMs);
    expect(ctx.fractalViewsRef.current[0].rotation.angleTo(rotBefore)).toBeCloseTo(0.12, 6);

    // Repeat step within 800ms skips extra history waypoint
    nowMs += 200;
    act(() => {
      ctx.hook.result.current.handleRollStep(-1, true);
    });
    expect(ctx.pushViewToHistory).toHaveBeenCalledTimes(1);

    // Null view guards safely no-op
    delete ctx.fractalViewsRef.current[0];
    const patches = ctx.patchFractalView.mock.calls.length;
    act(() => {
      ctx.hook.result.current.handleZoomInOneLevel();
      ctx.hook.result.current.handleSurfaceOneLevel();
      ctx.hook.result.current.handleSurfaceToOverview();
      ctx.hook.result.current.handleMoveStep('fly', 1, false);
      ctx.hook.result.current.handleRollStep(1, false);
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patches);
  });

  it('computes Apollonian canOverview across world axes 0/1/2 with slicerInvert, View Peel, and UI-fade caching', () => {
    const homeD = getHomeFocusDist(5);
    const identity = new THREE.Quaternion();
    const lookNegZ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

    // World Z at homeD looking +Z: normal -> false, inverted -> true
    const zNormal = makeView(5, {
      position: [0, 0, -homeD],
      focusDist: homeD,
      rotation: identity,
      slicer: { enabled: true, axis: 2, offset: 0 },
      renderConfig: {
        lighting: { ...DEFAULT_RENDER_CONFIG.lighting },
        material: { ...DEFAULT_RENDER_CONFIG.material },
        atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere },
        flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: false },
      },
    });
    const ctx = setupNav({ fractalType: 5, view: zNormal });
    expect(ctx.hook.result.current.canOverview).toBe(false);

    // Invert Z-cut flips sign -> canOverview becomes true
    const zInv = makeView(5, {
      ...zNormal,
      renderConfig: {
        ...zNormal.renderConfig!,
        flags: { ...zNormal.renderConfig!.flags, slicerInvert: true },
      },
    });
    ctx.hook.rerender({ fractalType: 5, currentView: zInv });
    expect(ctx.hook.result.current.canOverview).toBe(true);

    // World X & Y axes looking perpendicular (dot === 0 <= 0.25) -> true
    for (const axis of [0, 1] as const) {
      const viewAx = makeView(5, {
        ...zNormal,
        slicer: { enabled: true, axis, offset: 0 },
      });
      ctx.hook.rerender({ fractalType: 5, currentView: viewAx });
      expect(ctx.hook.result.current.canOverview).toBe(true);
    }

    // View Peel (axis=3) at homeD -> false
    const viewPeel = makeView(5, {
      ...zNormal,
      rotation: lookNegZ,
      slicer: { enabled: true, axis: 3, offset: 0 },
    });
    ctx.hook.rerender({ fractalType: 5, currentView: viewPeel });
    expect(ctx.hook.result.current.canOverview).toBe(false);

    // When isUiFaded is true, retains cached canOverviewRef value even if focusDist moves
    const zoomedOut = makeView(5, { ...viewPeel, focusDist: homeD * 2 });
    ctx.hook.rerender({ fractalType: 5, currentView: zoomedOut, isUiFaded: true });
    expect(ctx.hook.result.current.canOverview).toBe(false);
    ctx.hook.rerender({ fractalType: 5, currentView: zoomedOut, isUiFaded: false });
    expect(ctx.hook.result.current.canOverview).toBe(true);
  });

  it('suppresses trailing click when stopFlyHold(false) interrupts an active in-button pointer hold', () => {
    const ctx = setupNav({ fractalType: 0 });
    const btn = document.createElement('button');
    const outside = document.createElement('div');

    // Start holding Fly forward, then interrupt via stopFlyHold(false) (e.g. F/Ctrl+Z/Shift+R)
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(1)(makePointerEvent(btn));
      flushRaf(180);
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(true);
    act(() => {
      ctx.hook.result.current.stopFlyHold(false);
      // Duplicate stopFlyHold(false) (e.g. fractal-switch effect before physical pointerup) preserves the guard
      ctx.hook.result.current.stopFlyHold(false);
    });
    expect(ctx.hook.result.current.isFlyHolding).toBe(false);

    // Physical release inside button + synthetic trailing click must NOT trigger an extra step
    const patchesBeforeRelease = ctx.patchFractalView.mock.calls.length;
    const upInside = new Event('pointerup');
    Object.defineProperty(upInside, 'target', { value: btn });
    act(() => {
      window.dispatchEvent(upInside);
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBeforeRelease);

    // Subsequent click executes normally
    act(() => {
      ctx.hook.result.current.handleFlyClick(1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBeforeRelease + 1);

    // Releasing outside after an interrupt clears dedup immediately so keyboard activation works
    act(() => {
      ctx.hook.result.current.handleFlyPointerDown(-1)(makePointerEvent(btn));
      ctx.hook.result.current.stopFlyHold(false);
    });
    const upOutside = new Event('pointerup');
    Object.defineProperty(upOutside, 'target', { value: outside });
    const patchesBeforeKeyboardClick = ctx.patchFractalView.mock.calls.length;
    act(() => {
      window.dispatchEvent(upOutside);
      ctx.hook.result.current.handleFlyClick(-1)();
    });
    expect(ctx.patchFractalView.mock.calls.length).toBe(patchesBeforeKeyboardClick + 1);
  });
});
