/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { StrictMode, createElement, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode, TouchEvent as ReactTouchEvent } from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { useFractalInteraction } from './useFractalInteraction';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import * as cpuFractalDE from '../utils/cpuFractalDE';
import {
  CameraState64,
  MIN_FOCUS_DIST,
  cameraToLegacy,
  computeStepInsideTarget,
  getCameraBasis,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  legacyToCamera,
  probeRay64,
  resolveOrbitSession,
} from '../utils/cpuFractalDE';

interface TestViewState {
  zoom: number;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
  position?: [number, number, number];
  focusDist?: number;
  parameters?: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
  };
  slicer?: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
}

function setupHook(options?: {
  fractalType?: number;
  initialZoom?: number;
  initialCamera?: CameraState64;
  viewport?: { width: number; height: number; left?: number; top?: number };
  slicerEnabled?: boolean;
  onSurfaceOneLevel?: (x: number, y: number) => void;
}) {
  const fractalType = options?.fractalType ?? 0;
  const cfg = FRACTAL_CONFIGS[fractalType.toString()];
  const initialZoom = options?.initialZoom ?? cfg.zoom;
  const initCam: CameraState64 = options?.initialCamera ?? {
    position: [0, 0, -5.0 / initialZoom],
    rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
    focusDist: 5.0 / initialZoom,
  };
  const initLegacy = cameraToLegacy(initCam);

  let isInteracting = false;
  let interactionType = 0;
  let isLocked = false;
  let views: Record<number, TestViewState> = {
    [fractalType]: {
      zoom: initLegacy.zoom,
      offset: initLegacy.offset,
      rotation: initLegacy.rotation,
      position: initCam.position,
      focusDist: initCam.focusDist,
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: {
        ...cfg.slicer,
        ...(options?.slicerEnabled !== undefined ? { enabled: options.slicerEnabled } : {}),
      },
    },
  };

  const setIsInteracting = vi.fn((val: boolean) => {
    isInteracting = val;
  });
  const setInteractionType = vi.fn((val: number) => {
    interactionType = val;
  });
  const setIsSettledQualityLocked = vi.fn((val: boolean) => {
    isLocked = val;
  });
  const setFractalViews = vi.fn((updater: any) => {
    views = typeof updater === 'function' ? updater(views) : updater;
  });
  const updateCurrentView = vi.fn();
  const settleTimeRef = { current: 1.0 };

  const containerRef = options?.viewport
    ? ({
        current: {
          getBoundingClientRect: () => ({
            left: options.viewport!.left ?? 0,
            top: options.viewport!.top ?? 0,
            width: options.viewport!.width,
            height: options.viewport!.height,
            right: (options.viewport!.left ?? 0) + options.viewport!.width,
            bottom: (options.viewport!.top ?? 0) + options.viewport!.height,
            x: options.viewport!.left ?? 0,
            y: options.viewport!.top ?? 0,
            toJSON: () => ({}),
          }),
        } as unknown as HTMLElement,
      })
    : undefined;

  const hook = renderHook(
    ({ interacting, cameraJumpId = 0 }: { interacting: boolean; cameraJumpId?: number }) =>
      useFractalInteraction({
        fractalType,
        isInteracting: interacting,
        setIsInteracting,
        setInteractionType,
        updateCurrentView,
        setFractalViews,
        settleTimeRef,
        setIsSettledQualityLocked,
        containerRef,
        adaptiveIterations: cfg.defaultInteractiveIterations,
        onSurfaceOneLevel: options?.onSurfaceOneLevel,
        cameraJumpId,
      }),
    { initialProps: { interacting: isInteracting } as { interacting: boolean; cameraJumpId?: number } }
  );

  return {
    hook,
    getState: () => ({
      views,
      view: views[fractalType],
      isInteracting,
      interactionType,
      isLocked,
      settleTime: settleTimeRef.current,
    }),
    setRotation: (q: THREE.Quaternion) => {
      const cur = views[fractalType];
      const nextCam: CameraState64 = {
        position: cur.position ?? [0, 0, -5.0 / cur.zoom],
        rotation: q.clone().normalize(),
        focusDist: cur.focusDist ?? 5.0 / cur.zoom,
      };
      const leg = cameraToLegacy(nextCam);
      views[fractalType] = {
        ...cur,
        rotation: leg.rotation,
        zoom: leg.zoom,
        offset: leg.offset,
      };
    },
    setViewState: (cam: CameraState64) => {
      const leg = cameraToLegacy(cam);
      views[fractalType] = {
        ...views[fractalType],
        position: cam.position,
        focusDist: cam.focusDist,
        rotation: leg.rotation,
        zoom: leg.zoom,
        offset: leg.offset,
      };
    },
    settleTimeRef,
    setIsInteracting,
    setInteractionType,
    setIsSettledQualityLocked,
  };
}

describe('useFractalInteraction', () => {
  let currentTime = 1000;

  beforeEach(() => {
    currentTime = 1000;
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => currentTime);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('supports unbounded Powers-of-Ten zoom past 1e6x up to 1e13x, 1.35x zoom-out, synchronized limit clamping, and 200ms debounce', () => {
    // 1. Scale-invariant Powers-of-Ten zoom across decades (past 10^6x, zero log2 slowdown)
    const ctx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });

    // Zoom repeatedly into screen center until well past 1e6x
    for (let i = 0; i < 45; i++) {
      currentTime += 25;
      act(() => {
        ctx.hook.result.current.handleWheel({
          deltaY: -400,
          clientX: 640,
          clientY: 360,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent);
      });
    }

    expect(ctx.getState().view.zoom).toBeGreaterThan(1e6);
    expect(ctx.getState().view.focusDist).toBeLessThan(5e-6);

    // Verify 1.35x zoom-out gain exceeds symmetric zoom-in gain across open tunnel/approach space
    const tunnelCtx = setupHook({
      fractalType: 1, // Menger center axis looks straight through central square opening; cross-rays hit surrounding frame
      initialCamera: {
        position: [0.05, 0.05, -2.5],
        rotation: new THREE.Quaternion(),
        focusDist: 2.5,
      },
      viewport: { width: 1280, height: 720 },
    });
    const z0 = tunnelCtx.getState().view.zoom;
    act(() => {
      tunnelCtx.hook.result.current.handleWheel({
        deltaY: -200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const inRatio = tunnelCtx.getState().view.zoom / z0;
    expect(inRatio).toBeGreaterThan(1.05);
    currentTime += 30;
    const zBeforeOut = tunnelCtx.getState().view.zoom;
    act(() => {
      tunnelCtx.hook.result.current.handleWheel({
        deltaY: 200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const outRatio = zBeforeOut / tunnelCtx.getState().view.zoom;
    expect(outRatio).toBeGreaterThan(inRatio);

    // 1b. Pure empty-void zoom-in guard stops advancing into infinite empty black void
    const emptyVoidCtx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 5, -5],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1e4,
      },
      viewport: { width: 1280, height: 720 },
    });
    const voidZoomBefore = emptyVoidCtx.getState().view.zoom;
    const voidPosBefore = [...emptyVoidCtx.getState().view.position!];
    act(() => {
      emptyVoidCtx.hook.result.current.handleWheel({
        deltaY: -350,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(emptyVoidCtx.getState().view.zoom).toBe(voidZoomBefore);
    expect(emptyVoidCtx.getState().view.position).toEqual(voidPosBefore);

    // 1c. Off-edge empty-margin cursor wheel zoom-in steers along forward toward fractal instead of missing into sky
    const marginCtx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      marginCtx.hook.result.current.handleWheel({
        deltaY: -250,
        clientX: 50,
        clientY: 50,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(marginCtx.getState().view.focusDist!).toBeLessThan(5.0 / 1.2);
    expect(Math.hypot(marginCtx.getState().view.position![0], marginCtx.getState().view.position![1])).toBeLessThan(1e-9);

    // 2. Synchronized MIN_FOCUS_DIST (1e13x) clamping on 72-bit tf Menger + soft df64 cushion on Mandelbulb
    const ceiling = setupHook({
      fractalType: 1,
      initialCamera: {
        position: [0.3, 0.3, -1.0 - 5.5e-13],
        rotation: new THREE.Quaternion(),
        focusDist: 5.5e-13,
      },
      viewport: { width: 1280, height: 720 },
    });
    for (let step = 0; step < 12; step++) {
      currentTime += 30;
      act(() => {
        ceiling.hook.result.current.handleWheel({
          deltaY: -450,
          clientX: 640,
          clientY: 360,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent);
      });
    }
    expect(ceiling.getState().view.focusDist).toBeLessThanOrEqual(MIN_FOCUS_DIST * 1.02);
    expect(ceiling.getState().view.focusDist).toBeGreaterThanOrEqual(MIN_FOCUS_DIST);

    // At the exact ceiling, further inward wheel leaves focusDist and position locked
    const exactCeiling = setupHook({
      fractalType: 1,
      initialCamera: {
        position: [0.3, 0.3, -1.0 - MIN_FOCUS_DIST],
        rotation: new THREE.Quaternion(),
        focusDist: MIN_FOCUS_DIST,
      },
      viewport: { width: 1280, height: 720 },
    });
    const posAtCeiling = [...exactCeiling.getState().view.position!];
    currentTime += 30;
    act(() => {
      exactCeiling.hook.result.current.handleWheel({
        deltaY: -450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(exactCeiling.getState().view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(exactCeiling.getState().view.position).toEqual(posAtCeiling);

    // On df64 Mandelbulb, zooming into the final 5x precision band smoothly slows and stops before breakdown,
    // while zooming OUT responds immediately at full speed.
    const mbMinD = getPrecisionMinFocusDist(0, [0, 0, -1.104089513673785]);
    const mbFar = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -1.104089513673785 - mbMinD * 20],
        rotation: new THREE.Quaternion(),
        focusDist: mbMinD * 20,
      },
      viewport: { width: 1280, height: 720 },
    });
    const mbCushion = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -1.104089513673785 - mbMinD * 1.5],
        rotation: new THREE.Quaternion(),
        focusDist: mbMinD * 1.5,
      },
      viewport: { width: 1280, height: 720 },
    });
    currentTime += 30;
    act(() => {
      mbFar.hook.result.current.handleWheel({
        deltaY: -200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
      mbCushion.hook.result.current.handleWheel({
        deltaY: -200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const farRatio = (mbMinD * 20) / mbFar.getState().view.focusDist!;
    const cushionRatio = (mbMinD * 1.5) / mbCushion.getState().view.focusDist!;
    expect(cushionRatio).toBeLessThan(farRatio);
    expect(mbCushion.getState().view.focusDist!).toBeGreaterThanOrEqual(mbMinD);

    // At the df64 precision floor, inward scroll locks cleanly while outward scroll immediately zooms out
    const mbLimit = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -1.104089513673785 - mbMinD],
        rotation: new THREE.Quaternion(),
        focusDist: mbMinD,
      },
      viewport: { width: 1280, height: 720 },
    });
    const posAtMbLimit = [...mbLimit.getState().view.position!];
    currentTime += 30;
    act(() => {
      mbLimit.hook.result.current.handleWheel({
        deltaY: -450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(mbLimit.getState().view.focusDist).toBe(mbMinD);
    expect(mbLimit.getState().view.position).toEqual(posAtMbLimit);

    currentTime += 30;
    act(() => {
      mbLimit.hook.result.current.handleWheel({
        deltaY: 450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(mbLimit.getState().view.focusDist!).toBeGreaterThan(mbMinD * 1.2);

    // 3. Synchronized per-fractal getMaxFocusDist clamping: stops cleanly without shrinking fractal into a dot
    const maxOutD = getMaxFocusDist(0);
    const floor = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -maxOutD * 0.9],
        rotation: new THREE.Quaternion(),
        focusDist: maxOutD * 0.9,
      },
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      floor.hook.result.current.handleWheel({
        deltaY: 450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(floor.getState().view.focusDist).toBeCloseTo(maxOutD, 10);

    const posAtFloor = [...floor.getState().view.position!];
    currentTime += 30;
    act(() => {
      floor.hook.result.current.handleWheel({
        deltaY: 450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(floor.getState().view.focusDist).toBeCloseTo(maxOutD, 10);
    expect(floor.getState().view.position).toEqual(posAtFloor);

    // 4. 200ms wheel debounce resets interaction cleanly
    expect(floor.getState().isInteracting).toBe(true);
    expect(floor.getState().interactionType).toBe(2);
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(floor.getState().isInteracting).toBe(false);
    expect(floor.getState().interactionType).toBe(0);
  });

  it('converges toward off-center pointer ray, supports synthetic fallback, and enforces slicer cushion', () => {
    const ctx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });

    const pointerX = 760; // +120px right of center
    const pointerY = 300; // -60px above center
    const cfg = FRACTAL_CONFIGS['0'];
    const initCam = ctx.getState().view;
    const pointerRay = ctx.hook.result.current.screenToRay(
      pointerX,
      pointerY,
      initCam.rotation
    );
    const hitBefore = probeRay64(
      0,
      initCam.position!,
      pointerRay,
      initCam.focusDist!,
      cfg.parameters,
      cfg.defaultInteractiveIterations,
      cfg.slicer
    );
    expect(hitBefore.hit).toBe(true);
    const targetWorldPt = new THREE.Vector3(
      initCam.position![0] + pointerRay.x * hitBefore.dist,
      initCam.position![1] + pointerRay.y * hitBefore.dist,
      initCam.position![2] + pointerRay.z * hitBefore.dist
    );

    // Zoom in toward off-center pointer pixel
    for (let i = 0; i < 4; i++) {
      currentTime += 25;
      act(() => {
        ctx.hook.result.current.handleWheel({
          deltaY: -250,
          clientX: pointerX,
          clientY: pointerY,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent);
      });
    }

    const after = ctx.getState().view;
    // Camera position must shift laterally toward the off-center target
    expect(after.position![0]).toBeGreaterThan(0.05);
    expect(after.position![1]).toBeGreaterThan(0.02);

    // Reproject targetWorldPt back onto the screen and confirm < 1px drift
    const rel = targetWorldPt.clone().sub(new THREE.Vector3(...after.position!));
    const local = rel.clone().applyQuaternion(after.rotation.clone().invert());
    const projU = (1.5 * local.x) / (local.z * (1280 / 720)) + 0.5;
    const projV = (1.5 * local.y) / local.z + 0.5;
    const projPxX = projU * 1280;
    const projPxY = (1.0 - projV) * 720;
    expect(Math.hypot(projPxX - pointerX, projPxY - pointerY)).toBeLessThan(1.0);

    // Synthetic (0, 0) wheel event uses lastPointerPosRef / center fallback without NaN
    const noRectCtx = setupHook({ fractalType: 0, initialZoom: 1.2 });
    const fallbackRay = noRectCtx.hook.result.current.screenToRay(
      0,
      0,
      new THREE.Quaternion(),
      true
    );
    expect(fallbackRay.distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-12);

    // Slicer cushion slows & blocks crossing into the sliced Mandelbulb solid face at (0.0, 0.0, z = 0)
    const slicedCtx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0.0, 0.0, -0.02],
        rotation: new THREE.Quaternion(),
        focusDist: 1.0,
      },
      viewport: { width: 1280, height: 720 },
      slicerEnabled: true,
    });
    for (let i = 0; i < 6; i++) {
      currentTime += 25;
      act(() => {
        slicedCtx.hook.result.current.handleWheel({
          deltaY: -400,
          clientX: 640,
          clientY: 360,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent);
      });
    }
    expect(slicedCtx.getState().view.position![2]).toBeLessThan(0.0);
  });

  it('performs depth-locked 1:1 CSS-pixel panning at 10^8x and supports Shift toggle & right-click pan', () => {
    // Test on Julia (fractal 2, which previously had panSensitivityMultiplier = 2.08 hack) at 10^8x
    const focusDist = 5e-8; // zoom = 1e8
    const Hcss = 900;
    const Wcss = 1440;
    const cfg = FRACTAL_CONFIGS['2'];
    // Offset to hit the sliced Julia solid face cleanly (z = 0 cut plane at deep LOD)
    const eyePos: [number, number, number] = [-1.0, -0.1, -focusDist];
    const deepHit = probeRay64(
      2,
      eyePos,
      [0, 0, 1],
      focusDist,
      cfg.parameters,
      cfg.defaultSettledIterations,
      cfg.slicer
    );
    expect(deepHit.hit).toBe(true);

    const ctx = setupHook({
      fractalType: 2,
      initialCamera: {
        position: eyePos,
        rotation: new THREE.Quaternion(),
        focusDist,
      },
      viewport: { width: Wcss, height: Hcss },
    });

    const startPos = [...ctx.getState().view.position!];
    const dragDx = 123;
    const dragDy = -87;

    // Right-click depth-locked pan (probe at center pixel where deepHit sits)
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 2,
        clientX: Wcss / 2,
        clientY: Hcss / 2,
      } as unknown as ReactMouseEvent);
    });
    ctx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: Wcss / 2 + dragDx,
        clientY: Hcss / 2 + dragDy,
        shiftKey: false,
        buttons: 2,
      } as unknown as ReactMouseEvent);
    });

    const afterPos = ctx.getState().view.position!;
    const hitDepth = deepHit.dist;
    const expectedStepPerPx = hitDepth / (1.5 * Hcss);
    const expectedDxWorld = -dragDx * expectedStepPerPx;
    const expectedDyWorld = dragDy * expectedStepPerPx;

    expect(Math.abs(afterPos[0] - startPos[0] - expectedDxWorld)).toBeLessThan(1e-13);
    expect(Math.abs(afterPos[1] - startPos[1] - expectedDyWorld)).toBeLessThan(1e-13);
    expect(ctx.getState().view.focusDist).toBe(focusDist);

    // Release and verify Shift+drag pan
    act(() => {
      ctx.hook.result.current.handleMouseUp();
    });
    ctx.hook.rerender({ interacting: false });

    const beforeShift = [...ctx.getState().view.position!];
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 500,
        clientY: 400,
        shiftKey: true,
      } as unknown as ReactMouseEvent);
    });
    ctx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 540,
        clientY: 440,
        shiftKey: true,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(ctx.getState().view.position![0]).not.toBe(beforeShift[0]);
  });

  it('performs surface-anchored orbiting, inverted-up yaw flip, cross-ray fallback, and middle-click guard', () => {
    const bulbCfg = FRACTAL_CONFIGS['0'];
    const baseHit = probeRay64(
      0,
      [0, 0, -5.0 / 1.2],
      [0, 0, 1],
      5.0 / 1.2,
      bulbCfg.parameters,
      bulbCfg.defaultInteractiveIterations,
      bulbCfg.slicer
    );
    expect(baseHit.hit).toBe(true);
    const focusDist = 5e-8; // 1e8x deep zoom
    let eyeZ = -5.0 / 1.2 + baseHit.dist - focusDist;
    for (let step = 0; step < 5; step++) {
      const h = probeRay64(
        0,
        [0, 0, eyeZ],
        [0, 0, 1],
        focusDist,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      if (!h.hit) break;
      eyeZ += h.dist - focusDist;
    }
    const deepAnchorHit = probeRay64(
      0,
      [0, 0, eyeZ],
      [0, 0, 1],
      focusDist,
      bulbCfg.parameters,
      bulbCfg.defaultInteractiveIterations,
      bulbCfg.slicer
    );
    expect(deepAnchorHit.hit).toBe(true);
    expect(deepAnchorHit.dist).toBeLessThan(2.0 * focusDist);
    const deepAnchorZ = eyeZ + deepAnchorHit.dist;

    const ctx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, eyeZ],
        rotation: new THREE.Quaternion(),
        focusDist,
      },
      viewport: { width: 1280, height: 720 },
    });

    // Middle click is ignored
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 1,
        clientX: 100,
        clientY: 100,
      } as unknown as ReactMouseEvent);
    });
    expect(ctx.getState().isInteracting).toBe(false);

    // Left-click surface-anchored orbit at 1e8x (scale-free angular step, anchor stays fixed)
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    ctx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 740, // +100px -> 0.3 rad yaw even at 1e8x!
        clientY: 410,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });

    const afterOrbit = ctx.getState().view;
    expect(afterOrbit.rotation.length()).toBeCloseTo(1.0, 14);
    expect(afterOrbit.rotation.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.2);

    // Anchor at (0, 0, deepAnchorZ) must remain directly along forward axis at distance deepAnchorHit.dist
    const { forward } = getCameraBasis(afterOrbit.rotation);
    const projectedAnchor = [
      afterOrbit.position![0] + forward.x * deepAnchorHit.dist,
      afterOrbit.position![1] + forward.y * deepAnchorHit.dist,
      afterOrbit.position![2] + forward.z * deepAnchorHit.dist,
    ];
    expect(Math.hypot(
      projectedAnchor[0] - 0,
      projectedAnchor[1] - 0,
      projectedAnchor[2] - deepAnchorZ
    )).toBeLessThan(1e-13);

    // Shift toggle mid-drag switches cleanly from orbit to pan and back to orbit
    currentTime += 30;
    const rotBeforeShift = afterOrbit.rotation.clone();
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 780,
        clientY: 430,
        shiftKey: true,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(ctx.getState().view.rotation.angleTo(rotBeforeShift)).toBeLessThan(1e-12);

    act(() => {
      ctx.hook.result.current.handleMouseUp();
    });
    ctx.hook.rerender({ interacting: false });

    // Inverted camera (180 deg around X -> up.y < 0) reverses horizontal yaw direction
    const upsideDown = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(1, 0, 0),
      Math.PI
    );
    ctx.setViewState({
      position: [0, 0, -5.0 / 1.2],
      rotation: upsideDown.clone(),
      focusDist: 5.0 / 1.2,
    });
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    ctx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 700, // +dx only
        clientY: 360,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    const invertedAfter = ctx.getState().view.rotation;
    // Camera rotated 180° around X faces away from [0,0,0] (wMacro = 0 => surface sensitivity) with horizontal yaw sign -1
    const surfaceSens720 = 1.45 / (1.5 * 720 * 0.48);
    const expectedDeltaY = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      60 * surfaceSens720 * -1
    );
    const expectedRot = upsideDown.clone().premultiply(expectedDeltaY).normalize();
    expect(invertedAfter.angleTo(expectedRot)).toBeLessThan(1e-12);

    // Cross-ray ±6% fallback: test at initialZoom=6.0 (scaleRatio=0.20 < 0.22 => wMacro=0) so CROSS_RAY_OFFSETS actively drives orbit
    const juliaCtx = setupHook({
      fractalType: 2,
      initialZoom: 6.0,
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      juliaCtx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    juliaCtx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      juliaCtx.hook.result.current.handleMouseMove({
        clientX: 700,
        clientY: 360,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    // Because Julia's cross-ray hit anchors ~0.833 ahead (vs sky fallback), orbit moves eye laterally on a ~0.83 radius
    const juliaView = juliaCtx.getState().view;
    expect(juliaView.rotation.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.1);
    expect(Math.abs(juliaView.position![0])).toBeGreaterThan(0.08);
  });

  it('disambiguates 2-finger pinch zoom vs. 2-finger pan and handles 2->1->0 touch transitions', () => {
    // 1. Pinch zoom (> 15px spread) at screen center
    const pinchCtx = setupHook({
      fractalType: 0,
      initialZoom: 2.0,
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      pinchCtx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 590, clientY: 360 },
          { clientX: 690, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 30;
    act(() => {
      pinchCtx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 560, clientY: 360 },
          { clientX: 720, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    // Zero deadzone lurch on threshold lock frame; subsequent pinch frame zooms smoothly
    expect(pinchCtx.getState().view.zoom).toBe(2.0);
    currentTime += 25;
    act(() => {
      pinchCtx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 520, clientY: 360 },
          { clientX: 760, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    expect(pinchCtx.getState().view.zoom).toBeGreaterThan(2.0);
    // Center pinch produces zero lateral X/Y offset drift
    expect(Math.abs(pinchCtx.getState().view.offset.x)).toBeLessThan(1e-12);
    expect(Math.abs(pinchCtx.getState().view.offset.y)).toBeLessThan(1e-12);

    // 2. Parallel 2-finger drag (> 10px pan, constant distance)
    const panCtx = setupHook({
      fractalType: 0,
      initialZoom: 2.0,
      viewport: { width: 1280, height: 720 },
    });
    const panStartPos = [...panCtx.getState().view.position!];
    act(() => {
      panCtx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 590, clientY: 360 },
          { clientX: 690, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 30;
    act(() => {
      panCtx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 630, clientY: 380 },
          { clientX: 730, clientY: 380 },
        ],
      } as unknown as ReactTouchEvent);
    });
    // Lock frame re-baselines midpoint with zero deadzone lurch
    expect(panCtx.getState().view.zoom).toBe(2.0);
    expect(panCtx.getState().view.position![0]).toBe(panStartPos[0]);

    currentTime += 30;
    act(() => {
      panCtx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 660, clientY: 395 },
          { clientX: 760, clientY: 395 },
        ],
      } as unknown as ReactTouchEvent);
    });
    expect(panCtx.getState().view.zoom).toBe(2.0);
    expect(panCtx.getState().view.position![0]).not.toBe(panStartPos[0]);

    // Transition 2 -> 1 finger switches to 1-finger orbit
    act(() => {
      panCtx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 660, clientY: 395 }],
      } as unknown as ReactTouchEvent);
    });
    expect(panCtx.getState().isInteracting).toBe(true);
    expect(panCtx.getState().interactionType).toBe(1);

    currentTime += 30;
    const rotBeforeTouchOrbit = panCtx.getState().view.rotation.clone();
    act(() => {
      panCtx.hook.result.current.handleTouchMove({
        touches: [{ clientX: 710, clientY: 425 }],
      } as unknown as ReactTouchEvent);
    });
    expect(panCtx.getState().view.rotation.equals(rotBeforeTouchOrbit)).toBe(false);

    // Lifting last finger ends interaction
    act(() => {
      panCtx.hook.result.current.handleTouchEnd({
        touches: [],
      } as unknown as ReactTouchEvent);
    });
    expect(panCtx.getState().isInteracting).toBe(false);
  });

  it('keeps active mouse drag interacting when wheel zoom timeout fires mid-drag', () => {
    const ctx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      ctx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    ctx.hook.rerender({ interacting: true });

    act(() => {
      ctx.hook.result.current.handleWheel({
        deltaY: -120,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(ctx.getState().isInteracting).toBe(true);
    expect(ctx.getState().interactionType).toBe(2);

    // 250ms elapses while mouse drag is still held down -> must remain interacting (type 1)
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(ctx.getState().isInteracting).toBe(true);
    expect(ctx.getState().interactionType).toBe(1);

    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 670,
        clientY: 375,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(ctx.getState().isInteracting).toBe(true);

    act(() => {
      ctx.hook.result.current.handleMouseUp();
    });
    expect(ctx.getState().isInteracting).toBe(false);
  });

  it('keeps focusDist monotonic (DNext <= D) on gentle zoom-in ticks over deeper surfaces', () => {
    // Camera at z = -5 looking toward Mandelbulb (~4.0 units away) with tight initial focusDist = 1.0 (zTarget / D > 2)
    const ctx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -5.0],
        rotation: new THREE.Quaternion(),
        focusDist: 1.0,
      },
      viewport: { width: 1280, height: 720 },
    });

    const dBefore = ctx.getState().view.focusDist!;
    const zBefore = ctx.getState().view.zoom;

    act(() => {
      ctx.hook.result.current.handleWheel({
        deltaY: -120,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });

    const after = ctx.getState().view;
    expect(after.focusDist).toBeLessThanOrEqual(dBefore);
    expect(after.zoom).toBeGreaterThanOrEqual(zBefore);
    expect(after.position![2]).toBeGreaterThan(-5.0);
  });

  it('supports macro [0,0,0] turntable, gimbal-free interior look-around, double-tap/dblclick dive, and gesture waypoints', () => {
    // 1. Macro turntable keeps radius around [0, 0, 0] fixed at default zoom=1.2
    const macroCtx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });
    const r0 = Math.hypot(...macroCtx.getState().view.position!);
    act(() => {
      macroCtx.hook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    macroCtx.hook.rerender({ interacting: true });
    currentTime += 30;
    act(() => {
      macroCtx.hook.result.current.handleMouseMove({
        clientX: 840,
        clientY: 420,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    const r1 = Math.hypot(...macroCtx.getState().view.position!);
    expect(Math.abs(r1 - r0)).toBeLessThan(1e-12);
    act(() => {
      macroCtx.hook.result.current.handleMouseUp();
    });

    // 2. Interior 'look' mode keeps camera position stationary and avoids gimbal lock even when rolled 90 deg
    const roll90 = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 0, 1),
      Math.PI / 2
    );
    const onInteriorLook = vi.fn();
    const onLookWaypoint = vi.fn();
    let curLookView: any;
    const lookCfg = FRACTAL_CONFIGS['0'];
    const lookHook = renderHook(
      ({ interacting, view }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (up: any) => {
            const next = typeof up === 'function' ? up({ 0: curLookView }) : up;
            curLookView = next[0];
          },
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: {
            current: {
              getBoundingClientRect: () => ({
                left: 0,
                top: 0,
                width: 1280,
                height: 720,
                right: 1280,
                bottom: 720,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              }),
            } as unknown as HTMLElement,
          },
          currentView: view,
          onInteriorChange: onInteriorLook,
          onGestureWaypoint: onLookWaypoint,
        }),
      {
        initialProps: {
          interacting: false,
          view: (curLookView = {
            ...cameraToLegacy({
              position: [0, 0, -0.5],
              rotation: roll90.clone(),
              focusDist: 1.0,
            }),
            position: [0, 0, -0.5] as [number, number, number],
            focusDist: 1.0,
            parameters: { qualityOffset: 0, ...lookCfg.parameters },
            slicer: { ...lookCfg.slicer },
          }),
        },
      }
    );

    act(() => {
      lookHook.result.current.handleMouseDown({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    lookHook.rerender({ interacting: true, view: curLookView });
    currentTime += 700; // > 600ms settled pause triggers gesture waypoint once
    act(() => {
      lookHook.result.current.handleMouseMove({
        clientX: 740, // Pure +dx mouse drag must rotate around camera-local Y (right axis shifts forward into screen-right even when rolled 90 deg!)
        clientY: 360,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(onInteriorLook).toHaveBeenCalledWith(true);
    expect(onLookWaypoint).toHaveBeenCalledTimes(1);
    const cavityMovedDist = Math.hypot(
      curLookView.position[0] - 0,
      curLookView.position[1] - 0,
      curLookView.position[2] - -0.5
    );
    expect(cavityMovedDist).toBeGreaterThan(1e-3);
    const localForwardAfterDrag = getCameraBasis(curLookView.rotation).forward;
    const baselineForward = getCameraBasis(roll90).forward;
    const rightVec = getCameraBasis(roll90).right;
    // Singularity-free yaw turns camera look direction cleanly without 90-deg roll gimbal freeze
    expect(
      Math.abs(
        localForwardAfterDrag.clone().sub(baselineForward).dot(rightVec)
      )
    ).toBeGreaterThan(0.05);
    act(() => {
      lookHook.result.current.handleMouseUp();
    });
    lookHook.rerender({ interacting: false, view: curLookView });

    // Alt+Drag at 90 deg roll inside Mandelbulb cavity performs stationary gimbal-free 'look'
    const stationaryStartPos = [...curLookView.position];
    const stationaryStartFwd = getCameraBasis(curLookView.rotation).forward;
    const stationaryRight = getCameraBasis(curLookView.rotation).right;
    act(() => {
      lookHook.result.current.handleMouseDown({
        button: 0,
        altKey: true,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    lookHook.rerender({ interacting: true, view: curLookView });
    currentTime += 30;
    act(() => {
      lookHook.result.current.handleMouseMove({
        clientX: 740,
        clientY: 360,
        altKey: true,
        shiftKey: false,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(curLookView.position).toEqual(stationaryStartPos);
    const stationaryAfterFwd = getCameraBasis(curLookView.rotation).forward;
    expect(
      Math.abs(stationaryAfterFwd.clone().sub(stationaryStartFwd).dot(stationaryRight))
    ).toBeGreaterThan(0.04);
    act(() => {
      lookHook.result.current.handleMouseUp();
    });

    // 3. Double-click dives into surface & fires transition + reticle, and touch double-tap dedups dblclick for 500ms
    const onBeforeDive = vi.fn();
    const onStartTransition = vi.fn();
    const onReticleCue = vi.fn();
    let diveView = {
      ...cameraToLegacy({
        position: [0, 0, -5.0 / 1.2],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1.2,
      }),
      position: [0, 0, -5.0 / 1.2] as [number, number, number],
      focusDist: 5.0 / 1.2,
      parameters: { qualityOffset: 0, ...lookCfg.parameters },
      slicer: { ...lookCfg.slicer },
    };
    const diveHook = renderHook(
      ({ view }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: false,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (up: any) => {
            const next = typeof up === 'function' ? up({ 0: diveView }) : up;
            diveView = next[0];
          },
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: {
            current: {
              getBoundingClientRect: () => ({
                left: 0,
                top: 0,
                width: 1280,
                height: 720,
                right: 1280,
                bottom: 720,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              }),
            } as unknown as HTMLElement,
          },
          currentView: view,
          onBeforeDive,
          onStartTransition,
          onReticleCue,
        }),
      { initialProps: { view: diveView } }
    );

    const dStart = diveView.focusDist;
    act(() => {
      diveHook.result.current.handleDoubleClick({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    expect(onBeforeDive).toHaveBeenCalledTimes(1);
    expect(onStartTransition).toHaveBeenCalledTimes(1);
    expect(onReticleCue).toHaveBeenCalledWith(640, 360, 'dive');
    expect(diveView.focusDist).toBeLessThan(dStart * 0.4);

    // Rerender with updated view and simulate touch double-tap + synthesized dblclick suppression
    diveHook.rerender({ view: diveView });
    const dBeforeTap = diveView.focusDist;
    currentTime += 600;
    act(() => {
      diveHook.result.current.handleTouchStart({
        touches: [{ clientX: 640, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 40;
    act(() => {
      diveHook.result.current.handleTouchEnd({
        touches: [],
        changedTouches: [{ clientX: 641, clientY: 361 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 120;
    act(() => {
      diveHook.result.current.handleTouchStart({
        touches: [{ clientX: 642, clientY: 359 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 40;
    act(() => {
      diveHook.result.current.handleTouchEnd({
        touches: [],
        changedTouches: [{ clientX: 642, clientY: 359 }],
      } as unknown as ReactTouchEvent);
    });
    expect(diveView.focusDist).toBeLessThan(dBeforeTap);
    expect(onBeforeDive).toHaveBeenCalledTimes(2);

    // Synthesized browser dblclick right after touch double-tap (< 500ms) must be ignored
    const dAfterTap = diveView.focusDist;
    currentTime += 50;
    act(() => {
      diveHook.result.current.handleDoubleClick({
        button: 0,
        clientX: 642,
        clientY: 359,
      } as unknown as ReactMouseEvent);
    });
    expect(diveView.focusDist).toBe(dAfterTap);
    expect(onBeforeDive).toHaveBeenCalledTimes(2);
  });

  it('zooms smoothly past 1e8x with slicer enabled and preserves waypoint capture across sub-threshold 2-finger touchmoves', () => {
    let currentTime = 50000;
    vi.spyOn(performance, 'now').mockImplementation(() => currentTime);
    const bulbCfg = FRACTAL_CONFIGS['0'];
    const bulbSlicer = { enabled: true, axis: 2, offset: 0 };
    const surfaceHit = probeRay64(
      0,
      [0, 0, -4.0],
      [0, 0, 1],
      4.0,
      bulbCfg.parameters,
      bulbCfg.defaultInteractiveIterations,
      bulbSlicer
    );
    expect(surfaceHit.hit).toBe(true);
    const startZ = -4.0 + surfaceHit.dist - 5e-8;
    let curView = {
      ...cameraToLegacy({
        position: [0, 0, startZ],
        rotation: new THREE.Quaternion(),
        focusDist: 5e-8,
      }),
      position: [0, 0, startZ] as [number, number, number],
      focusDist: 5e-8,
      parameters: { qualityOffset: 0, ...bulbCfg.parameters },
      slicer: bulbSlicer,
    };

    const onGestureWaypoint = vi.fn();
    const rectEl = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 1280,
        height: 720,
        right: 1280,
        bottom: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLElement;

    const hook = renderHook(
      ({ interacting, view }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (up: any) => {
            const next = typeof up === 'function' ? up({ 0: curView }) : up;
            curView = next[0];
          },
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: { current: rectEl },
          adaptiveIterations: 12,
          currentView: view,
          onGestureWaypoint,
        }),
      { initialProps: { interacting: false, view: curView } }
    );

    // 1. Deep-zoom (1e8x) wheel zoom with slicer enabled must keep zooming deeper
    const dBeforeWheel = curView.focusDist;
    currentTime += 50;
    act(() => {
      hook.result.current.handleWheel({
        deltaY: -300,
        clientX: 640,
        clientY: 360,
        currentTarget: rectEl,
        preventDefault: vi.fn(),
        isTrusted: true,
      } as unknown as WheelEvent);
    });
    expect(curView.focusDist).toBeLessThan(dBeforeWheel);
    expect(curView.zoom).toBeGreaterThan(1e8);
    expect(onGestureWaypoint).toHaveBeenCalledTimes(1);
    onGestureWaypoint.mockClear();
    hook.rerender({ interacting: false, view: curView });

    // 2. Sub-threshold 2-finger touchmove (<4px) must not clobber settled waypoint timer before a real pinch/pan
    currentTime += 1000;
    act(() => {
      hook.result.current.handleTouchStart({
        touches: [
          { clientX: 540, clientY: 360 },
          { clientX: 740, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    currentTime += 700;
    act(() => {
      // Micro jitter below deadzone threshold -> no mutation, no waypoint yet
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 540.5, clientY: 360.5 },
          { clientX: 740.5, clientY: 360.5 },
        ],
        currentTarget: rectEl,
      } as unknown as ReactTouchEvent);
    });
    expect(onGestureWaypoint).not.toHaveBeenCalled();

    currentTime += 20;
    act(() => {
      // Threshold lock frame re-baselines pinch distance without emitting a deadzone lurch
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 560, clientY: 380 },
          { clientX: 780, clientY: 380 },
        ],
        currentTarget: rectEl,
      } as unknown as ReactTouchEvent);
    });
    currentTime += 20;
    act(() => {
      // Meaningful post-lock pinch move triggers waypoint capture
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 540, clientY: 380 },
          { clientX: 800, clientY: 380 },
        ],
        currentTarget: rectEl,
      } as unknown as ReactTouchEvent);
    });
    expect(onGestureWaypoint).toHaveBeenCalledTimes(1);

    act(() => {
      hook.result.current.handleTouchEnd({
        touches: [],
        changedTouches: [{ clientX: 560, clientY: 380 }],
      } as unknown as ReactTouchEvent);
    });
  });

  it('guards dblclick after >= 6px drag or modifier keys, handles touchCancel, and normalizes deltaMode', () => {
    const ctx = setupHook({
      fractalType: 0,
      initialZoom: 2.0,
      viewport: { width: 1280, height: 720 },
    });
    const d0 = ctx.getState().view.focusDist!;

    // Drag >= 6px suppresses dblclick dive
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 600, clientY: 360 } as any);
      ctx.hook.result.current.handleMouseMove({ buttons: 1, clientX: 612, clientY: 360 } as any);
      ctx.hook.result.current.handleMouseUp();
      ctx.hook.result.current.handleDoubleClick({
        button: 0,
        clientX: 612,
        clientY: 360,
        shiftKey: false,
      } as any);
    });
    expect(ctx.getState().view.focusDist).toBeCloseTo(d0, 6);

    // Modifier chords block dive
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as any);
      ctx.hook.result.current.handleMouseUp();
      ctx.hook.result.current.handleDoubleClick({
        button: 0,
        clientX: 640,
        clientY: 360,
        shiftKey: true,
      } as any);
    });
    expect(ctx.getState().view.focusDist).toBeCloseTo(d0, 6);

    // handleTouchCancel clears interaction cleanly without arming double-tap dive
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [{ clientX: 640, clientY: 360 }],
      } as any);
      ctx.hook.result.current.handleTouchCancel();
    });
    expect(ctx.getState().isInteracting).toBe(false);

    // DOM_DELTA_LINE normalization scales line deltas cleanly
    currentTime += 500;
    const beforeWheel = ctx.getState().view.focusDist!;
    act(() => {
      ctx.hook.result.current.handleWheel({
        deltaY: -10,
        deltaMode: 1,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(ctx.getState().view.focusDist).toBeLessThan(beforeWheel);
  });

  it('supports Two-Finger Tap (with lift stagger), Alt+Double-Click Surface, and zoom-out recentering', () => {
    const onSurface = vi.fn();
    const ctx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [1.5, -1.0, -0.5],
        rotation: new THREE.Quaternion(),
        focusDist: 0.5,
      },
      viewport: { width: 1280, height: 720 },
      onSurfaceOneLevel: onSurface,
    });

    // 1. Two-finger tap (including realistic 2 -> 1 -> 0 staggered finger lift) invokes onSurfaceOneLevel
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [{ clientX: 600, clientY: 360 }],
      } as any);
    });
    currentTime += 15;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as any);
    });
    currentTime += 60;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 600, clientY: 360 }],
      } as any);
    });
    currentTime += 15;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [],
      } as any);
    });
    expect(onSurface).toHaveBeenCalledTimes(1);
    expect(onSurface).toHaveBeenLastCalledWith(640, 360);

    // 2. Two-finger move > 14px suppresses 2-finger tap
    onSurface.mockClear();
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as any);
    });
    currentTime += 25;
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 625, clientY: 380 },
          { clientX: 705, clientY: 380 },
        ],
        currentTarget: null,
      } as any);
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as any);
    });
    expect(onSurface).not.toHaveBeenCalled();

    // 3. Alt+Double-Click triggers onSurfaceOneLevel at pointer without firing regular dive
    currentTime += 600;
    const dBefore = ctx.getState().view.focusDist!;
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 500, clientY: 300 } as any);
      ctx.hook.result.current.handleMouseUp();
      ctx.hook.result.current.handleDoubleClick({
        button: 0,
        altKey: true,
        clientX: 500,
        clientY: 300,
      } as any);
    });
    expect(onSurface).toHaveBeenCalledWith(500, 300);
    expect(ctx.getState().view.focusDist).toBe(dBefore);

    // 4. Macro zoom-out across Mandelbulb progressively re-centers look-point toward origin
    currentTime += 500;
    const beforeLook = [
      ctx.getState().view.position![0],
      ctx.getState().view.position![1],
    ];
    for (let i = 0; i < 6; i++) {
      currentTime += 25;
      act(() => {
        ctx.hook.result.current.handleWheel({
          deltaY: 400,
          clientX: 640,
          clientY: 360,
          preventDefault: vi.fn(),
        } as unknown as WheelEvent);
      });
    }
    const afterPos = ctx.getState().view.position!;
    expect(Math.hypot(afterPos[0], afterPos[1])).toBeLessThan(
      Math.hypot(beforeLook[0], beforeLook[1])
    );
  });

  it('delivers calm 3D cavity orbit on desktop and portrait mobile, zero holonomy roll, and Alt+Drag stationary look-in-place', () => {
    const mboxCfg = FRACTAL_CONFIGS['4'];
    const macroCam = legacyToCamera({
      zoom: mboxCfg.zoom,
      offset: new THREE.Vector3(...mboxCfg.offset),
      rotation: new THREE.Quaternion().setFromEuler(mboxCfg.rotation),
    });
    const { forward } = getCameraBasis(macroCam.rotation);
    const step1 = computeStepInsideTarget(
      4,
      macroCam,
      forward,
      mboxCfg.parameters,
      mboxCfg.defaultInteractiveIterations,
      mboxCfg.slicer,
      { allowOriginFallback: true },
    )!;
    expect(step1).not.toBeNull();

    const makeInsideCtx = (width = 1280, height = 800) => {
      let curView: TestViewState = {
        ...cameraToLegacy(step1.cam),
        position: [...step1.cam.position],
        focusDist: step1.cam.focusDist,
        parameters: { qualityOffset: 0, ...mboxCfg.parameters },
        slicer: { ...mboxCfg.slicer },
      };
      const onInteriorChange = vi.fn();
      const hook = renderHook(
        ({ interacting, view }) =>
          useFractalInteraction({
            fractalType: 4,
            isInteracting: interacting,
            setIsInteracting: vi.fn(),
            setInteractionType: vi.fn(),
            updateCurrentView: vi.fn(),
            setFractalViews: (up: any) => {
              const next = typeof up === 'function' ? up({ 4: curView }) : up;
              curView = next[4];
            },
            settleTimeRef: { current: 1.0 },
            setIsSettledQualityLocked: vi.fn(),
            containerRef: {
              current: {
                getBoundingClientRect: () => ({
                  left: 0,
                  top: 0,
                  width,
                  height,
                  right: width,
                  bottom: height,
                  x: 0,
                  y: 0,
                  toJSON: () => ({}),
                }),
              } as unknown as HTMLElement,
            },
            currentView: view,
            onInteriorChange,
          }),
        { initialProps: { interacting: false, view: curView } },
      );
      return {
        hook,
        getView: () => curView,
        onInteriorChange,
      };
    };

    // 1. Desktop (1280x800) normal cavity drag orbits ~22°-38° with genuine 3D eye translation (parallax)
    const mouseCtx = makeInsideCtx(1280, 800);
    const qStartMouse = mouseCtx.getView().rotation.clone();
    const pStartMouse = [...mouseCtx.getView().position!];
    act(() => {
      mouseCtx.hook.result.current.handleMouseDown({ button: 0, clientX: 500, clientY: 400 } as unknown as ReactMouseEvent);
    });
    mouseCtx.hook.rerender({ interacting: true, view: mouseCtx.getView() });
    currentTime += 30;
    act(() => {
      mouseCtx.hook.result.current.handleMouseMove({ clientX: 700, clientY: 400, shiftKey: false, buttons: 1 } as unknown as ReactMouseEvent);
    });
    const mouseAngleDeg = (qStartMouse.angleTo(mouseCtx.getView().rotation) * 180) / Math.PI;
    const pAfterMouse = mouseCtx.getView().position!;
    const mouseMoveDist = Math.hypot(
      pAfterMouse[0] - pStartMouse[0],
      pAfterMouse[1] - pStartMouse[1],
      pAfterMouse[2] - pStartMouse[2],
    );
    expect(mouseAngleDeg).toBeGreaterThan(22);
    expect(mouseAngleDeg).toBeLessThan(38);
    expect(mouseMoveDist).toBeGreaterThan(1e-3);
    act(() => {
      mouseCtx.hook.result.current.handleMouseUp();
    });

    // 2. Samsung S24 Ultra Portrait (412x915) touch drag has matched calm angular speed (~24°-40°, NOT ~80° 2D pan)
    const touchCtx = makeInsideCtx(412, 915);
    const qStartTouch = touchCtx.getView().rotation.clone();
    const pStartTouch = [...touchCtx.getView().position!];
    act(() => {
      touchCtx.hook.result.current.handleTouchStart({ touches: [{ clientX: 100, clientY: 450 }] } as unknown as ReactTouchEvent);
    });
    touchCtx.hook.rerender({ interacting: true, view: touchCtx.getView() });
    currentTime += 30;
    act(() => {
      touchCtx.hook.result.current.handleTouchMove({ touches: [{ clientX: 300, clientY: 450 }] } as unknown as ReactTouchEvent);
    });
    const touchAngleDeg = (qStartTouch.angleTo(touchCtx.getView().rotation) * 180) / Math.PI;
    const pAfterTouch = touchCtx.getView().position!;
    const touchMoveDist = Math.hypot(
      pAfterTouch[0] - pStartTouch[0],
      pAfterTouch[1] - pStartTouch[1],
      pAfterTouch[2] - pStartTouch[2],
    );
    expect(touchAngleDeg).toBeGreaterThan(24);
    expect(touchAngleDeg).toBeLessThan(40);
    expect(touchMoveDist).toBeGreaterThan(1e-3);
    act(() => {
      touchCtx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });

    // 3. Alt+Drag inside a cavity performs calm stationary 360° look-in-place keeping position fixed and Inside=true
    const altCtx = makeInsideCtx(1280, 800);
    const qStartAlt = altCtx.getView().rotation.clone();
    const sessVerify = resolveOrbitSession(4, step1.cam, mboxCfg.parameters, mboxCfg.defaultInteractiveIterations, mboxCfg.slicer);
    expect(sessVerify.mode).toBe('cavity');
    act(() => {
      altCtx.hook.result.current.handleMouseDown({ button: 0, altKey: true, clientX: 500, clientY: 400 } as unknown as ReactMouseEvent);
    });
    altCtx.hook.rerender({ interacting: true, view: altCtx.getView() });
    currentTime += 30;
    act(() => {
      altCtx.hook.result.current.handleMouseMove({ altKey: true, shiftKey: false, clientX: 700, clientY: 400, buttons: 1 } as unknown as ReactMouseEvent);
    });
    const altAngleDeg = (qStartAlt.angleTo(altCtx.getView().rotation) * 180) / Math.PI;
    expect(altAngleDeg).toBeGreaterThan(10);
    expect(altAngleDeg).toBeLessThan(20);
    expect(altCtx.getView().position).toEqual(step1.cam.position);
    expect(altCtx.onInteriorChange).toHaveBeenLastCalledWith(true);
    act(() => {
      altCtx.hook.result.current.handleMouseUp();
    });
  });

  it('prevents false Surface triggers on staggered 2-finger pan/pinch & palm brush, suppresses tap orbit jitter, and cancels touches on blur/hidden', () => {
    const onSurface = vi.fn();
    const ctx = setupHook({
      fractalType: 0,
      initialZoom: 2.0,
      viewport: { width: 1280, height: 720 },
      onSurfaceOneLevel: onSurface,
    });

    // 1. Short 12px 2-finger pan (> PAN_THRESHOLD=10, <= 14px) with staggered 2 -> 1 -> 0 release must NOT fire onSurfaceOneLevel
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 612, clientY: 360 },
          { clientX: 692, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 20;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 612, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 15;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(onSurface).not.toHaveBeenCalled();

    // 2. Wide-grip 16px pinch (300px -> 316px, 5.33% <= 6%, d0=d1=8 <= 14) with staggered lift must NOT fire onSurfaceOneLevel
    currentTime += 50;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 490, clientY: 360 },
          { clientX: 790, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 482, clientY: 360 },
          { clientX: 798, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 20;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 798, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 15;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(onSurface).not.toHaveBeenCalled();

    // 3. 1-finger orbit drag followed by incidental 2nd touch + quick lift must NOT fire onSurfaceOneLevel
    currentTime += 50;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [{ clientX: 500, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [{ clientX: 620, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 20;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 620, clientY: 360 },
          { clientX: 700, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(onSurface).not.toHaveBeenCalled();

    // 4. Genuine staggered 2-finger tap with 4px micro-wiggle during 1-finger stagger must NOT leak orbit rotation
    currentTime += 50;
    const rotBeforeTwoTap = ctx.getState().view.rotation.clone();
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 40;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 600, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 20;
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [{ clientX: 604, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 15;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(onSurface).toHaveBeenCalledTimes(1);
    expect(ctx.getState().view.rotation.equals(rotBeforeTwoTap)).toBe(true);

    // 4b. Pre-16ms-throttle 2-finger motion (> 14px) followed by 2 -> 1 -> 2 -> 0 must NOT re-arm twoFingerTapRef
    currentTime += 50;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 5; // inside 16ms throttle window
    act(() => {
      ctx.hook.result.current.handleTouchMove({
        touches: [
          { clientX: 625, clientY: 360 },
          { clientX: 705, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 5;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 625, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 5;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [
          { clientX: 625, clientY: 360 },
          { clientX: 705, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 10;
    act(() => {
      ctx.hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(onSurface).toHaveBeenCalledTimes(1);

    // 5. window.blur and hidden visibilitychange cancel active touch sessions cleanly
    currentTime += 50;
    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [{ clientX: 600, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    expect(ctx.getState().isInteracting).toBe(true);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(ctx.getState().isInteracting).toBe(false);

    act(() => {
      ctx.hook.result.current.handleTouchStart({
        touches: [{ clientX: 600, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    expect(ctx.getState().isInteracting).toBe(true);
    const prevHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    if (prevHidden) {
      Object.defineProperty(document, 'hidden', prevHidden);
    } else {
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
    expect(ctx.getState().isInteracting).toBe(false);
  });

  it('ignores pure horizontal wheel events, flushes pending wheel timers on jump/mouseup, and re-anchors surface wall-slides', () => {
    // 1. Pure horizontal trackpad scroll (deltaY = 0, deltaX = 40) does not start interaction or move camera
    const wheelCtx = setupHook({
      fractalType: 0,
      initialZoom: 1.2,
      viewport: { width: 1280, height: 720 },
    });
    const dBefore = wheelCtx.getState().view.focusDist!;
    const preventDefault = vi.fn();
    act(() => {
      wheelCtx.hook.result.current.handleWheel({
        deltaX: 40,
        deltaY: 0,
        clientX: 640,
        clientY: 360,
        preventDefault,
      } as unknown as WheelEvent);
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(wheelCtx.getState().isInteracting).toBe(false);
    expect(wheelCtx.getState().view.focusDist).toBe(dBefore);

    // 2. Throttled pending wheel delta is cancelled cleanly on handleMouseUp (never fires post-endInteraction)
    currentTime += 50;
    act(() => {
      wheelCtx.hook.result.current.handleWheel({
        deltaY: -120,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const dAfterFirstWheel = wheelCtx.getState().view.focusDist!;
    currentTime += 5; // inside 16ms throttle -> queued into wheelFlushTimerRef
    act(() => {
      wheelCtx.hook.result.current.handleWheel({
        deltaY: -240,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    act(() => {
      wheelCtx.hook.result.current.handleMouseUp();
    });
    expect(wheelCtx.getState().isInteracting).toBe(false);
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(wheelCtx.getState().view.focusDist).toBe(dAfterFirstWheel);

    // 2b. Programmatic cameraJumpId increment also cancels any queued throttled wheel delta
    currentTime += 50;
    act(() => {
      wheelCtx.hook.result.current.handleWheel({
        deltaY: -120,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const dBeforeJump = wheelCtx.getState().view.focusDist!;
    currentTime += 5; // inside 16ms throttle window -> queued into wheelFlushTimerRef
    act(() => {
      wheelCtx.hook.result.current.handleWheel({
        deltaY: -240,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    wheelCtx.hook.rerender({ interacting: wheelCtx.getState().isInteracting, cameraJumpId: 1 });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(wheelCtx.getState().view.focusDist).toBe(dBeforeJump);

    // 3. Surface-mode wall-sliding re-anchors orbit pivot and sets orbitWallSlideId without stale-anchor drift
    const mboxCfg = FRACTAL_CONFIGS['4'];
    let curMboxView: any = {
      ...cameraToLegacy({
        position: [0.4, 0.4, -7.2],
        rotation: new THREE.Quaternion(),
        focusDist: 1.0,
      }),
      position: [0.4, 0.4, -7.2] as [number, number, number],
      focusDist: 1.0,
      parameters: { qualityOffset: 0, ...mboxCfg.parameters },
      slicer: { ...mboxCfg.slicer },
    };
    const surfHook = renderHook(
      ({ interacting, view }) =>
        useFractalInteraction({
          fractalType: 4,
          isInteracting: interacting,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (up: any) => {
            const next = typeof up === 'function' ? up({ 4: curMboxView }) : up;
            curMboxView = next[4];
          },
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: {
            current: {
              getBoundingClientRect: () => ({
                left: 0,
                top: 0,
                width: 1280,
                height: 720,
                right: 1280,
                bottom: 720,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              }),
            } as unknown as HTMLElement,
          },
          currentView: view,
        }),
      { initialProps: { interacting: false, view: curMboxView } }
    );

    act(() => {
      surfHook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    surfHook.rerender({ interacting: true, view: curMboxView });
    let x = 640;
    for (let i = 0; i < 30; i++) {
      currentTime += 25;
      x += 35;
      act(() => {
        surfHook.result.current.handleMouseMove({ clientX: x, clientY: 360, buttons: 1 } as unknown as ReactMouseEvent);
      });
      surfHook.rerender({ interacting: true, view: curMboxView });
    }
    expect(curMboxView.orbitWallSlideId).toBeGreaterThan(0);
    expect(curMboxView.position.every(Number.isFinite)).toBe(true);
    act(() => {
      surfHook.result.current.handleMouseUp();
    });
  });

  it('preserves orbitSessionRef and panDepthRef across React 19 StrictMode double-invoked updaters and batched renders', () => {
    const bulbCfg = FRACTAL_CONFIGS['0'];
    const makeInitView = (pos: [number, number, number], focusDist: number) => ({
      ...cameraToLegacy({
        position: pos,
        rotation: new THREE.Quaternion(),
        focusDist,
      }),
      position: pos,
      focusDist,
      parameters: { qualityOffset: 0, ...bulbCfg.parameters },
      slicer: { ...bulbCfg.slicer },
    });
    const rectContainer = {
      current: {
        getBoundingClientRect: () => ({
          left: 0,
          top: 0,
          width: 1280,
          height: 720,
          right: 1280,
          bottom: 720,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }),
      } as unknown as HTMLElement,
    };

    // 1. Real React <StrictMode> stateful harness: orbit drag on surface view & Shift+pan across silhouette
    // Must match single-invocation control bit-for-bit (proving orbitSessionRef & panDepthRef are NOT wiped per frame)
    const runStatefulDrag = (useStrict: boolean, mode: 'orbit' | 'pan') => {
      const startPos: [number, number, number] = mode === 'orbit' ? [0.15, 0.05, -2.2] : [0, 0, -2.5];
      const startD = mode === 'orbit' ? 1.0 : 1.5;
      const wrapper = useStrict
        ? ({ children }: { children: ReactNode }) => createElement(StrictMode, null, children)
        : undefined;

      const { result } = renderHook(
        () => {
          const [views, setViews] = useState<Record<number, any>>(() => ({
            0: makeInitView(startPos, startD),
          }));
          const [interacting, setInteracting] = useState(false);
          const settleTimeRef = { current: 1.0 };
          const interaction = useFractalInteraction({
            fractalType: 0,
            isInteracting: interacting,
            setIsInteracting: setInteracting,
            setInteractionType: () => {},
            updateCurrentView: () => {},
            setFractalViews: setViews,
            settleTimeRef,
            setIsSettledQualityLocked: () => {},
            containerRef: rectContainer,
            currentView: views[0],
          });
          return { interaction, view: views[0], setViews };
        },
        { wrapper }
      );

      let t = 5000;
      currentTime = t;
      act(() => {
        result.current.interaction.handleMouseDown({
          button: 0,
          shiftKey: mode === 'pan',
          clientX: 640,
          clientY: 360,
        } as unknown as ReactMouseEvent);
      });

      const stepDeltas: number[] = [];
      let cx = 640;
      for (let i = 0; i < 6; i++) {
        const prevX = result.current.view.position[0];
        t += 25;
        currentTime = t;
        cx += mode === 'pan' ? 95 : 40;
        act(() => {
          result.current.interaction.handleMouseMove({
            shiftKey: mode === 'pan',
            buttons: 1,
            clientX: cx,
            clientY: 360 + (mode === 'orbit' ? i * 12 : 0),
          } as unknown as ReactMouseEvent);
        });
        stepDeltas.push(Math.abs(result.current.view.position[0] - prevX));
      }

      act(() => {
        result.current.interaction.handleMouseUp();
      });
      return { view: result.current.view, stepDeltas, result };
    };

    const orbitNormal = runStatefulDrag(false, 'orbit');
    const orbitStrict = runStatefulDrag(true, 'orbit');
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(orbitStrict.view.position[k] - orbitNormal.view.position[k])).toBeLessThan(1e-12);
    }
    expect(orbitStrict.view.rotation.equals(orbitNormal.view.rotation)).toBe(true);

    const panNormal = runStatefulDrag(false, 'pan');
    const panStrict = runStatefulDrag(true, 'pan');
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(panStrict.view.position[k] - panNormal.view.position[k])).toBeLessThan(1e-12);
    }
    // Every Shift+pan step stays locked to the initial surface panDepth even after panning past the silhouette
    for (let i = 1; i < panStrict.stepDeltas.length; i++) {
      expect(panStrict.stepDeltas[i]).toBeCloseTo(panStrict.stepDeltas[0], 6);
    }

    // 2. Explicit double-invoked updater (commits eager first result, discards second) + batched lag render
    // Also verify a genuinely external view update DOES clear cached orbit/pan state.
    let committedView: any = makeInitView([0, 0, -2.0], 2.0);
    let queuedViews: any[] = [];
    const doubleInvokeSetViews = (updater: any) => {
      const prevMap = { 0: committedView };
      const eager = typeof updater === 'function' ? updater(prevMap) : updater;
      if (typeof updater === 'function') {
        // Mimic React 19 StrictMode updateReducerImpl discarding a second invocation
        updater(prevMap);
      }
      committedView = eager[0];
      queuedViews.push(committedView);
    };
    const batchHook = renderHook(
      ({ interacting, view }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: doubleInvokeSetViews,
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: rectContainer,
          currentView: view,
        }),
      { initialProps: { interacting: false, view: committedView } }
    );

    currentTime = 9000;
    act(() => {
      batchHook.result.current.handleMouseDown({
        button: 0,
        shiftKey: true,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    batchHook.rerender({ interacting: true, view: committedView });

    // Queue two pan frames before rendering the first (batched render lag)
    currentTime += 25;
    act(() => {
      batchHook.result.current.handleMouseMove({ shiftKey: true, buttons: 1, clientX: 735, clientY: 360 } as unknown as ReactMouseEvent);
    });
    const dx1 = Math.abs(committedView.position[0]);
    currentTime += 25;
    act(() => {
      batchHook.result.current.handleMouseMove({ shiftKey: true, buttons: 1, clientX: 830, clientY: 360 } as unknown as ReactMouseEvent);
    });
    const dx2 = Math.abs(committedView.position[0]) - dx1;
    // Render with the earlier queued view (v1 while v2 is already committed) -> must NOT wipe panDepthRef
    batchHook.rerender({ interacting: true, view: queuedViews[0] });
    batchHook.rerender({ interacting: true, view: queuedViews[1] });
    currentTime += 25;
    act(() => {
      batchHook.result.current.handleMouseMove({ shiftKey: true, buttons: 1, clientX: 925, clientY: 360 } as unknown as ReactMouseEvent);
    });
    const dx3 = Math.abs(committedView.position[0]) - dx1 - dx2;
    expect(dx2).toBeCloseTo(dx1, 6);
    expect(dx3).toBeCloseTo(dx1, 6);

    // Genuine external view replacement (off-fractal open sky position) MUST clear cached panDepthRef
    const externalSkyView = makeInitView([4.0, 0, -2.0], 2.0);
    committedView = externalSkyView;
    batchHook.rerender({ interacting: true, view: externalSkyView });
    currentTime += 25;
    act(() => {
      batchHook.result.current.handleMouseMove({ shiftKey: true, buttons: 1, clientX: 1020, clientY: 360 } as unknown as ReactMouseEvent);
    });
    const dxAfterExternal = Math.abs(committedView.position[0] - 4.0);
    // In open sky panDepth falls back to focusDist (2.0), strictly larger than the earlier surface depth (~0.9)
    expect(dxAfterExternal).toBeGreaterThan(dx1 * 1.5);

    act(() => {
      batchHook.result.current.handleMouseUp();
    });
  });

  it('uses zero CPU raycasts on Fly-mode & Alt+Drag stationary look, caches ViewportBounds per gesture, and stabilizes handleMouseMove', () => {
    const bulbCfg = FRACTAL_CONFIGS['0'];
    const orbitSpy = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    const getRectSpy = vi.fn(() => ({
      left: 0,
      top: 0,
      width: 1280,
      height: 720,
      right: 1280,
      bottom: 720,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));

    let curView: any = {
      ...cameraToLegacy({
        position: [0, 0, -5.0 / 1.2],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1.2,
      }),
      position: [0, 0, -5.0 / 1.2] as [number, number, number],
      focusDist: 5.0 / 1.2,
      parameters: { qualityOffset: 0, ...bulbCfg.parameters },
      slicer: { ...bulbCfg.slicer },
    };

    const setIsInteracting = vi.fn();
    const setInteractionType = vi.fn();
    const updateCurrentView = vi.fn();
    const setIsSettledQualityLocked = vi.fn();
    const settleTimeRef = { current: 1.0 };
    const containerRef = {
      current: { getBoundingClientRect: getRectSpy } as unknown as HTMLElement,
    };
    const setFractalViews = (up: any) => {
      const next = typeof up === 'function' ? up({ 0: curView }) : up;
      curView = next[0];
    };

    const hook = renderHook(
      ({
        interacting,
        navMode,
        isInside,
        view,
      }: {
        interacting: boolean;
        navMode: 'inspect' | 'fly';
        isInside?: boolean;
        view: any;
      }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          isInside,
          navMode,
          setIsInteracting,
          setInteractionType,
          updateCurrentView,
          setFractalViews,
          settleTimeRef,
          setIsSettledQualityLocked,
          containerRef,
          currentView: view,
        }),
      {
        initialProps: {
          interacting: false,
          navMode: 'fly' as 'inspect' | 'fly',
          isInside: false,
          view: curView,
        },
      },
    );

    // 1. handleMouseMove stays referentially stable when isInteracting toggles
    const moveRefIdle = hook.result.current.handleMouseMove;
    hook.rerender({ interacting: true, navMode: 'fly', isInside: false, view: curView });
    expect(hook.result.current.handleMouseMove).toBe(moveRefIdle);
    hook.rerender({ interacting: false, navMode: 'fly', isInside: false, view: curView });
    expect(hook.result.current.handleMouseMove).toBe(moveRefIdle);

    // 2. Fly-mode mouse look: 0 resolveOrbitSession calls on drag start & drag end, and 1 cached getBoundingClientRect across 6 moves
    const startPos = [...curView.position];
    const startRot = curView.rotation.clone();
    orbitSpy.mockClear();
    getRectSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    for (let i = 1; i <= 6; i++) {
      currentTime += 25;
      act(() => {
        hook.result.current.handleMouseMove({
          buttons: 1,
          clientX: 640 + i * 20,
          clientY: 360 + i * 5,
        } as unknown as ReactMouseEvent);
      });
    }
    act(() => {
      hook.result.current.handleMouseUp();
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(getRectSpy).toHaveBeenCalledTimes(1);
    expect(curView.position).toEqual(startPos);
    expect(curView.rotation.angleTo(startRot)).toBeGreaterThan(0.05);

    // 3. Fly-mode touch look: 0 resolveOrbitSession calls on touch start/move/end and 1 cached rect read
    orbitSpy.mockClear();
    getRectSpy.mockClear();
    act(() => {
      hook.result.current.handleTouchStart({
        touches: [{ clientX: 640, clientY: 360 }],
      } as unknown as ReactTouchEvent);
    });
    for (let i = 1; i <= 4; i++) {
      currentTime += 25;
      act(() => {
        hook.result.current.handleTouchMove({
          touches: [{ clientX: 640 - i * 18, clientY: 360 }],
        } as unknown as ReactTouchEvent);
      });
    }
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(getRectSpy).toHaveBeenCalledTimes(1);
    expect(curView.position).toEqual(startPos);

    // 4. Inspect-mode Alt+Drag when isInside=true: 0 resolveOrbitSession calls on drag start & drag end
    hook.rerender({ interacting: false, navMode: 'inspect', isInside: true, view: curView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({
        button: 0,
        altKey: true,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({
        buttons: 1,
        altKey: true,
        clientX: 720,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    act(() => {
      hook.result.current.handleMouseUp();
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(curView.position).toEqual(startPos);

    // 5. Window resize invalidates cached ViewportBounds mid-gesture
    getRectSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(getRectSpy).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 680, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(getRectSpy).toHaveBeenCalledTimes(2);
    act(() => {
      hook.result.current.handleMouseUp();
    });

    // 6. Wheel start (deltaMode: 0) reads getBoundingClientRect() only once and caches across burst
    getRectSpy.mockClear();
    currentTime += 50;
    act(() => {
      hook.result.current.handleWheel({
        deltaY: -120,
        deltaMode: 0,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    currentTime += 5;
    act(() => {
      hook.result.current.handleWheel({
        deltaY: -120,
        deltaMode: 0,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(getRectSpy).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(250);
    });
  });

  it('keeps surface orbit anchor sticky across consecutive drags and clears on pan, wheel, dive, or external changes', () => {
    const orbitSpy = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    const apolCfg = FRACTAL_CONFIGS['5'];
    let curView: any = {
      ...cameraToLegacy({
        position: [0.2, 0.2, -3.5],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1.5,
      }),
      position: [0.2, 0.2, -3.5] as [number, number, number],
      focusDist: 5.0 / 1.5,
      parameters: { qualityOffset: 0, ...apolCfg.parameters },
      slicer: { ...apolCfg.slicer },
    };
    const rectEl = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 1280,
        height: 720,
        right: 1280,
        bottom: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLElement;

    const hook = renderHook(
      ({ interacting, view }) =>
        useFractalInteraction({
          fractalType: 5,
          isInteracting: interacting,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (up: any) => {
            const next = typeof up === 'function' ? up({ 5: curView }) : up;
            curView = next[5];
          },
          settleTimeRef: { current: 1.0 },
          setIsSettledQualityLocked: vi.fn(),
          containerRef: { current: rectEl },
          currentView: view,
        }),
      { initialProps: { interacting: false, view: curView } },
    );

    const startPos = [...curView.position];
    const startRot = curView.rotation.clone();

    // Drag 1: horizontal orbit right (+90px) -> lifts mouse -> resolves surface session once on start
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 730, clientY: 360 } as unknown as ReactMouseEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Drag 2: reverse orbit left (-90px) from the new view must reuse sticky anchor (0 resolveOrbitSession calls before mouseUp)
    // and return cleanly to the initial camera pose!
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 730, clientY: 360 } as unknown as ReactMouseEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    hook.rerender({ interacting: true, view: curView });
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(curView.position[k] - startPos[k])).toBeLessThan(1e-10);
    }
    expect(curView.rotation.angleTo(startRot)).toBeLessThan(1e-10);
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Pan clears sticky anchor -> next orbit re-probes
    act(() => {
      hook.result.current.handleMouseDown({ button: 2, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 2, clientX: 680, clientY: 360 } as unknown as ReactMouseEvent);
    });
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Wheel zoom clears sticky anchor -> next orbit re-probes
    currentTime += 50;
    act(() => {
      hook.result.current.handleWheel({
        deltaY: -120,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    hook.rerender({ interacting: false, view: curView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Dive clears sticky anchor -> next orbit re-probes (browser fires mousedown/mouseup before dblclick)
    currentTime += 50;
    const dBeforeDive = curView.focusDist;
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
      hook.result.current.handleMouseUp();
      hook.result.current.handleDoubleClick({
        button: 0,
        clientX: 640,
        clientY: 360,
      } as unknown as ReactMouseEvent);
    });
    expect(curView.focusDist).toBeLessThan(dBeforeDive);
    hook.rerender({ interacting: false, view: curView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleMouseUp();
    });

    // External view update clears sticky anchor -> next orbit re-probes
    const extView = {
      ...curView,
      position: [0.35, 0.25, -3.5] as [number, number, number],
    };
    curView = extView;
    hook.rerender({ interacting: false, view: extView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleMouseUp();
    });

    // Combined Option 1 + 3: grazing a wall mid-drag (Apollonian slice plane), releasing, and reversing
    // preserves the sticky anchor across lift and recovers cleanly back to the start position
    const sliceStartPos: [number, number, number] = [0.2, 0.2, -0.055];
    const sliceView = {
      ...cameraToLegacy({
        position: sliceStartPos,
        rotation: new THREE.Quaternion(),
        focusDist: 1.0,
      }),
      position: sliceStartPos,
      focusDist: 1.0,
      parameters: { qualityOffset: 0, ...apolCfg.parameters },
      slicer: { ...apolCfg.slicer },
    };
    curView = sliceView;
    hook.rerender({ interacting: false, view: curView });

    // Drag 1: push pitch down (+dy) so the eye grazes the Z=0 slice cushion -> release
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 200 } as unknown as ReactMouseEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    for (let i = 1; i <= 8; i++) {
      currentTime += 25;
      act(() => {
        hook.result.current.handleMouseMove({ buttons: 1, clientX: 640, clientY: 200 + i * 55 } as unknown as ReactMouseEvent);
      });
      hook.rerender({ interacting: true, view: curView });
    }
    expect(curView.orbitWallSlideId).toBeGreaterThan(0);
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Drag 2 (reverse -440px): reuses sticky anchor + idealPosition (0 resolveOrbitSession calls) & recovers back near sliceStartPos
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 640 } as unknown as ReactMouseEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    for (let i = 1; i <= 8; i++) {
      currentTime += 25;
      act(() => {
        hook.result.current.handleMouseMove({ buttons: 1, clientX: 640, clientY: 640 - i * 55 } as unknown as ReactMouseEvent);
      });
      hook.rerender({ interacting: true, view: curView });
    }
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(
      Math.hypot(
        curView.position[0] - sliceStartPos[0],
        curView.position[1] - sliceStartPos[1],
        curView.position[2] - sliceStartPos[2],
      ),
    ).toBeLessThan(0.01);
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });

    // Multi-swipe 1-finger touch orbits reuse sticky anchor across touch lifts & return cleanly
    curView = {
      ...cameraToLegacy({
        position: [0.2, 0.2, -3.5],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1.5,
      }),
      position: [0.2, 0.2, -3.5] as [number, number, number],
      focusDist: 5.0 / 1.5,
      parameters: { qualityOffset: 0, ...apolCfg.parameters },
      slicer: { ...apolCfg.slicer },
    };
    hook.rerender({ interacting: false, view: curView });
    const touchStartPos = [...curView.position];
    const touchStartRot = curView.rotation.clone();

    currentTime += 600;
    act(() => {
      hook.result.current.handleTouchStart({ touches: [{ clientX: 640, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({ touches: [{ clientX: 720, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: true, view: curView });
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: false, view: curView });

    orbitSpy.mockClear();
    currentTime += 600;
    act(() => {
      hook.result.current.handleTouchStart({ touches: [{ clientX: 720, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({ touches: [{ clientX: 640, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    hook.rerender({ interacting: true, view: curView });
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(curView.position[k] - touchStartPos[k])).toBeLessThan(1e-10);
    }
    expect(curView.rotation.angleTo(touchStartRot)).toBeLessThan(1e-10);
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: false, view: curView });

    // 2-finger pinch zoom clears sticky anchor -> next touch orbit re-probes
    currentTime += 50;
    act(() => {
      hook.result.current.handleTouchStart({
        touches: [
          { clientX: 590, clientY: 360 },
          { clientX: 690, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 550, clientY: 360 },
          { clientX: 730, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 510, clientY: 360 },
          { clientX: 770, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: false, view: curView });
    orbitSpy.mockClear();
    currentTime += 600;
    act(() => {
      hook.result.current.handleTouchStart({ touches: [{ clientX: 640, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({ touches: [{ clientX: 670, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: false, view: curView });

    // 2-finger tap surfaceOneLevel clears sticky anchor -> next orbit re-probes
    currentTime += 50;
    act(() => {
      hook.result.current.handleTouchStart({
        touches: [
          { clientX: 600, clientY: 360 },
          { clientX: 680, clientY: 360 },
        ],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 40;
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    orbitSpy.mockClear();
    currentTime += 600;
    act(() => {
      hook.result.current.handleTouchStart({ touches: [{ clientX: 640, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleTouchMove({ touches: [{ clientX: 670, clientY: 360 }] } as unknown as ReactTouchEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleTouchEnd({ touches: [] } as unknown as ReactTouchEvent);
    });
    hook.rerender({ interacting: false, view: curView });

    // Cavity entry on release (refreshInterior -> isInside: true) clears sticky anchor -> next orbit re-probes
    orbitSpy.mockImplementationOnce(() => ({
      mode: 'cavity',
      anchor: [0.2, 0.2, 0],
      isInside: true,
      pivotDist: 0.4,
      refDepth: 0.4,
      nearDepth: 0.4,
      eyeClearance: 0.2,
      macroWeight: 0,
    }));
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    // Set up refreshInterior mock right before handleMouseUp (note move re-probed once just above)
    orbitSpy.mockImplementationOnce(() => ({
      mode: 'cavity',
      anchor: [0.2, 0.2, 0],
      isInside: true,
      pivotDist: 0.4,
      refDepth: 0.4,
      nearDepth: 0.4,
      eyeClearance: 0.2,
      macroWeight: 0,
    }));
    act(() => {
      hook.result.current.handleMouseUp();
    });
    hook.rerender({ interacting: false, view: curView });
    orbitSpy.mockClear();
    act(() => {
      hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    currentTime += 25;
    act(() => {
      hook.result.current.handleMouseMove({ buttons: 1, clientX: 670, clientY: 360 } as unknown as ReactMouseEvent);
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    act(() => {
      hook.result.current.handleMouseUp();
    });
  });

  it('keeps setFractalViews updaters strictly pure (zero raymarches on StrictMode double-invoke) when currentView is provided', () => {
    const bulbCfg = FRACTAL_CONFIGS['0'];
    const baseCam = legacyToCamera({
      zoom: 1.2,
      offset: new THREE.Vector3(0, 0, 0),
      rotation: new THREE.Quaternion(),
    });
    let views: Record<number, any> = {
      0: {
        ...baseCam,
        zoom: 1.2,
        offset: new THREE.Vector3(0, 0, 0),
        parameters: { qualityOffset: 0, ...bulbCfg.parameters },
        slicer: { ...bulbCfg.slicer },
        renderConfig: { flags: { aoEnabled: true, fogEnabled: true, slicerInvert: false } },
      },
    };
    const orbitSpy = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    const raySpy = vi.spyOn(cpuFractalDE, 'probeRay64');
    const setFractalViews = vi.fn((updater: any) => {
      if (typeof updater === 'function') {
        // Simulate React 19 StrictMode invoking the state updater twice
        updater(views);
        views = updater(views);
      } else {
        views = updater;
      }
    });
    const setIsInteracting = vi.fn();
    const setInteractionType = vi.fn();
    const setIsSettledQualityLocked = vi.fn();
    const updateCurrentView = vi.fn();
    const settleTimeRef = { current: 1.0 };

    const { result, rerender } = renderHook(
      ({ interacting, view }: { interacting: boolean; view: any }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          setIsInteracting,
          setInteractionType,
          updateCurrentView,
          setFractalViews,
          settleTimeRef,
          setIsSettledQualityLocked,
          currentView: view,
          adaptiveIterations: bulbCfg.defaultInteractiveIterations,
        }),
      { initialProps: { interacting: false, view: views[0] } },
    );

    orbitSpy.mockClear();
    raySpy.mockClear();
    act(() => {
      result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    rerender({ interacting: true, view: views[0] });
    currentTime += 30;
    act(() => {
      result.current.handleMouseMove({ buttons: 1, clientX: 680, clientY: 360 } as unknown as ReactMouseEvent);
    });
    // Despite StrictMode invoking the updater twice, orbit resolves only once outside the updater
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    expect(setFractalViews).toHaveBeenCalledTimes(1);
    // Pan/zoom raymarches stay strictly single-evaluated too
    raySpy.mockClear();
    currentTime += 30;
    act(() => {
      result.current.handleMouseMove({ buttons: 2, shiftKey: true, clientX: 700, clientY: 380 } as unknown as ReactMouseEvent);
    });
    expect(raySpy.mock.calls.length).toBeLessThanOrEqual(2);
    act(() => {
      result.current.handleMouseUp();
    });
  });

  it('merges concurrent slicer/param updates in commitComputedView, recovers on window pointercancel/contextmenu, and preserves drag across secondary mouseup', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    let views: Record<number, TestViewState> = {
      0: {
        ...cameraToLegacy({
          position: [0, 0, -5.0 / cfg.zoom],
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
          focusDist: 5.0 / cfg.zoom,
        }),
        position: [0, 0, -5.0 / cfg.zoom],
        focusDist: 5.0 / cfg.zoom,
        parameters: { qualityOffset: 0, ...cfg.parameters },
        slicer: { ...cfg.slicer },
      },
    };
    const setIsInteracting = vi.fn();
    const setInteractionType = vi.fn();
    const setIsSettledQualityLocked = vi.fn();
    const setFractalViews = vi.fn((updater: any) => {
      if (typeof updater === 'function') {
        const concurrent = {
          ...views,
          0: { ...views[0], slicer: { ...views[0].slicer!, enabled: true, offset: 0.42 } },
        };
        views = updater(concurrent);
      } else {
        views = updater;
      }
    });
    const settleTimeRef = { current: 1.0 };

    const { result, rerender } = renderHook(
      ({ interacting, view, kbNonce }: { interacting: boolean; view: TestViewState; kbNonce: number }) =>
        useFractalInteraction({
          fractalType: 0,
          isInteracting: interacting,
          setIsInteracting,
          setInteractionType,
          updateCurrentView: vi.fn(),
          setFractalViews,
          settleTimeRef,
          setIsSettledQualityLocked,
          adaptiveIterations: cfg.defaultInteractiveIterations,
          currentView: view,
          keyboardDragResetNonce: kbNonce,
        }),
      { initialProps: { interacting: false, view: views[0], kbNonce: 0 } },
    );

    act(() => {
      result.current.handleWheel({
        deltaY: -120,
        deltaMode: 0,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(views[0].slicer?.enabled).toBe(true);
    expect(views[0].slicer?.offset).toBe(0.42);
    expect(views[0].focusDist!).toBeLessThan(5.0 / cfg.zoom);

    rerender({ interacting: false, view: views[0], kbNonce: 0 });
    act(() => {
      result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    rerender({ interacting: true, view: views[0], kbNonce: 0 });
    setIsInteracting.mockClear();
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    });
    expect(setIsInteracting).not.toHaveBeenCalledWith(false);

    const preventedCtx = new Event('contextmenu', { cancelable: true });
    preventedCtx.preventDefault();
    act(() => {
      window.dispatchEvent(preventedCtx);
    });
    expect(setIsInteracting).not.toHaveBeenCalledWith(false);

    act(() => {
      window.dispatchEvent(new Event('contextmenu', { cancelable: true }));
    });
    expect(setIsInteracting).toHaveBeenCalledWith(false);

    act(() => {
      result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    setIsInteracting.mockClear();
    act(() => {
      window.dispatchEvent(new Event('pointercancel'));
    });
    expect(setIsInteracting).toHaveBeenCalledWith(false);

    result.current.lastActualMoveTimeRef.current = 99999;
    rerender({ interacting: true, view: views[0], kbNonce: 1 });
    expect(result.current.lastActualMoveTimeRef.current).toBe(99999);
  });

  it('recovers active mouse drags on blur/visibilitychange/mouseup and exercises currentView-less dive, 3+ touch, navMode flip, and Alt toggle', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    const ctx = setupHook({ fractalType: 0, viewport: { width: 1280, height: 720 } });

    // 1. Active mouse drag recovery via window.blur, visibilitychange, and primary window.mouseup
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    ctx.setIsInteracting.mockClear();
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(ctx.setIsInteracting).toHaveBeenCalledWith(false);

    // visibilitychange hidden=false keeps drag active; hidden=true cancels it
    const origHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    let hiddenVal = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenVal });
    try {
      act(() => {
        ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
      });
      ctx.setIsInteracting.mockClear();
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(ctx.setIsInteracting).not.toHaveBeenCalledWith(false);

      hiddenVal = true;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(ctx.setIsInteracting).toHaveBeenCalledWith(false);
    } finally {
      if (origHidden) Object.defineProperty(document, 'hidden', origHidden);
    }

    // Primary mouseup on window ends drag cleanly
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    ctx.setIsInteracting.mockClear();
    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    });
    expect(ctx.setIsInteracting).toHaveBeenCalledWith(false);

    // 2. Synthetic mousemove containing touches is ignored
    act(() => {
      ctx.hook.result.current.handleMouseDown({ button: 0, clientX: 640, clientY: 360 } as unknown as ReactMouseEvent);
    });
    const posBeforeTouchMouse = [...ctx.getState().view.position!];
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        touches: [{ clientX: 700, clientY: 360 }],
        clientX: 700,
        clientY: 360,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(ctx.getState().view.position).toEqual(posBeforeTouchMouse);

    // Alt toggle mid-drag clears orbit session and continues orbiting cleanly
    currentTime += 30;
    act(() => {
      ctx.hook.result.current.handleMouseMove({
        clientX: 670,
        clientY: 360,
        shiftKey: false,
        altKey: true,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    act(() => {
      ctx.hook.result.current.handleMouseUp();
    });

    // 3. currentView-omitted double-click dive fallback (executes L432-453) + sky miss no-op
    let diveViews: Record<number, TestViewState> = {
      0: {
        ...cameraToLegacy({
          position: [0, 0, -5.0 / cfg.zoom],
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
          focusDist: 5.0 / cfg.zoom,
        }),
        position: [0, 0, -5.0 / cfg.zoom],
        focusDist: 5.0 / cfg.zoom,
        parameters: { qualityOffset: 0, ...cfg.parameters },
        slicer: { ...cfg.slicer },
      },
    };
    const onBeforeDive = vi.fn();
    const diveHook = renderHook(
      ({ navMode }: { navMode: 'inspect' | 'fly' }) =>
        useFractalInteraction({
          fractalType: 0,
          navMode,
          isInteracting: false,
          setIsInteracting: vi.fn(),
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (updater: any) => {
            if (typeof updater === 'function') {
              // Simulate StrictMode double-invoke of updater
              updater(diveViews);
              diveViews = updater(diveViews);
            } else {
              diveViews = updater;
            }
          },
          settleTimeRef: { current: 1 },
          setIsSettledQualityLocked: vi.fn(),
          adaptiveIterations: cfg.defaultInteractiveIterations,
          onBeforeDive,
        }),
      { initialProps: { navMode: 'inspect' as 'inspect' | 'fly' } },
    );

    act(() => {
      diveHook.result.current.handleDoubleClick({
        button: 0,
        clientX: 640,
        clientY: 360,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      } as unknown as ReactMouseEvent);
    });
    expect(onBeforeDive).toHaveBeenCalledTimes(1);
    expect(diveViews[0].focusDist!).toBeLessThan(5.0 / cfg.zoom);

    // Sky miss double-click in fresh currentView-less fallback path is a safe no-op
    const onBeforeSkyDive = vi.fn();
    const skyCam: CameraState64 = {
      position: [0, 20, -20],
      rotation: new THREE.Quaternion(),
      focusDist: 5,
    };
    let skyViews: Record<number, TestViewState> = {
      0: {
        ...cameraToLegacy(skyCam),
        position: skyCam.position,
        focusDist: skyCam.focusDist,
        parameters: { qualityOffset: 0, ...cfg.parameters },
        slicer: { ...cfg.slicer },
      },
    };
    const skyDiveHook = renderHook(() =>
      useFractalInteraction({
        fractalType: 0,
        navMode: 'inspect',
        isInteracting: false,
        setIsInteracting: vi.fn(),
        setInteractionType: vi.fn(),
        updateCurrentView: vi.fn(),
        setFractalViews: (updater: any) => {
          skyViews = typeof updater === 'function' ? updater(skyViews) : updater;
        },
        settleTimeRef: { current: 1 },
        setIsSettledQualityLocked: vi.fn(),
        adaptiveIterations: cfg.defaultInteractiveIterations,
        onBeforeDive: onBeforeSkyDive,
      }),
    );
    act(() => {
      skyDiveHook.result.current.handleDoubleClick({
        button: 0,
        clientX: 5,
        clientY: 5,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      } as unknown as ReactMouseEvent);
    });
    expect(onBeforeSkyDive).not.toHaveBeenCalled();

    // 4. 3+ touch start/move/end, 2 remaining touches on touchend, and pre-throttled touchMove
    act(() => {
      diveHook.result.current.handleTouchStart({
        touches: [{ clientX: 100, clientY: 100 }, { clientX: 200, clientY: 100 }, { clientX: 300, clientY: 100 }],
      } as unknown as ReactTouchEvent);
      diveHook.result.current.handleTouchMove({
        touches: [{ clientX: 105, clientY: 100 }, { clientX: 205, clientY: 100 }, { clientX: 305, clientY: 100 }],
      } as unknown as ReactTouchEvent);
      diveHook.result.current.handleTouchEnd({
        touches: [{ clientX: 105, clientY: 100 }, { clientX: 205, clientY: 100 }],
        changedTouches: [{ clientX: 305, clientY: 100 }],
      } as unknown as ReactTouchEvent);
      diveHook.result.current.handleTouchEnd({
        touches: [{ clientX: 105, clientY: 100 }, { clientX: 205, clientY: 100 }, { clientX: 305, clientY: 100 }],
        changedTouches: [{ clientX: 400, clientY: 100 }],
      } as unknown as ReactTouchEvent);
    });
    currentTime += 2;
    act(() => {
      diveHook.result.current.handleTouchMove({
        touches: [{ clientX: 110, clientY: 100 }],
      } as unknown as ReactTouchEvent);
    });

    // 5. navMode flip mid-mouse-drag switches seamlessly to zero-ray Fly look & clears anchors; mid-touch recovers cleanly
    const modeSetInteracting = vi.fn();
    let modeView = { ...diveViews[0] };
    const modeHook = renderHook(
      ({ navMode, view }: { navMode: 'inspect' | 'fly'; view: TestViewState }) =>
        useFractalInteraction({
          fractalType: 0,
          navMode,
          isInteracting: true,
          setIsInteracting: modeSetInteracting,
          setInteractionType: vi.fn(),
          updateCurrentView: vi.fn(),
          setFractalViews: (updater: any) => {
            const next = typeof updater === 'function' ? updater({ 0: modeView }) : updater;
            if (next?.[0]) modeView = next[0];
          },
          settleTimeRef: { current: 1 },
          setIsSettledQualityLocked: vi.fn(),
          adaptiveIterations: cfg.defaultInteractiveIterations,
          currentView: view,
        }),
      { initialProps: { navMode: 'inspect' as 'inspect' | 'fly', view: modeView } },
    );
    act(() => {
      modeHook.result.current.handleMouseDown({ button: 0, clientX: 500, clientY: 300 } as unknown as ReactMouseEvent);
    });
    const posBeforeModeFlip = [...modeView.position!];
    modeHook.rerender({ navMode: 'fly', view: modeView });
    const orbitSpyFlip = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    currentTime += 30;
    act(() => {
      modeHook.result.current.handleMouseMove({
        clientX: 540,
        clientY: 300,
        buttons: 1,
      } as unknown as ReactMouseEvent);
    });
    expect(orbitSpyFlip).not.toHaveBeenCalled();
    expect(modeView.position).toEqual(posBeforeModeFlip);
    orbitSpyFlip.mockRestore();

    modeSetInteracting.mockClear();
    act(() => {
      modeHook.result.current.handleMouseUp();
    });
    expect(modeSetInteracting).toHaveBeenCalledWith(false);

    act(() => {
      modeHook.result.current.handleTouchStart({
        touches: [{ clientX: 200, clientY: 200 }],
      } as unknown as ReactTouchEvent);
    });
    modeHook.rerender({ navMode: 'inspect', view: modeView });
    modeSetInteracting.mockClear();
    act(() => {
      modeHook.result.current.handleTouchEnd({
        touches: [],
        changedTouches: [{ clientX: 200, clientY: 200 }],
      } as unknown as ReactTouchEvent);
    });
    expect(modeSetInteracting).toHaveBeenCalledWith(false);
  });

  it('ends interaction immediately and cancels stale wheel settle when fractalType or cameraJumpId changes within 200ms of wheel scroll', () => {
    const cfg0 = FRACTAL_CONFIGS['0'];
    const cfg1 = FRACTAL_CONFIGS['1'];
    let views: Record<number, TestViewState> = {
      0: {
        ...cameraToLegacy({
          position: [0, 0, -5.0 / cfg0.zoom],
          rotation: new THREE.Quaternion().setFromEuler(cfg0.rotation),
          focusDist: 5.0 / cfg0.zoom,
        }),
        position: [0, 0, -5.0 / cfg0.zoom],
        focusDist: 5.0 / cfg0.zoom,
        parameters: { qualityOffset: 0, ...cfg0.parameters },
        slicer: { ...cfg0.slicer },
      },
      1: {
        ...cameraToLegacy({
          position: [0, 0, -5.0 / cfg1.zoom],
          rotation: new THREE.Quaternion().setFromEuler(cfg1.rotation),
          focusDist: 5.0 / cfg1.zoom,
        }),
        position: [0, 0, -5.0 / cfg1.zoom],
        focusDist: 5.0 / cfg1.zoom,
        parameters: { qualityOffset: 0, ...cfg1.parameters },
        slicer: { ...cfg1.slicer },
      },
    };
    const setIsInteracting = vi.fn();
    const setInteractionType = vi.fn();
    const onInteriorChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ fType, jumpId }: { fType: number; jumpId: number }) =>
        useFractalInteraction({
          fractalType: fType,
          isInteracting: false,
          setIsInteracting,
          setInteractionType,
          updateCurrentView: vi.fn(),
          setFractalViews: (updater: any) => {
            views = typeof updater === 'function' ? updater(views) : updater;
          },
          settleTimeRef: { current: 1 },
          setIsSettledQualityLocked: vi.fn(),
          adaptiveIterations: cfg0.defaultInteractiveIterations,
          currentView: views[fType],
          cameraJumpId: jumpId,
          onInteriorChange,
        }),
      { initialProps: { fType: 0, jumpId: 0 } },
    );

    // 1. Wheel-scroll on fractal 0, then switch fractal within 200ms
    act(() => {
      result.current.handleWheel({
        deltaY: -120,
        deltaMode: 0,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(setIsInteracting).toHaveBeenCalledWith(true);
    setIsInteracting.mockClear();
    setInteractionType.mockClear();
    onInteriorChange.mockClear();

    rerender({ fType: 1, jumpId: 0 });
    expect(setIsInteracting).toHaveBeenCalledWith(false);
    expect(setInteractionType).toHaveBeenCalledWith(0);

    // Advancing past the 200ms wheel settle window must NOT fire a stale settle/refresh
    const resolveSpy = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    setIsInteracting.mockClear();
    setInteractionType.mockClear();
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(setIsInteracting).not.toHaveBeenCalled();
    expect(setInteractionType).not.toHaveBeenCalled();
    expect(resolveSpy).not.toHaveBeenCalled();
    resolveSpy.mockRestore();

    // 2. Wheel-scroll, then cameraJumpId bump within 200ms also ends interaction cleanly
    currentTime += 50;
    act(() => {
      result.current.handleWheel({
        deltaY: -100,
        deltaMode: 0,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(setIsInteracting).toHaveBeenCalledWith(true);
    setIsInteracting.mockClear();
    setInteractionType.mockClear();

    rerender({ fType: 1, jumpId: 1 });
    expect(setIsInteracting).toHaveBeenCalledWith(false);
    expect(setInteractionType).toHaveBeenCalledWith(0);

    const resolveSpy2 = vi.spyOn(cpuFractalDE, 'resolveOrbitSession');
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(resolveSpy2).not.toHaveBeenCalled();
    resolveSpy2.mockRestore();
  });
});
