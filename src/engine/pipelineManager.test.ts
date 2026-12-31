/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';

const mockState = vi.hoisted(() => ({
  createdMats: [] as Array<{ fragmentNode: unknown; vertexNode: unknown; dispose: ReturnType<typeof vi.fn> }>,
  createdRTs: [] as Array<{ width: number; height: number; dispose: ReturnType<typeof vi.fn> }>,
}));

vi.mock('three/webgpu', async () => {
  const actual = await vi.importActual<typeof import('three/webgpu')>('three/webgpu');
  return {
    ...actual,
    NodeUpdateType: { RENDER: 'render' },
    NodeMaterial: vi.fn().mockImplementation(function () {
      const mat = {
        fragmentNode: null as unknown,
        vertexNode: null as unknown,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(),
      };
      mockState.createdMats.push(mat);
      return mat;
    }),
    RenderTarget: vi.fn().mockImplementation(function (w = 1, h = 1) {
      const rt = {
        width: w,
        height: h,
        texture: { isTexture: true },
        scissor: { set: vi.fn() },
        dispose: vi.fn(),
      };
      mockState.createdRTs.push(rt);
      return rt;
    }),
  };
});

vi.mock('../shaders/fractalEngine', () => ({
  getRenderFractalF32ForType: vi.fn((type: number) => () => ({ type, regime: 'f32' })),
  getRenderFractalDf64ForType: vi.fn((type: number, fma?: boolean) => () => ({
    type,
    regime: fma ? 'fma' : 'split',
  })),
}));

import { PipelineManager } from './pipelineManager';
import { getRenderFractalDf64ForType } from '../shaders/fractalEngine';

function makeUniformInit(fractalType = 0) {
  return {
    width: 1280,
    height: 720,
    fractalType,
    hi: [0, 0, -4] as [number, number, number],
    lo: [0, 0, 0] as [number, number, number],
    sub: [0, 0, 0] as [number, number, number],
    worldScale: 1,
    log2Zoom: 0,
    rotation: new THREE.Quaternion(),
    precisionMode: 0 as 0 | 1,
    interacting: 0,
    interactionType: 0,
    adaptiveIterations: 10,
    adaptiveSettledIterations: 16,
    settleTime: 0,
    interactiveSteps: 100,
    settledSteps: 200,
    interactiveEpsilon: 0.001,
    settledEpsilon: 0.0001,
    slicerEnabled: false,
    slicerOffset: 0,
    slicerAxis: 2,
    param0: 1.5,
    param1: 8,
    param2: 0,
    param3: 0,
  };
}

function makeMockRenderer(compileAsyncImpl?: (s: unknown, c: unknown, t: unknown) => Promise<void>) {
  let target: unknown = null;
  return {
    depth: true,
    toneMapping: THREE.ACESFilmicToneMapping,
    outputColorSpace: THREE.SRGBColorSpace,
    getRenderTarget: vi.fn(() => target),
    setRenderTarget: vi.fn((rt: unknown) => {
      target = rt;
    }),
    initRenderTarget: vi.fn(),
    compileAsync: vi.fn(compileAsyncImpl ?? (async () => {})),
  } as any;
}

describe('PipelineManager', () => {
  beforeEach(() => {
    mockState.createdMats.length = 0;
    mockState.createdRTs.length = 0;
    vi.clearAllMocks();
  });

  it('allocates df64 pairs lazily for only the active kernel mode and disposes cleanly', () => {
    const pm = new PipelineManager(makeUniformInit(0));
    // Initial construction: 2 f32 materials + 1 shared blitMat = 3 total (no df64 allocated yet)
    expect(mockState.createdMats.length).toBe(3);
    expect(getRenderFractalDf64ForType).not.toHaveBeenCalled();

    // Switching kernel to FMA at zoom=1 does NOT allocate fmaDf64 or splitDf64 eagerly
    pm.activateKernelMode('fma');
    expect(mockState.createdMats.length).toBe(3);

    // Accessing df64 allocates only the active FMA pair (+2 = 5 total) and caches it
    const fmaPair = pm.getActiveMaterials(0, 1);
    expect(mockState.createdMats.length).toBe(5);
    expect(getRenderFractalDf64ForType).toHaveBeenCalledTimes(1);
    expect(getRenderFractalDf64ForType).toHaveBeenCalledWith(0, true);
    expect(pm.getActiveMaterials(0, 1)).toBe(fmaPair);
    expect(mockState.createdMats.length).toBe(5);

    pm.dispose();
    for (const m of mockState.createdMats) {
      expect(m.dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('awaits concurrent fmaProbePromise before creating/warming df64 and reuses a single 1x1 warmRT across warmFractalMode calls', async () => {
    const pm = new PipelineManager(makeUniformInit(0));
    let active = true;
    const renderer = makeMockRenderer();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);
    const geometry = new THREE.PlaneGeometry(2, 2);

    let resolveProbe!: (mode: 'split' | 'fma') => void;
    const probePromise = new Promise<'split' | 'fma'>((res) => {
      resolveProbe = res;
    });
    pm.setFmaProbePromise(probePromise);

    // Finish initial compile in f32
    await new Promise<void>((resolve) => {
      pm.compileInitialPipelines({
        fractalType: 0,
        initPrecision: 0,
        renderer,
        scene: new THREE.Scene(),
        camera,
        mesh: new THREE.Mesh(geometry, pm.getActiveMaterials(0, 0).interactiveMat),
        initInteractiveMat: pm.getActiveMaterials(0, 0).interactiveMat,
        initAccumMat: pm.getActiveMaterials(0, 0).accumMat,
        rt0: { width: 64, height: 64 } as any,
        sessionActive: () => active,
        onFinishReady: resolve,
      });
    });

    // Warm fractal 0 df64 while FMA probe is still pending -> waits before choosing/compiling df64
    const onScheduleFrame = vi.fn();
    pm.warmFractalMode({
      fractalType: 0,
      mode: 1,
      renderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => active,
      isReady: () => true,
      getCurrentFractalType: () => 0,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(getRenderFractalDf64ForType).not.toHaveBeenCalled();

    // Probe resolves 'fma' -> activates 'fma' and creates ONLY fmaDf64 (never splitDf64) + 1 warmRT
    pm.activateKernelMode('fma');
    resolveProbe('fma');
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(getRenderFractalDf64ForType).toHaveBeenCalledTimes(1);
    expect(getRenderFractalDf64ForType).toHaveBeenCalledWith(0, true);
    expect(mockState.createdRTs.length).toBe(1);
    expect(mockState.createdRTs[0].width).toBe(1);
    expect(mockState.createdRTs[0].height).toBe(1);
    expect(mockState.createdRTs[0].dispose).not.toHaveBeenCalled();

    // Warm fractal 2 df64 -> reuses the exact same 1x1 warmRT (still only 1 RenderTarget constructed)
    pm.warmFractalMode({
      fractalType: 2,
      mode: 1,
      renderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => active,
      isReady: () => true,
      getCurrentFractalType: () => 0,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(mockState.createdRTs.length).toBe(1);
    expect(mockState.createdRTs[0].dispose).not.toHaveBeenCalled();

    // Only PipelineManager.dispose() disposes the reusable 1x1 warmRT
    active = false;
    pm.dispose();
    expect(mockState.createdRTs[0].dispose).toHaveBeenCalledTimes(1);
    geometry.dispose();
  });

  it('sets mergeable = false on dynamic textureLoad nodes and keeps warmRT bound across pending compileAsync until resolution', async () => {
    const pm = new PipelineManager(makeUniformInit(0));
    expect((pm.historyTexNode as any).mergeable).toBe(false);
    expect((pm.blitTexNode as any).mergeable).toBe(false);

    let resolveCompile!: () => void;
    const renderer = makeMockRenderer(
      () =>
        new Promise<void>((res) => {
          resolveCompile = res;
        }),
    );
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);
    const geometry = new THREE.BufferGeometry();
    geometry.setDrawRange(0, 3);

    const readyPromise = new Promise<void>((resolve) => {
      pm.compileInitialPipelines({
        fractalType: 0,
        initPrecision: 0,
        renderer,
        scene: new THREE.Scene(),
        camera,
        mesh: new THREE.Mesh(geometry, pm.getActiveMaterials(0, 0).interactiveMat),
        initInteractiveMat: pm.getActiveMaterials(0, 0).interactiveMat,
        initAccumMat: pm.getActiveMaterials(0, 0).accumMat,
        rt0: { width: 64, height: 64 } as any,
        sessionActive: () => true,
        onFinishReady: resolve,
      });
    });

    // Resolve #1 (interactive), #2 (accum), #3 (blit)
    for (let i = 0; i < 3; i++) {
      await Promise.resolve();
      resolveCompile();
      await Promise.resolve();
    }
    await readyPromise;

    pm.warmFractalMode({
      fractalType: 2,
      mode: 0,
      renderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => 2,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: vi.fn(),
    });

    await Promise.resolve();
    // Resolve interactive compile -> enters accum compile with warmRT bound
    resolveCompile();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    // Critical 0.187.0 invariant: warmRT must remain bound while compileAsync is suspended
    expect(renderer.getRenderTarget()).toBe(mockState.createdRTs[0]);

    resolveCompile();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(renderer.getRenderTarget()).toBeNull();
    pm.dispose();
    geometry.dispose();
  });

  it('resets df64 readiness when activateKernelMode switches between split and fma and skips onFinishReady if inactive', async () => {
    const pm = new PipelineManager(makeUniformInit(0));
    const renderer = makeMockRenderer();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);
    const geometry = new THREE.BufferGeometry();
    geometry.setDrawRange(0, 3);

    // Warm fractal 0 df64 in split mode
    pm.warmFractalMode({
      fractalType: 0,
      mode: 1,
      renderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => 0,
      getCurrentPrecisionMode: () => 1,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: vi.fn(),
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(pm.hasWarmedAltFor(0, 0)).toBe(true);

    // Flipping kernel to fma must clear df64 readiness and return true; repeating fma returns false
    expect(pm.activateKernelMode('fma')).toBe(true);
    expect(pm.activateKernelMode('fma')).toBe(false);
    expect(pm.hasWarmedAltFor(0, 0)).toBe(false);

    // Inactive catch path in compileInitialPipelines must NOT invoke onFinishReady
    const onFinishReady = vi.fn();
    const failingRenderer = makeMockRenderer(async () => {
      throw new Error('compile failed');
    });
    pm.compileInitialPipelines({
      fractalType: 0,
      initPrecision: 0,
      renderer: failingRenderer,
      scene: new THREE.Scene(),
      camera,
      mesh: new THREE.Mesh(geometry, pm.getActiveMaterials(0, 0).interactiveMat),
      initInteractiveMat: pm.getActiveMaterials(0, 0).interactiveMat,
      initAccumMat: pm.getActiveMaterials(0, 0).accumMat,
      rt0: { width: 64, height: 64 } as any,
      sessionActive: () => false,
      onFinishReady,
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(onFinishReady).not.toHaveBeenCalled();

    pm.dispose();
    expect(pm.isDisposed).toBe(true);
    geometry.dispose();
  });

  it('handles warmFractalMode catch fallback and mid-warm fractal switches cleanly', async () => {
    const pm = new PipelineManager(makeUniformInit(0));
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);
    const geometry = new THREE.BufferGeometry();
    geometry.setDrawRange(0, 3);

    // 1. Non-fatal compileAsync catch on active fractal/mode marks ready and triggers invalidation + schedule
    const onAltAccumInvalidated = vi.fn();
    const onScheduleFrame = vi.fn();
    const throwingRenderer = makeMockRenderer(async () => {
      throw new Error('pipeline compile failed');
    });
    pm.warmFractalMode({
      fractalType: 0,
      mode: 0,
      renderer: throwingRenderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => 0,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated,
      onScheduleFrame,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(onAltAccumInvalidated).toHaveBeenCalledTimes(1);
    expect(onScheduleFrame).toHaveBeenCalledTimes(1);
    expect(throwingRenderer.getRenderTarget()).toBeNull();

    // 2. Catch fallback while forceInteractiveF32 is active schedules repaint even when precisionMode === 1
    const onScheduleF32Fallback = vi.fn();
    pm.warmFractalMode({
      fractalType: 3,
      mode: 0,
      renderer: throwingRenderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => 3,
      getCurrentPrecisionMode: () => 1,
      getForceInteractiveF32: () => true,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: onScheduleF32Fallback,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(onScheduleF32Fallback).toHaveBeenCalledTimes(1);

    // 3. Mid-warm fractal switch skips accum compile cleanly and leaves hasWarmedDf64 false
    let currentFractal = 2;
    let resolveInteractive!: () => void;
    const switchRenderer = makeMockRenderer(
      () =>
        new Promise<void>((res) => {
          resolveInteractive = res;
        }),
    );
    pm.warmFractalMode({
      fractalType: 2,
      mode: 1,
      renderer: switchRenderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => currentFractal,
      getCurrentPrecisionMode: () => 1,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: vi.fn(),
    });
    await Promise.resolve();
    currentFractal = 4;
    resolveInteractive();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    // Only interactiveMat was compiled (accumMat skipped after switch)
    expect(switchRenderer.compileAsync).toHaveBeenCalledTimes(1);
    expect(pm.hasWarmedAltFor(2, 0)).toBe(false);

    pm.dispose();
    geometry.dispose();
  });

  it('handles renderers without compileAsync, compileAsync rejection fallback, and queued warm abort on switch', async () => {
    const pm = new PipelineManager(makeUniformInit(0));
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);
    const geometry = new THREE.PlaneGeometry(2, 2);

    // 1. Renderer without compileAsync marks all entries ready immediately
    const noCompileRenderer = {} as any;
    const onFinishNoCompile = vi.fn();
    pm.compileInitialPipelines({
      fractalType: 0,
      initPrecision: 0,
      renderer: noCompileRenderer,
      scene: new THREE.Scene(),
      camera,
      mesh: new THREE.Mesh(geometry, pm.getF32InteractiveMat(0)),
      initInteractiveMat: pm.getF32InteractiveMat(0),
      initAccumMat: pm.getActiveMaterials(0, 0).accumMat,
      rt0: { width: 32, height: 32 } as any,
      sessionActive: () => true,
      onFinishReady: onFinishNoCompile,
    });
    expect(onFinishNoCompile).toHaveBeenCalledTimes(1);
    expect(pm.isF32InteractiveReady(0)).toBe(true);
    expect(pm.hasWarmedAltFor(0, 0)).toBe(true);

    // 2. compileAsync rejection still completes readiness safely (non-fatal fallback)
    pm.resetSessionReadiness();
    const failRenderer = {
      compileAsync: vi.fn().mockRejectedValue(new Error('WGSL compile hiccup')),
      setRenderTarget: vi.fn(),
    } as any;
    let resolveFail!: () => void;
    const failDone = new Promise<void>((res) => {
      resolveFail = res;
    });
    pm.compileInitialPipelines({
      fractalType: 1,
      initPrecision: 1,
      renderer: failRenderer,
      scene: new THREE.Scene(),
      camera,
      mesh: new THREE.Mesh(geometry, pm.getActiveMaterials(1, 1).interactiveMat),
      initInteractiveMat: pm.getActiveMaterials(1, 1).interactiveMat,
      initAccumMat: pm.getActiveMaterials(1, 1).accumMat,
      rt0: { width: 32, height: 32 } as any,
      sessionActive: () => true,
      onFinishReady: resolveFail,
    });
    await failDone;
    expect(pm.hasWarmedAltFor(1, 0)).toBe(true);

    // 3. Queued warm aborted after fractal switch restores hasWarmedF32=false
    let releaseFirst!: () => void;
    const blockingRenderer = {
      compileAsync: vi.fn(
        () =>
          new Promise<void>((res) => {
            releaseFirst = res;
          }),
      ),
      setRenderTarget: vi.fn(),
    } as any;
    let activeFractal = 3;
    pm.warmFractalMode({
      fractalType: 3,
      mode: 0,
      renderer: blockingRenderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => activeFractal,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: vi.fn(),
    });
    pm.warmFractalMode({
      fractalType: 4,
      mode: 0,
      renderer: blockingRenderer,
      camera,
      geometry,
      rtOptions: {} as any,
      sessionActive: () => true,
      isReady: () => true,
      getCurrentFractalType: () => activeFractal,
      getCurrentPrecisionMode: () => 0,
      getForceInteractiveF32: () => false,
      isVisible: () => true,
      onAltAccumInvalidated: vi.fn(),
      onScheduleFrame: vi.fn(),
    });
    // Switch away from 4 before queued warm starts
    activeFractal = 5;
    releaseFirst();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(pm.hasWarmedAltFor(4, 1)).toBe(false);

    pm.dispose();
    geometry.dispose();
  });
});
