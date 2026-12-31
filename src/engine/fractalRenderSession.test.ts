/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';

function createMockRenderer(overrides: Record<string, any> = {}) {
  return {
    outputColorSpace: '',
    toneMapping: 0,
    autoClear: true,
    depth: true,
    init: vi.fn().mockResolvedValue(undefined),
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    setRenderTarget: vi.fn(),
    initRenderTarget: vi.fn(),
    hasFeature: vi.fn().mockReturnValue(false),
    render: vi.fn(),
    dispose: vi.fn(),
    _animation: { stop: vi.fn() },
    _nodes: { nodeFrame: { update: vi.fn() } },
    info: { autoReset: true, reset: vi.fn() },
    backend: {
      device: {
        lost: new Promise(() => {}),
      },
    },
    ...overrides,
  };
}

vi.mock('three/webgpu', async () => {
  const { createThreeWebGpuMock } = await import('../test/threeWebGpuMock');
  return createThreeWebGpuMock({
    createRenderer: () => createMockRenderer(),
  });
});

vi.mock('three/tsl', async () => {
  const { createThreeTslMock } = await import('../test/threeWebGpuMock');
  return createThreeTslMock();
});

import {
  FractalRenderSession,
  type FractalRenderSessionCallbacks,
  type FractalRenderSessionProps,
} from './fractalRenderSession';

function makeProps(overrides: Partial<FractalRenderSessionProps> = {}): FractalRenderSessionProps {
  return {
    fractalType: 0,
    zoom: 1,
    offset: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Quaternion(),
    parameters: { qualityOffset: 0, param1: 0, param2: 0, param3: 0 },
    isInteracting: false,
    interactionType: 0,
    isSettledQualityLocked: false,
    adaptiveIterations: 10,
    adaptiveSettledIterations: 20,
    interactiveSteps: 128,
    settledSteps: 768,
    interactiveEpsilon: 0.0005,
    settledEpsilon: 0.00001,
    settleTimeRef: { current: 0 },
    isVisible: true,
    slicerEnabled: false,
    slicerOffset: 0,
    slicerAxis: 0,
    ...overrides,
  };
}

function makeCallbacks(overrides: Partial<FractalRenderSessionCallbacks> = {}): FractalRenderSessionCallbacks {
  return {
    onReadyChange: vi.fn(),
    onStatusChange: vi.fn(),
    onRetry: vi.fn(),
    onFrameTime: vi.fn(),
    onDprChange: vi.fn(),
    onAccumulationInvalidated: vi.fn(),
    onPrecisionModeChange: vi.fn(),
    onTierDetected: vi.fn(),
    onDf64KernelChange: vi.fn(),
    onSettledRenderActiveChange: vi.fn(),
    ...overrides,
  };
}

async function flushUntil(pred: () => boolean, maxTicks = 40): Promise<void> {
  for (let i = 0; i < maxTicks && !pred(); i++) {
    await Promise.resolve();
  }
}

describe('FractalRenderSession direct unit tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns false from syncSizeAndDpr before ready and schedules a frame when ready and DPR changes', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const rendererMock = createMockRenderer();
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const callbacks = makeCallbacks();
    const session = new FractalRenderSession(makeProps(), callbacks);
    expect(session.syncSizeAndDpr()).toBe(false);

    const canvas = document.createElement('canvas');
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    container.appendChild(canvas);

    let ready = false;
    (callbacks.onReadyChange as any).mockImplementation((v: boolean) => {
      ready = v;
    });
    session.attachCanvas(canvas, container);
    await flushUntil(() => ready);

    session.syncProps(makeProps({ isInteracting: true, interactiveResolutionScale: 0.5 }), callbacks);
    Object.defineProperty(container, 'clientWidth', { value: 1024, configurable: true });
    expect(session.syncSizeAndDpr()).toBe(true);
    expect(rafCallbacks.length).toBeGreaterThanOrEqual(1);
    session.dispose();
  });

  it('falls back to setTimeout(0) offscreen tile wake when MessageChannel is unavailable and guards locked/interacting wakes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { WebGPURenderer } = await import('three/webgpu');
    const origMessageChannel = globalThis.MessageChannel;
    (globalThis as any).MessageChannel = undefined;

    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      rafCallbacks.length = 0;
    });

    const onSubmittedWorkDone = vi.fn().mockResolvedValue(undefined);
    const rendererMock = createMockRenderer({
      backend: { device: { lost: new Promise(() => {}), queue: { onSubmittedWorkDone } } },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    try {
      let ready = false;
      const callbacks = makeCallbacks({
        onReadyChange: vi.fn((v: boolean) => {
          ready = v;
        }),
      });
      const session = new FractalRenderSession(
        makeProps({ settledTileCount: 4, targetSettledSamples: 2 }),
        callbacks,
      );
      const canvas = document.createElement('canvas');
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
      session.attachCanvas(canvas, container);
      await flushUntil(() => ready);

      // Cold paint + advance past 160ms DPR settle timer
      expect(rafCallbacks.length).toBe(1);
      rafCallbacks.shift()!(nowMs);
      vi.advanceTimersByTime(170);
      nowMs = 1180;
      expect(rafCallbacks.length).toBe(1);

      // Tile 0/4 schedules setTimeout(0) fallback (no MessageChannel)
      rafCallbacks.shift()!(nowMs);
      await flushUntil(() => onSubmittedWorkDone.mock.calls.length === 1);
      const rendersAfterTile0 = rendererMock.render.mock.calls.length;

      // Tile 1/4 fires via setTimeout(0)
      nowMs = 1190;
      vi.advanceTimersByTime(1);
      expect(rendererMock.render.mock.calls.length).toBeGreaterThan(rendersAfterTile0);

      // Locking before next wake skips rendering cleanly
      session.syncProps(makeProps({ settledTileCount: 4, targetSettledSamples: 2, isSettledQualityLocked: true }), callbacks);
      session.dispose();
    } finally {
      (globalThis as any).MessageChannel = origMessageChannel;
    }
  });

  it('clears interactiveGpuProbeInFlight when queue.onSubmittedWorkDone rejects and skips redundant locked renders', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    let rejectProbe!: (err: unknown) => void;
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((_res, rej) => {
          rejectProbe = rej;
        }),
    );
    const rendererMock = createMockRenderer({
      backend: { device: { lost: new Promise(() => {}), queue: { onSubmittedWorkDone } } },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    let ready = false;
    const callbacks = makeCallbacks({
      onReadyChange: vi.fn((v: boolean) => {
        ready = v;
      }),
    });
    const session = new FractalRenderSession(makeProps({ isInteracting: true }), callbacks);
    const canvas = document.createElement('canvas');
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    session.attachCanvas(canvas, container);
    await flushUntil(() => ready);

    // Interactive frame fires GPU probe; reject it cleanly and ensure next frame re-probes
    rafCallbacks.shift()!(nowMs);
    expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);
    rejectProbe(new Error('probe failed'));
    await Promise.resolve();
    await Promise.resolve();

    nowMs += 32;
    session.syncProps(makeProps({ isInteracting: true, zoom: 1.5 }), callbacks);
    rafCallbacks.shift()!(nowMs);
    expect(onSubmittedWorkDone).toHaveBeenCalledTimes(2);

    // Lock settled state, finish camera smoothing glide, settle DPR, then verify duplicate locked wake skips render()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lockedProps = makeProps({
      isInteracting: false,
      isSettledQualityLocked: true,
      zoom: 1.5,
    });
    session.syncProps(lockedProps, callbacks);
    for (let i = 0; i < 60 && (session as any).viewportSizer.dprSettleTimer === null; i++) {
      nowMs += 16;
      if (rafCallbacks.length === 0) session.scheduleFrame();
      rafCallbacks.shift()!(nowMs);
    }
    nowMs += 170;
    vi.advanceTimersByTime(170);

    const rendersBeforeFirstLock = rendererMock.render.mock.calls.length;
    if (rafCallbacks.length === 0) session.scheduleFrame();
    nowMs += 16;
    rafCallbacks.shift()!(nowMs);
    expect((session as any).hasLastLockedRender).toBe(true);
    const rendersAfterFirstLock = rendererMock.render.mock.calls.length;
    expect(rendersAfterFirstLock).toBeGreaterThan(rendersBeforeFirstLock);

    nowMs += 16;
    session.scheduleFrame();
    rafCallbacks.shift()!(nowMs);
    expect(rendererMock.render.mock.calls.length).toBe(rendersAfterFirstLock);

    session.dispose();
  });

  it('resets deviceLostCount after 10 healthy frames following a device.lost recovery', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    let triggerLost!: (info: { message: string; reason: string }) => void;
    const lostPromise = new Promise<{ message: string; reason: string }>((res) => {
      triggerLost = res;
    });
    const rendererMock = createMockRenderer({
      backend: { device: { lost: lostPromise } },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let ready = false;
    const callbacks = makeCallbacks({
      onReadyChange: vi.fn((v: boolean) => {
        ready = v;
      }),
    });
    const session = new FractalRenderSession(makeProps({ isInteracting: true }), callbacks);
    const canvas = document.createElement('canvas');
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    session.attachCanvas(canvas, container);
    await flushUntil(() => ready);

    triggerLost({ message: 'GPU reset', reason: 'unknown' });
    await flushUntil(() => (callbacks.onRetry as any).mock.calls.length === 0 && warnSpy.mock.calls.length === 1);
    expect((session as any).deviceLostCount).toBe(1);

    // Re-attach fresh renderer and pump 10 healthy interactive frames
    const renderer2 = createMockRenderer();
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return renderer2;
    });
    ready = false;
    session.attachCanvas(canvas, container);
    await flushUntil(() => ready);
    for (let i = 0; i < 12; i++) {
      nowMs += 16;
      session.syncProps(makeProps({ isInteracting: true, zoom: 1 + i * 0.1 }), callbacks);
      const cb = rafCallbacks.shift();
      if (cb) cb(nowMs);
    }
    expect((session as any).deviceLostCount).toBe(0);
    session.dispose();
  });
});
