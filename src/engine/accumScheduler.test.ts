/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('three/webgpu', async () => {
  const actual = await vi.importActual<typeof import('three/webgpu')>('three/webgpu');
  return {
    ...actual,
    NodeUpdateType: { RENDER: 'render' },
    RenderTarget: class MockRenderTarget {
      width: number;
      height: number;
      texture: { isTexture: boolean; id: number };
      scissor = { set: vi.fn() };
      scissorTest = false;
      setSize = vi.fn((w: number, h: number) => {
        this.width = w;
        this.height = h;
      });
      dispose = vi.fn();
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        this.texture = { isTexture: true, id: Math.random() };
      }
    },
    NodeMaterial: class MockMaterial {},
  };
});

import { AccumScheduler, type SettledSliceRenderContext } from './accumScheduler';
import { createFractalUniforms, createPlaceholderTex } from '../utils/fractalPipeline';
import { getGpuTierConfig } from '../utils/gpuTier';

function makeCtx(
  _scheduler: AccumScheduler,
  overrides: Partial<SettledSliceRenderContext> = {},
): SettledSliceRenderContext {
  const uniforms = createFractalUniforms({
    width: 1280,
    height: 720,
    fractalType: 0,
    hi: [0, 0, -4],
    lo: [0, 0, 0],
    sub: [0, 0, 0],
    worldScale: 1,
    log2Zoom: 0,
    rotation: new THREE.Quaternion(),
    precisionMode: 0,
    interacting: 0,
    interactionType: 0,
    adaptiveIterations: 10,
    adaptiveSettledIterations: 16,
    settleTime: 0,
    interactiveSteps: 120,
    settledSteps: 800,
    interactiveEpsilon: 0.0005,
    settledEpsilon: 0.0001,
    slicerEnabled: false,
    slicerOffset: 0,
    slicerAxis: 2,
    param0: 1.5,
    param1: 8,
    param2: 0,
    param3: 0,
  });

  const renderer = {
    autoClear: true,
    toneMapping: THREE.ACESFilmicToneMapping,
    outputColorSpace: THREE.SRGBColorSpace,
    setRenderTarget: vi.fn(),
    render: vi.fn(),
    initRenderTarget: vi.fn(),
    backend: { device: { queue: {} } },
  } as any;

  return {
    renderer,
    scene: new THREE.Scene(),
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5),
    mesh: { material: null } as unknown as THREE.Mesh,
    activeInteractiveMat: {} as any,
    activeAccumMat: {} as any,
    blitMat: {} as any,
    uniforms,
    historyTexNode: { value: null } as any,
    blitTexNode: { value: null } as any,
    accumSig: 'sig-v1',
    fractalType: 0,
    effectivePrecisionMode: 0,
    zoomVal: 1.2,
    physW: 1280,
    physH: 720,
    settledTileCountProp: 1,
    targetSettledSamplesProp: 4,
    tier: getGpuTierConfig('desktop-high'),
    rawDelta: 0.016,
    sessionToken: 1,
    getCurrentSessionToken: () => 1,
    isReady: () => true,
    isScreenDirty: () => false,
    isVisible: () => true,
    isInteracting: () => false,
    isDprSettled: () => true,
    isSettledQualityLocked: () => false,
    flushPendingCanvasResize: vi.fn(),
    onPresentedFrame: vi.fn(),
    setSettleTime: vi.fn(),
    onFrameTime: vi.fn(),
    onScheduleFrame: vi.fn(),
    onResetFrameClock: vi.fn(),
    onSettledIdle: vi.fn(),
    ...overrides,
  };
}

describe('AccumScheduler', () => {
  it('enforces declarative df64TileFloor from FRACTAL_DEFINITIONS (Julia 16/32 vs default 8/16)', () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const renderer = { initRenderTarget: vi.fn() } as any;
    scheduler.initTargets(renderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

    // Mandelbulb (id 0) at 5000x df64 on desktop-high -> default floor K = 8
    scheduler.renderSettledSlice(
      makeCtx(scheduler, {
        fractalType: 0,
        effectivePrecisionMode: 1,
        zoomVal: 5000,
        settledTileCountProp: 1,
        historyTexNode,
        blitTexNode,
      }),
    );
    expect(scheduler.activeTileCount).toBe(8);

    // Julia (id 2) at 5000x df64 on desktop-high -> highZoom floor K = 16 (threshold 0)
    scheduler.renderSettledSlice(
      makeCtx(scheduler, {
        accumSig: 'sig-julia',
        fractalType: 2,
        effectivePrecisionMode: 1,
        zoomVal: 5000,
        settledTileCountProp: 1,
        historyTexNode,
        blitTexNode,
      }),
    );
    expect(scheduler.activeTileCount).toBe(16);

    // Julia (id 2) at 5000x df64 on mobile-high -> highZoom floor K = 32
    scheduler.renderSettledSlice(
      makeCtx(scheduler, {
        accumSig: 'sig-julia-mobile',
        fractalType: 2,
        effectivePrecisionMode: 1,
        zoomVal: 5000,
        tier: getGpuTierConfig('mobile-high'),
        settledTileCountProp: 1,
        historyTexNode,
        blitTexNode,
      }),
    );
    expect(scheduler.activeTileCount).toBe(32);
  });

  it('upgrades tileIndex across exact-multiple mid-sample K splits and resets on signature change', () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const renderer = { initRenderTarget: vi.fn() } as any;
    scheduler.initTargets(renderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

    // Render tile 0 of K=2 (moves tileIndex from 0 -> 1)
    scheduler.renderSettledSlice(
      makeCtx(scheduler, { settledTileCountProp: 2, historyTexNode, blitTexNode }),
    );
    expect(scheduler.activeTileCount).toBe(2);
    expect(scheduler.tileIndex).toBe(1);
    expect(scheduler.sampleIndex).toBe(0);

    // Mid-sample K doubles 2 -> 4: tileIndex remaps 1 -> 2, renders tile 2 -> advances to 3
    scheduler.renderSettledSlice(
      makeCtx(scheduler, { settledTileCountProp: 4, historyTexNode, blitTexNode }),
    );
    expect(scheduler.activeTileCount).toBe(4);
    expect(scheduler.tileIndex).toBe(3);

    // Changing accumSig invalidates immediately back to sample 0
    const placeholderTex = createPlaceholderTex();
    scheduler.renderSettledSlice(
      makeCtx(scheduler, { accumSig: 'sig-v2', settledTileCountProp: 1, historyTexNode, blitTexNode }),
    );
    expect(scheduler.sampleIndex).toBe(1); // single-tile completed sample 0 cleanly
    expect(scheduler.accumValid).toBe(true);

    scheduler.disposeTargets(historyTexNode, blitTexNode, placeholderTex);
    expect(scheduler.accumRT).toBeNull();
    expect(historyTexNode.value).toBe(placeholderTex);
    expect(blitTexNode.value).toBe(placeholderTex);
  });

  it('sets RenderTarget.scissorTest for tiled passes and resets it afterward and on K === 1', () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const seenOffscreenScissorTests: boolean[] = [];
    const ctx = makeCtx(scheduler, { historyTexNode, blitTexNode });
    ctx.renderer.render = vi.fn(() => {
      const target = (ctx.renderer.setRenderTarget as any).mock.calls.at(-1)?.[0];
      if (target) {
        seenOffscreenScissorTests.push(Boolean(target.scissorTest));
      }
    });
    scheduler.initTargets(ctx.renderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

    scheduler.renderSettledSlice({ ...ctx, settledTileCountProp: 2 });
    expect(seenOffscreenScissorTests).toEqual([true]);
    expect((scheduler.accumRT![0] as any).scissorTest).toBe(false);
    expect((scheduler.accumRT![1] as any).scissorTest).toBe(false);

    scheduler.renderSettledSlice({ ...ctx, accumSig: 'sig-k1', settledTileCountProp: 1 });
    expect(seenOffscreenScissorTests).toEqual([true, false]);
    expect((scheduler.accumRT![0] as any).scissorTest).toBe(false);
    expect((scheduler.accumRT![1] as any).scissorTest).toBe(false);
  });

  it('signals onSettledIdle on completion and rejected GPU work-done without pending wake, never mid-accumulation', async () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const initRenderer = { initRenderTarget: vi.fn() } as any;
    scheduler.initTargets(initRenderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

    // Intermediate slice (sample 0 of 2): schedules next slice, does NOT signal idle
    const ctx1 = makeCtx(scheduler, {
      settledTileCountProp: 1,
      targetSettledSamplesProp: 2,
      historyTexNode,
      blitTexNode,
    });
    scheduler.renderSettledSlice(ctx1);
    expect(ctx1.onSettledIdle).not.toHaveBeenCalled();
    expect(ctx1.onScheduleFrame).toHaveBeenCalledTimes(1);

    // Final slice (sample 1 of 2): signals idle and resets frame clock
    const ctx2 = makeCtx(scheduler, {
      settledTileCountProp: 1,
      targetSettledSamplesProp: 2,
      historyTexNode,
      blitTexNode,
    });
    scheduler.renderSettledSlice(ctx2);
    expect(ctx2.onSettledIdle).toHaveBeenCalledTimes(1);
    expect(ctx2.onResetFrameClock).toHaveBeenCalledTimes(1);
    expect(ctx2.onScheduleFrame).not.toHaveBeenCalled();

    // Async rejected queue.onSubmittedWorkDone without pending wake -> signals idle cleanly
    const rejectedRenderer = {
      autoClear: true,
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
      initRenderTarget: vi.fn(),
      backend: {
        device: {
          queue: {
            onSubmittedWorkDone: vi.fn(() => Promise.reject(new Error('GPU reset'))),
          },
        },
      },
    } as any;
    const ctx3 = makeCtx(scheduler, {
      renderer: rejectedRenderer,
      accumSig: 'sig-reject',
      settledTileCountProp: 1,
      targetSettledSamplesProp: 2,
      historyTexNode,
      blitTexNode,
    });
    scheduler.renderSettledSlice(ctx3);
    expect(ctx3.onSettledIdle).not.toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx3.onSettledIdle).toHaveBeenCalledTimes(1);
    expect(ctx3.onResetFrameClock).toHaveBeenCalledTimes(1);
  });

  it('routes non-presenting internal tiles through onScheduleNextTile after onSubmittedWorkDone and uses onScheduleFrame for sample boundaries', async () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const initRenderer = { initRenderTarget: vi.fn() } as any;
    scheduler.initTargets(initRenderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

    const onSubmittedWorkDone = vi.fn().mockResolvedValue(undefined);
    const mockRenderer = {
      autoClear: true,
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
      initRenderTarget: vi.fn(),
      backend: {
        device: {
          queue: { onSubmittedWorkDone },
        },
      },
    } as any;

    const onScheduleNextTile = vi.fn();
    // Tile 0 of 2 (internal offscreen tile, !isLastTileOfSample): must schedule via onScheduleNextTile
    const ctxTile0 = makeCtx(scheduler, {
      renderer: mockRenderer,
      settledTileCountProp: 2,
      targetSettledSamplesProp: 2,
      historyTexNode,
      blitTexNode,
      onScheduleNextTile,
    });
    scheduler.renderSettledSlice(ctxTile0);
    await Promise.resolve();
    await Promise.resolve();
    expect(onScheduleNextTile).toHaveBeenCalledTimes(1);
    expect(ctxTile0.onScheduleFrame).not.toHaveBeenCalled();

    // Tile 1 of 2 (isLastTileOfSample, blits to screen): must schedule next sample via onScheduleFrame
    const ctxTile1 = makeCtx(scheduler, {
      renderer: mockRenderer,
      settledTileCountProp: 2,
      targetSettledSamplesProp: 2,
      historyTexNode,
      blitTexNode,
      onScheduleNextTile,
    });
    scheduler.renderSettledSlice(ctxTile1);
    await Promise.resolve();
    await Promise.resolve();
    expect(onScheduleNextTile).toHaveBeenCalledTimes(1);
    expect(ctxTile1.onScheduleFrame).toHaveBeenCalledTimes(1);
  });

  it('re-baselines sampleStartMs and accumStartMs across tab hide/restore so remaining AA samples are not aborted', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    let clock = 1000;
    nowSpy.mockImplementation(() => clock);
    try {
      const scheduler = new AccumScheduler();
      const historyTexNode = { value: null } as any;
      const blitTexNode = { value: null } as any;
      const renderer = { initRenderTarget: vi.fn() } as any;
      scheduler.initTargets(renderer, 1280, 720, {} as any, historyTexNode, blitTexNode);

      const onFrameTime = vi.fn();
      // Tile 0 of 2 at t = 1000ms
      scheduler.renderSettledSlice(
        makeCtx(scheduler, {
          settledTileCountProp: 2,
          targetSettledSamplesProp: 4,
          historyTexNode,
          blitTexNode,
          onFrameTime,
        }),
      );
      expect(scheduler.tileIndex).toBe(1);

      // Hide tab at t = 1050ms, stay hidden 10s, restore at t = 11050ms
      clock = 1050;
      scheduler.noteHidden(clock);
      // Repeated noteHidden preserves the original hide timestamp
      clock = 5000;
      scheduler.noteHidden(clock);
      clock = 11050;
      scheduler.noteVisible(clock);

      // Tile 1 of 2 at t = 11060ms -> active elapsed is only 60ms (not 10,060ms)
      clock = 11060;
      scheduler.renderSettledSlice(
        makeCtx(scheduler, {
          settledTileCountProp: 2,
          targetSettledSamplesProp: 4,
          historyTexNode,
          blitTexNode,
          onFrameTime,
        }),
      );
      const lastMeta = onFrameTime.mock.calls.at(-1)?.[1];
      expect(lastMeta?.targetSamples).toBe(4);
      expect(lastMeta?.completedAccumulation).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('tracks pendingSettledWake across invalidate, handles viewport resize, and recovers from rejected/stale slice work-done', async () => {
    const scheduler = new AccumScheduler();
    const historyTexNode = { value: null } as any;
    const blitTexNode = { value: null } as any;
    const renderer = { initRenderTarget: vi.fn() } as any;
    scheduler.initTargets(renderer, 640, 360, {} as any, historyTexNode, blitTexNode);

    let rejectWork!: (err: unknown) => void;
    const onScheduleFrame = vi.fn();
    const onSettledIdle = vi.fn();
    const onResetFrameClock = vi.fn();
    const ctx = makeCtx(scheduler, {
      physW: 640,
      physH: 360,
      settledTileCountProp: 2,
      historyTexNode,
      blitTexNode,
      renderer: {
        ...renderer,
        render: vi.fn(),
        setRenderTarget: vi.fn(),
        backend: {
          device: {
            queue: {
              onSubmittedWorkDone: vi.fn(
                () =>
                  new Promise<void>((_res, rej) => {
                    rejectWork = rej;
                  }),
              ),
            },
          },
        },
      } as any,
      onScheduleFrame,
      onSettledIdle,
      onResetFrameClock,
    });

    scheduler.renderSettledSlice(ctx);
    expect(scheduler.settledSliceInFlight).toBe(true);

    // Invalidating while slice is in flight marks pendingSettledWake
    scheduler.invalidate();
    expect(scheduler.pendingSettledWake).toBe(true);

    // Rejected onSubmittedWorkDone with pendingSettledWake re-schedules cleanly
    rejectWork(new Error('queue error'));
    await Promise.resolve();
    await Promise.resolve();
    expect(scheduler.settledSliceInFlight).toBe(false);
    expect(scheduler.pendingSettledWake).toBe(false);
    expect(onScheduleFrame).toHaveBeenCalledTimes(1);

    // Viewport resize while settled resizes RTs and invalidates accumulation
    const onInvalidateSettle = vi.fn();
    scheduler.handleViewportResize(renderer, true, true, 800, 600, onInvalidateSettle);
    expect(onInvalidateSettle).toHaveBeenCalledTimes(1);
    expect(scheduler.accumRtSize).toEqual({ physW: 800, physH: 600 });

    // No-op resize when neither physChanged nor rtNeedsResize is true
    onInvalidateSettle.mockClear();
    scheduler.handleViewportResize(renderer, true, false, 800, 600, onInvalidateSettle);
    expect(onInvalidateSettle).not.toHaveBeenCalled();

    // Hidden tab completion idles cleanly and resets frame clock
    let resolveHidden!: () => void;
    let visible = true;
    const ctxHidden = makeCtx(scheduler, {
      physW: 800,
      physH: 600,
      settledTileCountProp: 2,
      historyTexNode,
      blitTexNode,
      isVisible: () => visible,
      renderer: {
        ...renderer,
        render: vi.fn(),
        setRenderTarget: vi.fn(),
        backend: {
          device: {
            queue: {
              onSubmittedWorkDone: vi.fn(
                () =>
                  new Promise<void>((res) => {
                    resolveHidden = res;
                  }),
              ),
            },
          },
        },
      } as any,
      onSettledIdle,
      onResetFrameClock,
    });
    scheduler.renderSettledSlice(ctxHidden);
    visible = false;
    resolveHidden();
    await Promise.resolve();
    await Promise.resolve();
    expect(onSettledIdle).toHaveBeenCalled();
    expect(onResetFrameClock).toHaveBeenCalled();
  });
});
