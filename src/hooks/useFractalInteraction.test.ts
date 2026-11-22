/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { MouseEvent as ReactMouseEvent, TouchEvent as ReactTouchEvent } from 'react';
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { useFractalInteraction } from './useFractalInteraction';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import {
  CameraState64,
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  cameraToLegacy,
  getCameraBasis,
  legacyToCamera,
  probeRay64,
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
    ({ interacting }) =>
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
      }),
    { initialProps: { interacting: isInteracting } }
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

    // Verify 1.35x zoom-out gain exceeds symmetric zoom-in gain in open/sky ray direction
    const skyCtx = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 5, -5],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1e6,
      },
      viewport: { width: 1280, height: 720 },
    });
    const z0 = skyCtx.getState().view.zoom;
    act(() => {
      skyCtx.hook.result.current.handleWheel({
        deltaY: -200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const inRatio = skyCtx.getState().view.zoom / z0;
    currentTime += 30;
    const zBeforeOut = skyCtx.getState().view.zoom;
    act(() => {
      skyCtx.hook.result.current.handleWheel({
        deltaY: 200,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    const outRatio = zBeforeOut / skyCtx.getState().view.zoom;
    expect(outRatio).toBeGreaterThan(inRatio);

    // 2. Synchronized MIN_FOCUS_DIST (1e13x) clamping: position stops cleanly at ceiling
    const ceiling = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -1.5],
        rotation: new THREE.Quaternion(),
        focusDist: 6e-13,
      },
      viewport: { width: 1280, height: 720 },
    });
    act(() => {
      ceiling.hook.result.current.handleWheel({
        deltaY: -450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(ceiling.getState().view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(ceiling.getState().view.zoom).toBeCloseTo(1e13, -1);

    const posAtCeiling = [...ceiling.getState().view.position!];
    currentTime += 30;
    act(() => {
      ceiling.hook.result.current.handleWheel({
        deltaY: -450,
        clientX: 640,
        clientY: 360,
        preventDefault: vi.fn(),
      } as unknown as WheelEvent);
    });
    expect(ceiling.getState().view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(ceiling.getState().view.position).toEqual(posAtCeiling);

    // 3. Synchronized MAX_FOCUS_DIST (1e-4x) clamping: position stops cleanly at floor
    const floor = setupHook({
      fractalType: 0,
      initialCamera: {
        position: [0, 0, -45000],
        rotation: new THREE.Quaternion(),
        focusDist: 45000,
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
    expect(floor.getState().view.focusDist).toBe(MAX_FOCUS_DIST);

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
    expect(floor.getState().view.focusDist).toBe(MAX_FOCUS_DIST);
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

    // Slicer cushion slows & blocks crossing into the sliced Julia solid face at (0.4, 0.0, z = 0)
    const slicedCtx = setupHook({
      fractalType: 2,
      initialCamera: {
        position: [0.4, 0.0, -0.02],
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
    const eyePos: [number, number, number] = [0.4, 0.0, -focusDist];
    const deepHit = probeRay64(
      2,
      eyePos,
      [0, 0, 1],
      focusDist,
      cfg.parameters,
      cfg.defaultInteractiveIterations,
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
    const surfaceZ = -5.0 / 1.2 + baseHit.dist;
    const focusDist = 5e-8; // 1e8x deep zoom
    const eyeZ = surfaceZ - focusDist;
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
    // Compare against expected negative-yaw delta (horizontalDirection = -1)
    const expectedDeltaY = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      60 * 0.003 * -1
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
    expect(panCtx.getState().view.zoom).toBe(2.0);
    expect(panCtx.getState().view.position![0]).not.toBe(panStartPos[0]);

    // Transition 2 -> 1 finger switches to 1-finger orbit
    act(() => {
      panCtx.hook.result.current.handleTouchEnd({
        touches: [{ clientX: 630, clientY: 380 }],
      } as unknown as ReactTouchEvent);
    });
    expect(panCtx.getState().isInteracting).toBe(true);
    expect(panCtx.getState().interactionType).toBe(1);

    currentTime += 30;
    const rotBeforeTouchOrbit = panCtx.getState().view.rotation.clone();
    act(() => {
      panCtx.hook.result.current.handleTouchMove({
        touches: [{ clientX: 680, clientY: 410 }],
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
    expect(curLookView.position).toEqual([0, 0, -0.5]);
    expect(onInteriorLook).toHaveBeenCalledWith(true);
    expect(onLookWaypoint).toHaveBeenCalledTimes(1);
    const localForwardAfterDrag = getCameraBasis(curLookView.rotation).forward;
    const baselineForward = getCameraBasis(roll90).forward;
    const rightVec = getCameraBasis(roll90).right;
    // Camera-local yaw turns camera look direction linearly without 90-deg roll gimbal freeze
    expect(
      Math.abs(
        localForwardAfterDrag.clone().sub(baselineForward).dot(rightVec)
      )
    ).toBeGreaterThan(0.05);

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
      // Meaningful 2-finger pan/pinch exceeds deadzone -> previous idle gap still triggers waypoint!
      hook.result.current.handleTouchMove({
        touches: [
          { clientX: 560, clientY: 380 },
          { clientX: 780, clientY: 380 },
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
});
