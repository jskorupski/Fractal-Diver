/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { StrictMode } from 'react';
import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import FractalCanvas from './FractalCanvas';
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

// Mock WebGPURenderer, NodeMaterial, and RenderTarget via shared test helper
vi.mock('three/webgpu', async () => {
  const { createThreeWebGpuMock } = await import('../test/threeWebGpuMock');
  return createThreeWebGpuMock({
    createRenderer: () => createMockRenderer(),
  });
});

// Mock TSL via shared test helper
vi.mock('three/tsl', async () => {
  const { createThreeTslMock } = await import('../test/threeWebGpuMock');
  return createThreeTslMock();
});

describe('FractalCanvas Component', () => {
  const defaultProps = {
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
    onTouchStart: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchEnd: vi.fn(),
    onMouseDown: vi.fn(),
    onMouseMove: vi.fn(),
    onMouseUp: vi.fn(),
    onMouseLeave: vi.fn(),
  };

  it('renders the canvas element, sets sRGB/ACES parity, and stops internal 60Hz Three animation', async () => {
    const rendererMock = createMockRenderer();
    const { WebGPURenderer } = await import('three/webgpu');
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    const { unmount } = render(<FractalCanvas {...defaultProps} />);
    await act(async () => {
      await Promise.resolve();
    });

    const canvas = document.querySelector('canvas');
    expect(canvas).toBeInTheDocument();
    expect(rendererMock.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(rendererMock.toneMapping).toBe(THREE.NoToneMapping);
    expect(rendererMock._animation.stop).toHaveBeenCalledTimes(1);

    unmount();
    expect(rendererMock.dispose).toHaveBeenCalledTimes(1);
  });

  it('shows initialization message initially and hides it after init resolves', async () => {
    let resolveInit: (val: any) => void;
    const initPromise = new Promise((resolve) => {
      resolveInit = resolve;
    });

    const { WebGPURenderer } = await import('three/webgpu');
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return createMockRenderer({ init: () => initPromise });
    });

    await act(async () => {
      render(<FractalCanvas {...defaultProps} />);
    });

    expect(screen.getByText(/INITIALIZING WEBGPU/i)).toBeInTheDocument();

    await act(async () => {
      resolveInit!(undefined);
      await Promise.resolve();
    });

    expect(screen.queryByText(/INITIALIZING WEBGPU/i)).not.toBeInTheDocument();
  });

  it('fails fast without retrying on permanent WebGPU adapter errors, notifies onWebGpuUnavailableChange, and renders non-pulsing alert with Reload button', async () => {
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    Object.defineProperty(navigator, 'gpu', { value: {}, configurable: true });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onWebGpuUnavailableChange = vi.fn();
    const { WebGPURenderer } = await import('three/webgpu');
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return createMockRenderer({
        init: () => Promise.reject(new Error('THREE.WebGPUBackend: Unable to create WebGPU adapter.')),
      });
    });

    try {
      render(
        <FractalCanvas
          {...defaultProps}
          onWebGpuUnavailableChange={onWebGpuUnavailableChange}
        />,
      );
      await act(async () => {
        await Promise.resolve();
      });

      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/WEBGPU IS NOT AVAILABLE/i);
      expect(alert.className).not.toContain('animate-pulse');
      expect(screen.getByRole('button', { name: /Reload Page/i })).toBeInTheDocument();
      expect(onWebGpuUnavailableChange).toHaveBeenCalledWith(true);
    } finally {
      consoleErrorSpy.mockRestore();
      if (origGpu) Object.defineProperty(navigator, 'gpu', origGpu);
      else delete (navigator as any).gpu;
    }
  });

  it('handles WebGPU device loss and ignores intentional destroyed reasons on unmount', async () => {
    vi.useFakeTimers();
    let resolveDeviceLost: (val: any) => void;
    const deviceLostPromise = new Promise((resolve) => {
      resolveDeviceLost = resolve;
    });

    const { WebGPURenderer } = await import('three/webgpu');
    (WebGPURenderer as any)
      .mockImplementationOnce(function () {
        return createMockRenderer({
          backend: { device: { lost: deviceLostPromise } },
        });
      })
      .mockImplementation(function () {
        return createMockRenderer();
      });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { unmount } = render(<FractalCanvas {...defaultProps} />);
    await act(async () => {
      await Promise.resolve();
    });

    const canvasBeforeLoss = document.querySelector('canvas');
    expect(canvasBeforeLoss).not.toBeNull();

    await act(async () => {
      resolveDeviceLost!({ message: 'GPU crashed', reason: 'unknown' });
      await Promise.resolve();
    });

    expect(screen.getByText(/WEBGPU DEVICE LOST/i)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    expect(screen.queryByText(/WEBGPU DEVICE LOST/i)).not.toBeInTheDocument();
    expect(document.querySelector('canvas')).not.toBe(canvasBeforeLoss);

    unmount();
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it('retries on init failure, measures containerRef on resize, and drives demand RAF smoothing + slow frames', async () => {
    vi.useFakeTimers();
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    Object.defineProperty(navigator, 'gpu', { value: {}, configurable: true });
    const { WebGPURenderer } = await import('three/webgpu');
    const { uniform } = await import('three/tsl');

    const rendererMock = createMockRenderer();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    (WebGPURenderer as any)
      .mockImplementationOnce(function () {
        return createMockRenderer({
          init: () => Promise.reject(new Error('Transient WebGPU init error')),
        });
      })
      .mockImplementation(function () {
        return rendererMock;
      });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
    const onFrameTime = vi.fn();
    const { rerender, unmount } = render(
      <FractalCanvas {...defaultProps} onFrameTime={onFrameTime} />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/WEBGPU INITIALIZATION FAILED/i)).toBeInTheDocument();

    // Advance 3000ms to trigger retry, which succeeds
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });

    const canvasEl = document.querySelector('canvas')!;
    const containerEl = canvasEl.parentElement!;
    Object.defineProperty(canvasEl, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(canvasEl, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(containerEl, 'clientWidth', { value: 1440, configurable: true });
    Object.defineProperty(containerEl, 'clientHeight', { value: 900, configurable: true });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(rendererMock.setSize).toHaveBeenLastCalledWith(1440, 900, false);
    const resolutionUniforms = (uniform as any).mock.results
      .map((r: any) => r.value)
      .filter((u: any) => u?.value?.isVector2);
    // uniformResolution is created first before uniformJitter in FractalCanvas's uniforms object
    const resolutionUniform = resolutionUniforms[resolutionUniforms.length - 2];
    expect(resolutionUniform.value.x).toBe(1440);
    expect(resolutionUniform.value.y).toBe(900);

    // Move camera targets so smoothing branches (lerp/slerp) execute during RAF
    rerender(
      <FractalCanvas
        {...defaultProps}
        zoom={2.5}
        offset={new THREE.Vector3(1, -1, 0.5)}
        rotation={new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.1))}
        slicerEnabled={true}
        isInteracting={true}
        onFrameTime={onFrameTime}
      />,
    );

    // Execute queued RAF at t=1000ms (wake delta = 1/60s), then consecutive slow frames at t=1016ms (+16ms), t=1766ms (+750ms), t=5266ms (+3.5s -> clamped 1.0s)
    const runNextRaf = (ts: number) => {
      const next = rafCallbacks.shift();
      expect(next).toBeDefined();
      act(() => {
        next!.cb(ts);
      });
    };

    runNextRaf(1000);
    runNextRaf(1016);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      0.016,
      true,
      expect.objectContaining({ mode: 'interactive', completedAccumulation: false }),
    );

    runNextRaf(1766);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      0.75,
      true,
      expect.objectContaining({ mode: 'interactive', completedAccumulation: false }),
    );

    // Verify clamped 1.0s slow frame reporting when still smoothing/non-locked
    rerender(
      <FractalCanvas
        {...defaultProps}
        zoom={2.5}
        offset={new THREE.Vector3(1, -1, 0.5)}
        rotation={new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.1))}
        isInteracting={false}
        isSettledQualityLocked={false}
        onFrameTime={onFrameTime}
      />,
    );
    runNextRaf(5266);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      1.0,
      false,
      expect.objectContaining({ mode: 'interactive', completedAccumulation: false }),
    );

    // Now lock settled quality and converge camera to exact target -> 0 subsequent RAFs scheduled!
    rerender(
      <FractalCanvas
        {...defaultProps}
        zoom={2.5}
        offset={new THREE.Vector3(1, -1, 0.5)}
        rotation={new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.1))}
        isInteracting={false}
        isSettledQualityLocked={true}
        onFrameTime={onFrameTime}
      />,
    );
    // Snap smoothing to converged target by running one final tick with large dt (1.0s) or advancing until rafCallbacks empties
    while (rafCallbacks.length > 0) {
      const lastTs = 6266;
      runNextRaf(lastTs + 2000);
    }
    expect(rafCallbacks.length).toBe(0);

    // 30s idle gap followed by unlock wakes with clean nominal 1/60s delta (not 1.0s poison!)
    rerender(
      <FractalCanvas
        {...defaultProps}
        zoom={2.6}
        offset={new THREE.Vector3(1, -1, 0.5)}
        rotation={new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.1))}
        isInteracting={true}
        isSettledQualityLocked={false}
        onFrameTime={onFrameTime}
      />,
    );
    expect(rafCallbacks.length).toBe(1);
    runNextRaf(38266);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      1 / 60,
      true,
      expect.objectContaining({ mode: 'interactive', completedAccumulation: false }),
    );

    // Even when locked, a resize (setSize clears swapchain) schedules exactly one repaint frame
    rerender(
      <FractalCanvas
        {...defaultProps}
        zoom={2.6}
        offset={new THREE.Vector3(1, -1, 0.5)}
        rotation={new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.1))}
        isInteracting={false}
        isSettledQualityLocked={true}
        onFrameTime={onFrameTime}
      />,
    );
    while (rafCallbacks.length > 0) {
      runNextRaf(42000);
    }
    expect(rafCallbacks.length).toBe(0);

    Object.defineProperty(containerEl, 'clientWidth', { value: 1280, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(rafCallbacks.length).toBe(1);
    const rendersBeforeResizePaint = rendererMock.render.mock.calls.length;
    runNextRaf(43000);
    expect(rendererMock.render.mock.calls.length).toBe(rendersBeforeResizePaint + 1);
    expect(rafCallbacks.length).toBe(0);

    unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      consoleErrorSpy.mockRestore();
      if (origGpu) Object.defineProperty(navigator, 'gpu', origGpu);
      else delete (navigator as any).gpu;
      vi.useRealTimers();
    }
  });

  it('progressively switches DPR between interactive (1.5x) and settled (2.25x) on high-DPI mobile viewports', async () => {
    vi.useFakeTimers();
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

    Object.defineProperty(window, 'devicePixelRatio', { value: 3.5, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 412, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 915, configurable: true });

    try {
      const { WebGPURenderer } = await import('three/webgpu');
      const rendererMock = createMockRenderer();
      (WebGPURenderer as any).mockImplementation(function () {
        return rendererMock;
      });

      const { rerender, unmount } = render(<FractalCanvas {...defaultProps} isInteracting={false} />);
      await act(async () => {
        await Promise.resolve();
      });

      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(2.25);
      expect(rendererMock.setSize).toHaveBeenLastCalledWith(412, 915, false);

      // Start interacting: drops DPR to interactive 1.5x immediately
      rerender(<FractalCanvas {...defaultProps} isInteracting={true} />);
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.5);

      // End interacting: stays at 1.5x for 150ms debounce while camera momentum settles
      rerender(<FractalCanvas {...defaultProps} isInteracting={false} />);
      act(() => {
        vi.advanceTimersByTime(50);
      });
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.5);

      // After 150ms idle settle, schedules the settled 2.25x swapchain resize for Sample 0's rAF blit
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
      // Swapchain resize is deferred until Sample 0 renders so the canvas does not blank out mid-transition
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.5);

      await act(async () => {
        vi.advanceTimersByTime(25);
      });
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(2.25);

      unmount();
    } finally {
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      vi.useRealTimers();
    }
  });

  it('reconfigures DPR when interactiveResolutionScale drops and fires onDprChange', async () => {
    vi.useFakeTimers();
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

    Object.defineProperty(window, 'devicePixelRatio', { value: 3.5, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 412, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 915, configurable: true });

    try {
      const { WebGPURenderer } = await import('three/webgpu');
      const rendererMock = createMockRenderer();
      (WebGPURenderer as any).mockImplementation(function () {
        return rendererMock;
      });

      const onDprChange = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          isInteracting={true}
          interactiveResolutionScale={1.0}
          onDprChange={onDprChange}
        />,
      );

      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(25);
      });

      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.5);
      expect(onDprChange).toHaveBeenLastCalledWith(1.5);

      rerender(
        <FractalCanvas
          {...defaultProps}
          isInteracting={true}
          interactiveResolutionScale={0.85}
          onDprChange={onDprChange}
        />,
      );
      expect(onDprChange).toHaveBeenLastCalledWith(1.25);
      await act(async () => {
        vi.advanceTimersByTime(25);
      });
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.25);

      rerender(
        <FractalCanvas
          {...defaultProps}
          isInteracting={true}
          interactiveResolutionScale={0.67}
          onDprChange={onDprChange}
        />,
      );
      expect(onDprChange).toHaveBeenLastCalledWith(1.0);
      await act(async () => {
        vi.advanceTimersByTime(25);
      });
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.0);

      unmount();
    } finally {
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      vi.useRealTimers();
    }
  });

  it('pre-warms compileAsync, accumulates scissor-tiled slices, fires onAccumulationInvalidated on resize, and disposes RTs, renderer, materials, and placeholderTex in order', async () => {
    const { WebGPURenderer, RenderTarget, NodeMaterial } = await import('three/webgpu');
    const callOrder: string[] = [];
    const origPlaceholderDispose = THREE.DataTexture.prototype.dispose;
    const placeholderDisposeSpy = vi
      .spyOn(THREE.DataTexture.prototype, 'dispose')
      .mockImplementation(function (this: any) {
        callOrder.push('placeholderTex.dispose');
        return origPlaceholderDispose.call(this);
      });
    const origMatImpl = (NodeMaterial as any).getMockImplementation();
    const createdMats: any[] = [];
    (NodeMaterial as any).mockImplementation(function () {
      const mat = {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(() => callOrder.push('mat.dispose')),
      };
      createdMats.push(mat);
      return mat;
    });
    const compileAsync = vi.fn().mockResolvedValue(undefined);
    let currentTarget: any = null;
    const offscreenScissorTests: boolean[] = [];
    const rendererMock = createMockRenderer({
      hasFeature: vi.fn((f: string) => f === 'float32-filterable'),
      compileAsync,
      setRenderTarget: vi.fn((rt: unknown) => {
        currentTarget = rt ?? null;
      }),
      render: vi.fn(() => {
        if (currentTarget) {
          offscreenScissorTests.push(Boolean(currentTarget.scissorTest));
        }
      }),
      dispose: vi.fn(() => callOrder.push('renderer.dispose')),
      backend: {
        device: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: false },
          lost: new Promise(() => {}),
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const createdRTs: any[] = [];
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      const rt = {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(function (this: any, nw: number, nh: number) {
          this.width = nw;
          this.height = nh;
        }),
        dispose: vi.fn(() => callOrder.push('rt.dispose')),
      };
      createdRTs.push(rt);
      return rt;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    const settleTimeRef = { current: 0 };
    const onFrameTime = vi.fn();
    const onTierDetected = vi.fn();
    const onAccumulationInvalidated = vi.fn();

    const { rerender, unmount } = render(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -4]}
        focusDist={4}
        settledTileCount={2}
        targetSettledSamples={2}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
        onTierDetected={onTierDetected}
        onAccumulationInvalidated={onAccumulationInvalidated}
      />,
    );

    await act(async () => {
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }
    });

    expect(onTierDetected).toHaveBeenCalledWith(expect.objectContaining({ id: 'desktop-high' }));
    expect(compileAsync).toHaveBeenCalledTimes(3);
    expect(createdRTs.length).toBe(2);
    expect(createdRTs[0].options.type).toBe(THREE.FloatType);
    expect(rendererMock.initRenderTarget).toHaveBeenCalledTimes(2);

    const runNextRaf = (ts: number) => {
      const next = rafCallbacks.shift();
      expect(next).toBeDefined();
      act(() => {
        next!.cb(ts);
      });
    };

    // Frame 0: immediate screenDirty interactive paint -> zero blackout flash before tiling
    runNextRaf(100);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({ mode: 'interactive', completedAccumulation: false }),
    );

    // Slice (sample 0, tile 0 of 2): renders offscreen scissor band without blitting to screen
    runNextRaf(120);
    expect(offscreenScissorTests).toEqual([true]);
    expect(createdRTs[0].scissorTest).toBe(false);
    expect(settleTimeRef.current).toBeCloseTo(0.25);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({
        mode: 'settled-slice',
        completedAccumulation: false,
        tileIndex: 0,
        tileCount: 2,
        sampleIndex: 0,
        targetSamples: 2,
      }),
    );

    // Slice (sample 0, tile 1 of 2): finishes sample 0 and blits to screen
    runNextRaf(140);
    expect(settleTimeRef.current).toBeCloseTo(0.5);

    // Sample 1 tiles 0 & 1 -> completes accumulation at settleTimeRef.current === 1.0
    runNextRaf(160);
    expect(settleTimeRef.current).toBeCloseTo(0.75);
    runNextRaf(180);
    expect(settleTimeRef.current).toBe(1.0);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({
        mode: 'settled-slice',
        completedAccumulation: true,
        tileIndex: 1,
        tileCount: 2,
        sampleIndex: 1,
        targetSamples: 2,
      }),
    );

    // Lock settled quality and trigger real physical resize -> onAccumulationInvalidated fires
    rerender(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -4]}
        focusDist={4}
        settledTileCount={2}
        targetSettledSamples={2}
        isSettledQualityLocked={true}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
        onTierDetected={onTierDetected}
        onAccumulationInvalidated={onAccumulationInvalidated}
      />,
    );

    const containerEl = document.querySelector('canvas')!.parentElement!;
    Object.defineProperty(containerEl, 'clientWidth', { value: 960, configurable: true });
    Object.defineProperty(containerEl, 'clientHeight', { value: 540, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(onAccumulationInvalidated).toHaveBeenCalledTimes(1);
    expect(createdRTs[0].setSize).toHaveBeenCalledWith(960, 540);

    try {
      unmount();
      expect(createdMats.length).toBeGreaterThanOrEqual(3);
      for (const m of createdMats) {
        expect(m.dispose).toHaveBeenCalled();
      }
      const rtDisposeIdx = callOrder.indexOf('rt.dispose');
      const rendererDisposeIdx = callOrder.indexOf('renderer.dispose');
      const matDisposeIdx = callOrder.indexOf('mat.dispose');
      const placeholderDisposeIdx = callOrder.indexOf('placeholderTex.dispose');
      expect(rtDisposeIdx).toBeGreaterThanOrEqual(0);
      expect(rtDisposeIdx).toBeLessThan(rendererDisposeIdx);
      expect(matDisposeIdx).toBeGreaterThan(rendererDisposeIdx);
      expect(placeholderDisposeIdx).toBeGreaterThan(rendererDisposeIdx);
    } finally {
      if (origMatImpl) {
        (NodeMaterial as any).mockImplementation(origMatImpl);
      }
      placeholderDisposeSpy.mockRestore();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('waits for async Three.js 0.187 Renderer.dispose() on unmount while init is pending before disposing materials', async () => {
    const { WebGPURenderer, NodeMaterial } = await import('three/webgpu');
    const order: string[] = [];
    let resolveR1Init!: () => void;
    let resolveR1Dispose!: () => void;

    const origMatImpl = (NodeMaterial as any).getMockImplementation();
    (NodeMaterial as any).mockImplementation(function () {
      return {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(() => order.push('mat.dispose')),
      };
    });

    (WebGPURenderer as any).mockImplementationOnce(function () {
      return createMockRenderer({
        init: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolveR1Init = resolve;
            }),
        ),
        dispose: vi.fn(() => {
          order.push('r1.dispose:start');
          return new Promise<void>((resolve) => {
            resolveR1Dispose = () => {
              order.push('r1.dispose:end');
              resolve();
            };
          });
        }),
      });
    });

    try {
      const { unmount } = render(<FractalCanvas {...defaultProps} />);
      unmount();

      const flush = async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      };
      resolveR1Init();
      await act(flush);
      expect(order).toContain('r1.dispose:start');
      expect(order).not.toContain('mat.dispose');

      resolveR1Dispose();
      await act(flush);
      expect(order.indexOf('r1.dispose:end')).toBeLessThan(order.indexOf('mat.dispose'));
    } finally {
      if (origMatImpl) {
        (NodeMaterial as any).mockImplementation(origMatImpl);
      }
    }
  });

  it('serializes React StrictMode remount across async Three.js 0.187 Renderer.dispose() without disposing live remounted materials', async () => {
    const { WebGPURenderer, NodeMaterial } = await import('three/webgpu');
    const order: string[] = [];
    let resolveR1Init!: () => void;
    let resolveR1Dispose!: () => void;
    let resolveR2Dispose!: () => void;
    let r2InitCalled = false;

    const origMatImpl = (NodeMaterial as any).getMockImplementation();
    (NodeMaterial as any).mockImplementation(function () {
      return {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(() => order.push('mat.dispose')),
      };
    });

    (WebGPURenderer as any)
      .mockImplementationOnce(function () {
        return createMockRenderer({
          init: vi.fn(
            () =>
              new Promise<void>((resolve) => {
                resolveR1Init = resolve;
              }),
          ),
          dispose: vi.fn(() => {
            order.push('r1.dispose:start');
            return new Promise<void>((resolve) => {
              resolveR1Dispose = () => {
                order.push('r1.dispose:end');
                resolve();
              };
            });
          }),
        });
      })
      .mockImplementationOnce(function () {
        return createMockRenderer({
          init: vi.fn(() => {
            r2InitCalled = true;
            order.push('r2.init');
            return Promise.resolve();
          }),
          dispose: vi.fn(() => {
            order.push('r2.dispose:start');
            return new Promise<void>((resolve) => {
              resolveR2Dispose = () => {
                order.push('r2.dispose:end');
                resolve();
              };
            });
          }),
        });
      });

    try {
      const { unmount } = render(
        <StrictMode>
          <FractalCanvas {...defaultProps} />
        </StrictMode>,
      );

      // StrictMode unmounted & remounted on the same FractalRenderSession while r1.init is pending
      expect(r2InitCalled).toBe(false);
      expect(order).not.toContain('mat.dispose');

      const flush = async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      };
      resolveR1Init();
      await act(flush);
      expect(order).toContain('r1.dispose:start');
      expect(r2InitCalled).toBe(false);
      expect(order).not.toContain('mat.dispose');

      resolveR1Dispose();
      await act(flush);
      expect(r2InitCalled).toBe(true);
      expect(order.indexOf('r1.dispose:end')).toBeLessThan(order.indexOf('r2.init'));
      // Crucial: remount canceled deferred pipelineManager.dispose() so live r2 materials stayed intact
      expect(order).not.toContain('mat.dispose');

      unmount();
      await act(flush);
      expect(order).toContain('r2.dispose:start');
      expect(order).not.toContain('mat.dispose');

      resolveR2Dispose();
      await act(flush);
      expect(order.indexOf('r2.dispose:end')).toBeLessThan(order.indexOf('mat.dispose'));
    } finally {
      if (origMatImpl) {
        (NodeMaterial as any).mockImplementation(origMatImpl);
      }
    }
  });

  it('pre-warms screen passes against null target, keeps warmRT bound until compileAsync resolves, gates df64 until compiled, guards post-unmount finally, and keeps sampleIdx monotonic when K increases', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const tsl = await import('three/tsl');
    const compileSnapshots: Array<{ target: unknown; depth: unknown; tone: unknown }> = [];
    const renderedPrecisionModes: number[] = [];
    let currentTarget: unknown = null;
    const pendingResolvers: Array<() => void> = [];

    (tsl.uniform as any).mockClear();
    const rendererMock = createMockRenderer({
      depth: false,
      setRenderTarget: vi.fn((rt: unknown) => {
        currentTarget = rt;
      }),
      render: vi.fn(() => {
        renderedPrecisionModes.push((tsl.uniform as any).mock.results[9]?.value?.value);
      }),
      compileAsync: vi.fn(() => {
        compileSnapshots.push({
          target: currentTarget,
          depth: rendererMock.depth,
          tone: rendererMock.toneMapping,
        });
        return new Promise<void>((resolve) => {
          pendingResolvers.push(resolve);
        });
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const createdRTs: any[] = [];
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      const rt = {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
      createdRTs.push(rt);
      return rt;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    vi.useFakeTimers();
    try {
      const settleTimeRef = { current: 0 };
      const onFrameTime = vi.fn();

    const { rerender, unmount } = render(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -4]}
        focusDist={4}
        settledTileCount={1}
        targetSettledSamples={10}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
      />,
    );

    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };

    // Resolve startup compileAsync #1 (interactiveF32), #2 (accumF32), #3 (blit)
    await act(flushMicrotasks);
    expect(compileSnapshots.length).toBe(1);
    expect(compileSnapshots[0]).toEqual({
      target: null,
      depth: false,
      tone: THREE.NoToneMapping,
    });

    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(compileSnapshots.length).toBe(2);
    expect(compileSnapshots[1]).toEqual({
      target: createdRTs[0],
      depth: false,
      tone: THREE.NoToneMapping,
    });

    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(compileSnapshots.length).toBe(3);
    expect(compileSnapshots[2]).toEqual({
      target: null,
      depth: false,
      tone: THREE.NoToneMapping,
    });

    // Resolve #3 (blit) -> triggers finishReady() WITHOUT eagerly compiling df64 at 1x boot
    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(compileSnapshots.length).toBe(3);
    expect(pendingResolvers.length).toBe(0);

    const runNextRaf = (ts: number) => {
      const next = rafCallbacks.shift();
      expect(next).toBeDefined();
      act(() => {
        next!.cb(ts);
      });
    };

    // Frame 0 interactive paint + 5 settled samples (sampleIndexRef advances to 5) at 1x still keeps compileSnapshots = 3
    runNextRaf(100);
    for (let s = 0; s < 5; s++) {
      runNextRaf(120 + s * 20);
    }
    expect(compileSnapshots.length).toBe(3);

    // Increasing K to 8 mid-accumulation must clamp effectiveTargetSamples >= sampleIndex + 1 (no backwards sampleIdx)
    rerender(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -4]}
        focusDist={4}
        settledTileCount={8}
        targetSettledSamples={10}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
      />,
    );
    runNextRaf(250);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({
        mode: 'settled-slice',
        sampleIndex: 5,
        targetSamples: 6,
        tileCount: 8,
      }),
    );
    expect(compileSnapshots.length).toBe(3);

    // Zooming toward df64 threshold (focusDist=0.01 -> zoom >= 200 after smoothing step) triggers deferred df64 pre-warm
    // Frame 1 wakes from settled pass with nominal 1/60s dt (no stale gap jump); Frame 2 advances smoothly past 200x
    rerender(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -0.01]}
        focusDist={0.01}
        settledTileCount={8}
        targetSettledSamples={10}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
      />,
    );
    runNextRaf(750);
    runNextRaf(1250);
    await act(flushMicrotasks);
    expect(compileSnapshots.length).toBe(4);
    expect(compileSnapshots[3]).toEqual({
      target: null,
      depth: false,
      tone: THREE.NoToneMapping,
    });
    expect(currentTarget).toBeNull();
    expect(rendererMock.depth).toBe(false);

    // Jumping > 2400x (focusDist=0.001 -> zoom=5000) while pInteractive/pAccum are still unresolved must render f32 preview without spinning RAFs or locking
    rerender(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -0.001]}
        focusDist={0.001}
        settledTileCount={8}
        targetSettledSamples={10}
        settleTimeRef={settleTimeRef}
        onFrameTime={onFrameTime}
      />,
    );
    runNextRaf(2250);
    runNextRaf(2270);
    expect(renderedPrecisionModes[renderedPrecisionModes.length - 1]).toBe(0);
    expect(settleTimeRef.current).toBe(0);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({
        mode: 'interactive',
        completedAccumulation: false,
      }),
    );
    expect(rafCallbacks.length).toBe(0);
    expect(compileSnapshots.length).toBe(4);
    await act(async () => {
      vi.advanceTimersByTime(160);
      await flushMicrotasks();
    });

    // Resolve #4 -> starts background df64 #5 (accumDf64) against isolated 1x1 warmRT and keeps warmRT bound until #5 resolves
    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(compileSnapshots.length).toBe(5);
    expect(createdRTs.length).toBe(3);
    expect(createdRTs[2].width).toBe(1);
    expect(createdRTs[2].height).toBe(1);
    expect(compileSnapshots[4]).toEqual({
      target: createdRTs[2],
      depth: false,
      tone: THREE.NoToneMapping,
    });
    expect(createdRTs[2].dispose).not.toHaveBeenCalled();
    expect(currentTarget).toBe(createdRTs[2]);
    expect(rendererMock.depth).toBe(false);
    expect(rendererMock.toneMapping).toBe(THREE.NoToneMapping);

    // While pAccum (#5) is still pending at settled DPR, mustWaitForPrecision pauses safely on f32 preview without spinning RAFs
    runNextRaf(2450);
    expect(renderedPrecisionModes[renderedPrecisionModes.length - 1]).toBe(0);
    expect(rafCallbacks.length).toBe(0);

    // Resolve #5 -> resets render target to null, keeps reusable 1x1 warmRT for future warmups, wakes loop, and accumulates cleanly in df64 (1)
    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(currentTarget).toBeNull();
    expect(createdRTs[2].dispose).not.toHaveBeenCalled();
    expect(rafCallbacks.length).toBe(1);
    runNextRaf(2470);
    expect(renderedPrecisionModes[renderedPrecisionModes.length - 1]).toBe(1);
    runNextRaf(2490);
    expect(renderedPrecisionModes[renderedPrecisionModes.length - 1]).toBe(1);
    expect(onFrameTime).toHaveBeenLastCalledWith(
      expect.any(Number),
      false,
      expect.objectContaining({
        mode: 'settled-slice',
      }),
    );

    unmount();
    expect(createdRTs[2].dispose).toHaveBeenCalledTimes(1);

    // Verify unmount mid-compileAsync never mutates renderer in finally
    compileSnapshots.length = 0;
    pendingResolvers.length = 0;
    const setRenderTargetCallsBeforeUnmount: number[] = [];
    const midUnmountMock = createMockRenderer({
      depth: false,
      compileAsync: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            pendingResolvers.push(resolve);
          }),
      ),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return midUnmountMock;
    });

    const secondMount = render(<FractalCanvas {...defaultProps} />);
    await act(flushMicrotasks);
    expect(pendingResolvers.length).toBe(1);

    // Advance into compileAsync #2 (which sets depth=false, toneMapping=NoToneMapping)
    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });
    expect(pendingResolvers.length).toBe(1);
    setRenderTargetCallsBeforeUnmount.push(midUnmountMock.setRenderTarget.mock.calls.length);
    const depthBeforeUnmount = midUnmountMock.depth;
    const toneBeforeUnmount = midUnmountMock.toneMapping;

    secondMount.unmount();

    await act(async () => {
      pendingResolvers.shift()!();
      await flushMicrotasks();
    });

    // Post-unmount finally must NOT reset renderer state or call setRenderTarget
    expect(midUnmountMock.setRenderTarget.mock.calls.length).toBe(
      setRenderTargetCallsBeforeUnmount[0],
    );
      expect(midUnmountMock.depth).toBe(depthBeforeUnmount);
      expect(midUnmountMock.toneMapping).toBe(toneBeforeUnmount);
    } finally {
      vi.useRealTimers();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('pre-seeds df64 Slice 0 tiling (K=32 at 1e6x on mobile-high), caps df64 samples, uses interactiveF32 preview for screenDirty, and caps interactive df64 DPR budget', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const rendererMock = createMockRenderer();
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    vi.useFakeTimers();
    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const onFrameTime = vi.fn();
      const onDprChange = vi.fn();
      const settleTimeRef = { current: 0 };

      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={true}
          settledTileCount={1}
          targetSettledSamples={10}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      // Interactive df64 SPLIT on 1440x900 mobile-high uses 320k budget -> 0.375x DPR
      expect(onDprChange).toHaveBeenLastCalledWith(0.375);

      // Release interaction and allow 150ms DPR settle debounce to step back up to 1.0x
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={false}
          settledTileCount={1}
          targetSettledSamples={10}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(160);
        await Promise.resolve();
      });
      expect(onDprChange).toHaveBeenLastCalledWith(1);

      // Drain screenDirty interactive paint + settled Slice 0
      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };
      runNextRaf(100);
      runNextRaf(120);

      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          tileIndex: 0,
          tileCount: 32,
          targetSamples: 2,
        }),
      );

      unmount();
    } finally {
      vi.useRealTimers();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
    }
  });

  it('re-seeds macro f32 approach on cross-fractal switch from deep zoom without rendering target fractal in df64', async () => {
    const { WebGPURenderer, NodeMaterial } = await import('three/webgpu');
    const tsl = await import('three/tsl');
    const createdMats: any[] = [];
    (NodeMaterial as any).mockImplementation(function () {
      const mat = {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(),
      };
      createdMats.push(mat);
      return mat;
    });

    (tsl.uniform as any).mockClear();
    const renderEvents: Array<{
      type: number;
      precisionMode: number;
      worldScale: number;
      materialIndex: number;
    }> = [];

    const rendererMock = createMockRenderer({
      render: vi.fn((scene: any) => {
        const uResults = (tsl.uniform as any).mock.results;
        const mesh = scene?.children?.[0];
        renderEvents.push({
          type: uResults[1]?.value?.value,
          worldScale: uResults[5]?.value?.value,
          precisionMode: uResults[9]?.value?.value,
          materialIndex: createdMats.indexOf(mesh?.material),
        });
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          fractalType={0}
          cameraPosition={[0, 0, -5e-8]}
          focusDist={5e-8}
          isInteracting={false}
          settleTimeRef={settleTimeRef}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0 screenDirty F32 preview + Frame 1 df64 Slice 0 on fractal 0
      runNextRaf(100);
      runNextRaf(120);
      expect(renderEvents.some((e) => e.type === 0 && e.precisionMode === 1)).toBe(true);

      const beforeSwitchCount = renderEvents.length;
      rerender(
        <FractalCanvas
          {...defaultProps}
          fractalType={1}
          cameraPosition={[0, 0, -5]}
          focusDist={5}
          isInteracting={false}
          settleTimeRef={settleTimeRef}
        />,
      );

      runNextRaf(140);
      runNextRaf(160);
      const afterSwitch = renderEvents.slice(beforeSwitchCount);
      expect(afterSwitch.length).toBeGreaterThanOrEqual(2);
      // Every rendered frame after switching to fractal 1 must use fractal 1's own f32 interactiveMat (index 5 after fractal 0's 0..3 + blitMat 4) at macro scale
      for (const ev of afterSwitch) {
        expect(ev.type).toBe(1);
        expect(ev.precisionMode).toBe(0);
        expect(ev.materialIndex).toBe(5);
        expect(ev.worldScale).toBeGreaterThan(0.5);
      }

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('defers settled canvas resize until Sample 0 blits, repaints atomically on re-interaction, and never uses f32 preview at deep zoom', async () => {
    const { WebGPURenderer, NodeMaterial, RenderTarget } = await import('three/webgpu');
    const createdMats: any[] = [];
    (NodeMaterial as any).mockImplementation(function () {
      const mat = {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(),
      };
      createdMats.push(mat);
      return mat;
    });

    const events: string[] = [];
    const renderedMatIndices: number[] = [];
    const rendererMock = createMockRenderer({
      setPixelRatio: vi.fn((dpr: number) => {
        events.push(`setPixelRatio:${dpr}`);
      }),
      setSize: vi.fn((w: number, h: number) => {
        events.push(`setSize:${w}x${h}`);
      }),
      render: vi.fn((scene: any) => {
        const mesh = scene?.children?.[0];
        const matIdx = createdMats.indexOf(mesh?.material);
        renderedMatIndices.push(matIdx);
        events.push(`render:${matIdx}`);
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    vi.useFakeTimers();
    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const onDprChange = vi.fn();

      // 1. Start settled at 1e6x: cold screenDirty frame uses df64 interactiveMat (index 1), NEVER interactiveF32Mat (index 0)
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={false}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onDprChange={onDprChange}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Cold paint -> must use df64 interactiveMat (matIndex 3) and never matIndex 0 (f32)
      runNextRaf(100);
      expect(renderedMatIndices[0]).toBe(3);

      // Enter interactive -> drops DPR to 0.375x (SPLIT 320k budget) and presents live df64 interactive frame
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={true}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onDprChange={onDprChange}
        />,
      );
      runNextRaf(120);
      expect(onDprChange).toHaveBeenLastCalledWith(0.375);

      // Release interaction and allow 150ms settle timer -> DPR computes 1.0x, but canvas resize MUST NOT run before Sample 0 blits!
      events.length = 0;
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={false}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onDprChange={onDprChange}
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(160);
        await Promise.resolve();
      });
      expect(onDprChange).toHaveBeenLastCalledWith(1);
      expect(events).toEqual([]);

      // Settled offscreen tiles accumulate in accumDf64Mat (index 4) until Sample 0's last tile flushes setSize + blit (index 2) together
      while (!events.some((e) => e.startsWith('render:2'))) {
        runNextRaf(140 + events.length * 16);
      }
      const resizeIdx = events.findIndex((e) => e.startsWith('setPixelRatio:1'));
      const blitIdx = events.findIndex((e) => e === 'render:2');
      expect(resizeIdx).toBeGreaterThan(-1);
      expect(blitIdx).toBeGreaterThan(resizeIdx);
      expect(renderedMatIndices.includes(0)).toBe(false);

      // Re-entering interaction defers setSize out of passive effect and paints setSize + render:3 atomically on next rAF
      events.length = 0;
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5e-6]}
          focusDist={5e-6}
          isInteracting={true}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onDprChange={onDprChange}
        />,
      );
      expect(events).toEqual([]);
      runNextRaf(300);
      expect(events.some((e) => e === 'setPixelRatio:0.375')).toBe(true);
      expect(events.some((e) => e === 'render:3')).toBe(true);
      expect(events.indexOf('setPixelRatio:0.375')).toBeLessThan(events.indexOf('render:3'));

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      vi.useRealTimers();
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
    }
  });

  it('rejects WebGL fallback backends without retrying and invalidates cleanly on device.lost', async () => {
    const { WebGPURenderer } = await import('three/webgpu');

    // 1. WebGL fallback backend stops immediately without scheduling retry
    const webglMock = createMockRenderer({
      backend: { isWebGLBackend: true, device: { lost: new Promise(() => {}) } },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return webglMock;
    });
    const { unmount: unmountWebgl } = render(<FractalCanvas {...defaultProps} />);
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    expect(screen.getByText(/WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT/i)).toBeInTheDocument();
    expect(webglMock.dispose).toHaveBeenCalledTimes(1);
    unmountWebgl();

    // 2. device.lost resets settleTime, fires onAccumulationInvalidated, and enters recovery
    let rejectLost!: (info: any) => void;
    const lostPromise = new Promise((resolve) => {
      rejectLost = resolve;
    });
    const lostRenderer = createMockRenderer({
      backend: { device: { lost: lostPromise } },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return lostRenderer;
    });

    const settleTimeRef = { current: 0.75 };
    const onAccumulationInvalidated = vi.fn();
    const { unmount: unmountLost } = render(
      <FractalCanvas
        {...defaultProps}
        settleTimeRef={settleTimeRef}
        onAccumulationInvalidated={onAccumulationInvalidated}
      />,
    );
    await act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    await act(async () => {
      rejectLost({ reason: 'unknown', message: 'GPU reset' });
      await Promise.resolve();
    });

    expect(settleTimeRef.current).toBe(0);
    expect(onAccumulationInvalidated).toHaveBeenCalled();
    expect(screen.getByText(/WEBGPU DEVICE LOST/i)).toBeInTheDocument();
    unmountLost();
  });

  it('interpolates large-angle orbits along a constant-radius circular arc without radial pumping', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const tsl = await import('three/tsl');
    const capturedOrigins: Array<[number, number, number]> = [];
    (tsl.uniform as any).mockClear();

    let originHiUniform: any = null;
    const rendererMock = createMockRenderer({
      render: vi.fn(() => {
        if (originHiUniform) {
          capturedOrigins.push([
            originHiUniform.value.x,
            originHiUniform.value.y,
            originHiUniform.value.z,
          ]);
        }
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const R = 5.0 / 1.2;
      const rot0 = new THREE.Quaternion();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -R]}
          focusDist={R}
          rotation={rot0}
          isInteracting={true}
          settleTimeRef={settleTimeRef}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });
      originHiUniform = (tsl.uniform as any).mock.results[2]?.value;

      // Render initial frame at theta = 0
      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };
      stepRaf(100);

      // Rotate 90 degrees around Y axis at constant focusDist = R -> circular arc keeps radius = R!
      const rot90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[-R, 0, 0]}
          focusDist={R}
          rotation={rot90}
          isInteracting={true}
          settleTimeRef={settleTimeRef}
        />,
      );
      capturedOrigins.length = 0;
      for (let i = 1; i <= 8; i++) {
        stepRaf(100 + i * 25);
      }

      expect(capturedOrigins.length).toBeGreaterThanOrEqual(4);
      for (const pos of capturedOrigins) {
        const rad = Math.hypot(pos[0], pos[1], pos[2]);
        expect(Math.abs(rad - R) / R).toBeLessThan(1e-5);
      }

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('preserves onFrameTime and completedAccumulation lock when a non-invalidating prop wakes RAF mid-slice, and skips onFrameTime when tab is hidden', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    let resolveWorkDone!: () => void;
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWorkDone = resolve;
        }),
    );
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          lost: new Promise(() => {}),
          queue: { onSubmittedWorkDone },
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const onFrameTime = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={1}
          targetSettledSamples={1}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0: cold screenDirty direct paint
      stepRaf(100);
      // Frame 1: single settled slice (sample 0 of 1 -> completedAccumulation = true), now in flight
      stepRaf(120);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);

      // Non-invalidating prop update (settledTileCount changes) wakes RAF while slice is in flight
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={2}
          targetSettledSamples={1}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );
      expect(rafCallbacks.length).toBe(1);
      // RAF runs during in-flight slice -> sets pendingSettledWakeRef without bumping accumEpoch
      stepRaf(136);

      // Resolving GPU work MUST still deliver completedAccumulation: true (and NOT schedule an extra sample!)
      await act(async () => {
        resolveWorkDone();
        await Promise.resolve();
      });
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: true,
          sampleIndex: 0,
          targetSamples: 1,
        }),
      );
      expect(rafCallbacks.length).toBe(0);

      // Now trigger a fresh accumulation (parameter change) and hide the tab while slice is in flight
      onFrameTime.mockClear();
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          parameters={{ qualityOffset: 0, param1: 9, param2: 0, param3: 0 }}
          settledTileCount={1}
          targetSettledSamples={2}
          isVisible={true}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );
      stepRaf(200);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(2);

      // Tab hides while slice is in flight -> resolving GPU work must NOT poison onFrameTime
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          parameters={{ qualityOffset: 0, param1: 9, param2: 0, param3: 0 }}
          settledTileCount={1}
          targetSettledSamples={2}
          isVisible={false}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );
      await act(async () => {
        resolveWorkDone();
        await Promise.resolve();
      });
      expect(onFrameTime).not.toHaveBeenCalled();

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('guards zero-delta rAF camera teleports, NaN positions, macro jump backoff, smoothed f32 cap + onPrecisionModeChange, and 150ms static-frame pause', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const tsl = await import('three/tsl');
    (tsl.uniform as any).mockClear();

    let originHiUniform: any = null;
    let worldScaleUniform: any = null;
    let precisionUniform: any = null;
    const recordedPositions: Array<[number, number, number]> = [];
    const recordedWorldScales: number[] = [];
    const recordedPrecisions: number[] = [];

    const rendererMock = createMockRenderer({
      render: vi.fn(() => {
        if (originHiUniform) {
          recordedPositions.push([
            originHiUniform.value.x,
            originHiUniform.value.y,
            originHiUniform.value.z,
          ]);
          recordedWorldScales.push(worldScaleUniform.value);
          recordedPrecisions.push(precisionUniform.value);
        }
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const settleTimeRef = { current: 0 };
      const onPrecisionModeChange = vi.fn();
      const onFrameTime = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -5]}
          focusDist={5}
          isInteracting={true}
          settleTimeRef={settleTimeRef}
          onPrecisionModeChange={onPrecisionModeChange}
          onFrameTime={onFrameTime}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const uResults = (tsl.uniform as any).mock.results;
      originHiUniform = uResults[2]?.value;
      worldScaleUniform = uResults[5]?.value;
      precisionUniform = uResults[9]?.value;

      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0 at [0, 0, -5]
      stepRaf(100);

      // Target jumps to [0, 0, -1], then a zero-delta rAF (ts === 100) fires -> MUST NOT teleport curPos to -1!
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -1]}
          focusDist={1}
          isInteracting={true}
          settleTimeRef={settleTimeRef}
          onPrecisionModeChange={onPrecisionModeChange}
          onFrameTime={onFrameTime}
        />,
      );
      stepRaf(100);
      expect(recordedPositions[recordedPositions.length - 1][2]).toBeCloseTo(-5, 5);

      // Non-finite cameraPosition must be ignored safely without NaN origin or infinite smoothing
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[Number.NaN, 0, -1]}
          focusDist={1}
          isInteracting={false}
          isSettledQualityLocked={true}
          settleTimeRef={settleTimeRef}
          onPrecisionModeChange={onPrecisionModeChange}
          onFrameTime={onFrameTime}
        />,
      );
      while (rafCallbacks.length > 0 && recordedPositions.length < 25) {
        stepRaf(200 + recordedPositions.length * 100);
      }
      expect(Number.isFinite(recordedPositions[recordedPositions.length - 1][0])).toBe(true);
      expect(rafCallbacks.length).toBe(0);

      // Deep zoom past MAX_F32_FALLBACK_ZOOM (12500x): fires onPrecisionModeChange(true) AND blocks forceInteractiveF32!
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -0.0004]}
          focusDist={0.0004}
          isInteracting={true}
          forceInteractiveF32={true}
          isSettledQualityLocked={false}
          settleTimeRef={settleTimeRef}
          onPrecisionModeChange={onPrecisionModeChange}
          onFrameTime={onFrameTime}
        />,
      );
      stepRaf(5000);
      stepRaf(6000);
      expect(onPrecisionModeChange).toHaveBeenCalledWith(true);
      expect(recordedPrecisions[recordedPrecisions.length - 1]).toBe(1);

      // Programmatic jump back to macro Overview (focusDist = 33.33, Mandelbox) uses gentle 1.35x backoff (<= 46), NOT 10x (333)!
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -33.33]}
          focusDist={33.33}
          cameraJumpId={1}
          isInteracting={false}
          isSettledQualityLocked={false}
          settleTimeRef={settleTimeRef}
          onPrecisionModeChange={onPrecisionModeChange}
          onFrameTime={onFrameTime}
        />,
      );
      stepRaf(6016);
      // worldScale = focusDist / 5; 1.35 * 33.33 / 5 ≈ 9.0 (whereas 10x would be ~66.7)
      expect(recordedWorldScales[recordedWorldScales.length - 1]).toBeLessThan(12);
      expect(onPrecisionModeChange).toHaveBeenLastCalledWith(false);

      // Slow smoothing frame (> 150ms) does NOT thrash DPR settle timer mid-glide
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      // Converge camera completely with a large dt, then verify static 150ms debounce pauses RAF (0 extra spins)
      stepRaf(9000);
      stepRaf(9016);
      expect(rafCallbacks.length).toBe(0);

      // Once 150ms debounce fires, wakes settled accumulation immediately even when DPR is unchanged (1x -> 1x)
      await act(async () => {
        vi.advanceTimersByTime(160);
        await Promise.resolve();
      });
      expect(rafCallbacks.length).toBe(1);
      stepRaf(9200);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice' }),
      );

      unmount();
    } finally {
      vi.useRealTimers();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
    }
  });

  it('caps init retries at MAX_INIT_RETRIES, skips retries without navigator.gpu, marks errors role="alert", passes depth:false + setDrawingBufferSize, and omits onMouseLeave on canvas', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');

    vi.useFakeTimers();
    try {
      // 1. Without navigator.gpu: fails immediately with role="alert" and zero retries
      delete (navigator as any).gpu;
      (WebGPURenderer as any).mockClear();
      (WebGPURenderer as any).mockImplementation(function () {
        return createMockRenderer({
          init: () => Promise.reject(new Error('No WebGPU')),
        });
      });

      const first = render(<FractalCanvas {...defaultProps} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole('alert')).toHaveTextContent(/WEBGPU IS NOT AVAILABLE/i);
      const callsBeforeWait = (WebGPURenderer as any).mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(10_000);
        await Promise.resolve();
      });
      expect((WebGPURenderer as any).mock.calls.length).toBe(callsBeforeWait);
      first.unmount();

      // 2. With navigator.gpu present: retries at most MAX_INIT_RETRIES (3) times (4 total attempts) then stops
      Object.defineProperty(navigator, 'gpu', { value: {}, configurable: true });
      (WebGPURenderer as any).mockClear();
      const setDrawingBufferSize = vi.fn();
      (WebGPURenderer as any).mockImplementation(function () {
        return createMockRenderer({
          setDrawingBufferSize,
          init: () => Promise.reject(new Error('Adapter busy')),
        });
      });

      const second = render(<FractalCanvas {...defaultProps} />);
      // Verify WebGPURenderer constructed with depth: false and single-shot setDrawingBufferSize used
      expect((WebGPURenderer as any).mock.calls[0][0]).toEqual(
        expect.objectContaining({ antialias: false, depth: false }),
      );
      expect(setDrawingBufferSize).toHaveBeenCalled();

      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await Promise.resolve();
          vi.advanceTimersByTime(3100);
        });
      }
      expect((WebGPURenderer as any).mock.calls.length).toBe(4);
      expect(screen.getByRole('alert')).toHaveTextContent(/PLEASE RELOAD/i);

      // 3. Canvas must NOT fire onMouseLeave when pointer moves off canvas onto floating panels
      const onMouseLeave = vi.fn();
      const third = render(<FractalCanvas {...defaultProps} onMouseLeave={onMouseLeave} />);
      const canvas = third.container.querySelector('canvas')!;
      canvas.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      expect(onMouseLeave).not.toHaveBeenCalled();

      second.unmount();
      third.unmount();
    } finally {
      vi.useRealTimers();
      consoleErrorSpy.mockRestore();
      if (origGpu) Object.defineProperty(navigator, 'gpu', origGpu);
      else delete (navigator as any).gpu;
    }
  });

  it('upgrades settledTileCount mid-sample seamlessly when new K is a multiple without restarting Sample 0', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const compileAsync = vi.fn().mockResolvedValue(undefined);
    const rendererMock = createMockRenderer({
      hasFeature: vi.fn((f: string) => f === 'float32-filterable'),
      compileAsync,
      backend: {
        device: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: false },
          lost: new Promise(() => {}),
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const createdRTs: any[] = [];
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      const rt = {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(function (this: any, nw: number, nh: number) {
          this.width = nw;
          this.height = nh;
        }),
        dispose: vi.fn(),
      };
      createdRTs.push(rt);
      return rt;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const onFrameTime = vi.fn();

      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 10; i++) {
          await Promise.resolve();
        }
      });

      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      const physW = createdRTs[0].width;
      const physH = createdRTs[0].height;

      // Frame 0 interactive paint, then Sample 0 Tile 0 of 2 -> [0, physH / 2)
      runNextRaf(100);
      runNextRaf(120);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 0,
          tileCount: 2,
          sampleIndex: 0,
        }),
      );
      expect(createdRTs[0].scissor.set).toHaveBeenCalledWith(0, 0, physW, Math.floor(physH / 2));

      // Mid-sample bump K: 2 -> 4 (exact multiple) must remap tileIndex 1 -> 2 and continue Sample 0!
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={4}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
        />,
      );

      runNextRaf(140);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 2,
          tileCount: 4,
          sampleIndex: 0,
        }),
      );
      const yMid = Math.floor((2 * physH) / 4);
      const yQ3 = Math.floor((3 * physH) / 4);
      expect(createdRTs[0].scissor.set).toHaveBeenCalledWith(0, yMid, physW, yQ3 - yMid);
      expect(createdRTs[0].scissor.set).toHaveBeenLastCalledWith(0, 0, physW, physH);

      // Final slice of Sample 0 covers [3*physH/4, physH) without restarting Sample 0
      runNextRaf(160);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 3,
          tileCount: 4,
          sampleIndex: 0,
        }),
      );
      expect(createdRTs[0].scissor.set).toHaveBeenCalledWith(0, yQ3, physW, physH - yQ3);
      expect(createdRTs[0].scissor.set).toHaveBeenLastCalledWith(0, 0, physW, physH);

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('caps additional Halton settled samples once elapsed tile budget exceeds 3s/4s while keeping fast scenes multi-sample', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          features: new Set(['core-features-and-limits']),
          limits: { maxBufferSize: 128 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: false },
          lost: new Promise(() => {}),
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    let fakeNowMs = 1000;
    const perfNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);

    try {
      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // 1. Slow tiled scene: Tile 0 -> Tile 1 takes 2500ms -> estTotalMs=5000ms + 5000ms > 3000ms/4000ms -> completes at Sample 0
      const slowSettleRef = { current: 0 };
      const onSlowFrame = vi.fn();
      const slow = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={2}
          targetSettledSamples={4}
          settleTimeRef={slowSettleRef}
          onFrameTime={onSlowFrame}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      runNextRaf(100); // interactive cold frame
      runNextRaf(120); // Sample 0 Tile 0 @ 1000ms
      expect(onSlowFrame).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice', sampleIndex: 0, tileIndex: 0, completedAccumulation: false }),
      );

      fakeNowMs = 3500; // +2500ms before final tile of Sample 0
      runNextRaf(2620); // Sample 0 Tile 1 -> stops at 1 sample cleanly
      expect(slowSettleRef.current).toBe(1);
      expect(onSlowFrame).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: true,
          sampleIndex: 0,
          tileIndex: 1,
          targetSamples: 1,
        }),
      );
      slow.unmount();

      // 2. Fast tiled scene: 10ms per tile -> completes all targetSettledSamples = 2
      rafCallbacks.length = 0;
      fakeNowMs = 10000;
      const fastSettleRef = { current: 0 };
      const onFastFrame = vi.fn();
      const fast = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={2}
          targetSettledSamples={2}
          settleTimeRef={fastSettleRef}
          onFrameTime={onFastFrame}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      runNextRaf(100); // interactive cold frame
      runNextRaf(120); // Sample 0 Tile 0 @ 10000ms
      fakeNowMs = 10010;
      runNextRaf(130); // Sample 0 Tile 1 @ 10010ms -> budget plentiful, continues!
      expect(onFastFrame).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice', sampleIndex: 0, tileIndex: 1, completedAccumulation: false }),
      );
      fakeNowMs = 10020;
      runNextRaf(140); // Sample 1 Tile 0
      fakeNowMs = 10030;
      runNextRaf(150); // Sample 1 Tile 1 -> completes at 2 samples
      expect(fastSettleRef.current).toBe(1);
      expect(onFastFrame).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: true,
          sampleIndex: 1,
          tileIndex: 1,
          targetSamples: 2,
        }),
      );
      fast.unmount();
    } finally {
      perfNowSpy.mockRestore();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('resets lastFrameTime on settled->interactive transition, keeps ResizeObserver stable on drag start, preserves deep-zoom DPR under forceInteractiveF32, and tracks sampleStartMsRef across K escalation', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const rendererMock = createMockRenderer();
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const origRO = (globalThis as any).ResizeObserver;
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });

    let roConstructCount = 0;
    let roDisconnectCount = 0;
    (globalThis as any).ResizeObserver = class {
      constructor() {
        roConstructCount += 1;
      }
      observe() {}
      disconnect() {
        roDisconnectCount += 1;
      }
    };

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });
    const addEvtSpy = vi.spyOn(window, 'addEventListener');
    let fakeNowMs = 1000;
    const perfNowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNowMs);

    try {
      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      const settleTimeRef = { current: 0 };
      const onFrameTime = vi.fn();
      const onDprChange = vi.fn();
      // Start at 2800x (df64 rawMode=1, below MAX_F32_FALLBACK_ZOOM=3600)
      const focus2800 = 5.0 / 2800;
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -focus2800]}
          focusDist={focus2800}
          isInteracting={false}
          settledTileCount={1}
          targetSettledSamples={4}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      const roAfterInit = roConstructCount;
      const resizeAddsAfterInit = addEvtSpy.mock.calls.filter((c) => c[0] === 'resize').length;
      expect(roAfterInit).toBe(1);
      expect(roDisconnectCount).toBe(0);

      // Frame 0: cold screenDirty direct paint, Frame 1: settled slice at t=1000ms
      runNextRaf(1000);
      runNextRaf(1020);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice', isMoving: false }),
      );

      // Interrupt settled accumulation 280ms later with drag start + forceInteractiveF32:
      // 1) ResizeObserver & window.resize must NOT tear down / recreate
      // 2) Frame 1 must report clean 1/60s delta (NOT 0.28s stale gap!)
      // 3) Deep-zoom DPR budget (0.375x SPLIT 320k on 1440x900 mobile-high) must stay active under forceInteractiveF32!
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -focus2800 * 0.95]}
          focusDist={focus2800 * 0.95}
          isInteracting={true}
          interactionType={2}
          forceInteractiveF32={true}
          interactiveResolutionScale={1.0}
          settledTileCount={1}
          targetSettledSamples={4}
          settleTimeRef={settleTimeRef}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );

      expect(roConstructCount).toBe(roAfterInit);
      expect(roDisconnectCount).toBe(0);
      expect(addEvtSpy.mock.calls.filter((c) => c[0] === 'resize').length).toBe(resizeAddsAfterInit);
      expect(onDprChange).toHaveBeenLastCalledWith(0.375);

      runNextRaf(1300);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        1 / 60,
        true,
        expect.objectContaining({ mode: 'interactive', isMoving: true }),
      );
      expect(onDprChange).toHaveBeenLastCalledWith(0.375);
      unmount();

      // Verify sampleStartMsRef accurately enforces 3000ms budget when K increases from Sample 0 (K=1) to Sample 1 (K=4)
      rafCallbacks.length = 0;
      fakeNowMs = 10000;
      const onBudgetFrame = vi.fn();
      const budgetSettleRef = { current: 0 };
      const budgetView = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={false}
          settledTileCount={1}
          targetSettledSamples={4}
          settleTimeRef={budgetSettleRef}
          onFrameTime={onBudgetFrame}
        />,
      );
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      runNextRaf(100); // cold paint
      runNextRaf(120); // Sample 0 (K=1) at fakeNowMs=10000 -> finishes Sample 0

      // Escalate K: 1 -> 4 for Sample 1; Sample 1 starts at t=10400ms and takes 1500ms for first 3 tiles -> estSample=2000ms, total+next=4400ms > 3000ms!
      budgetView.rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={false}
          settledTileCount={4}
          targetSettledSamples={4}
          settleTimeRef={budgetSettleRef}
          onFrameTime={onBudgetFrame}
        />,
      );
      fakeNowMs = 10400;
      runNextRaf(520); // Sample 1 Tile 0
      fakeNowMs = 10900;
      runNextRaf(1020); // Sample 1 Tile 1
      fakeNowMs = 11400;
      runNextRaf(1520); // Sample 1 Tile 2
      fakeNowMs = 11900;
      runNextRaf(2020); // Sample 1 Tile 3 (last tile) -> caps at targetSamples = 2 cleanly!
      expect(onBudgetFrame).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'settled-slice',
          completedAccumulation: true,
          sampleIndex: 1,
          tileIndex: 3,
          targetSamples: 2,
        }),
      );
      budgetView.unmount();
    } finally {
      perfNowSpy.mockRestore();
      addEvtSpy.mockRestore();
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      (globalThis as any).ResizeObserver = origRO;
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
    }
  });

  it('probes hardware FMA on compute-capable WebGPU devices, activates FMA df64 materials, and disposes cleanly', async () => {
    const { WebGPURenderer, NodeMaterial } = await import('three/webgpu');
    // Keep bench clock deterministic so parallel CPU load cannot skew FMA-vs-SPLIT timings.
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(1000);

    try {
      const makeFmaDevice = (passFma: boolean) => {
      let written: Float32Array | null = null;
      return {
        lost: new Promise(() => {}),
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn().mockResolvedValue(null),
        createShaderModule: vi.fn(() => ({})),
        createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
        createBuffer: vi.fn(() => ({
          destroy: vi.fn(),
          unmap: vi.fn(),
          mapAsync: vi.fn().mockResolvedValue(undefined),
          getMappedRange: vi.fn(() => {
            const out = new Float32Array(12);
            if (written) {
              for (let i = 0; i < 4; i++) {
                const a = written[i];
                const b = written[4 + i];
                const exact = a * b;
                const p = Math.fround(exact);
                const r = Math.fround(exact - p);
                out[i] = p;
                out[4 + i] = passFma ? r : 0;
                out[8 + i] = r;
              }
            }
            return out.buffer;
          }),
        })),
        createBindGroup: vi.fn(() => ({})),
        createCommandEncoder: vi.fn(() => ({
          beginComputePass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          })),
          copyBufferToBuffer: vi.fn(),
          finish: vi.fn(() => ({})),
        })),
        queue: {
          writeBuffer: vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
            written = new Float32Array(data);
          }),
          submit: vi.fn(),
          onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
        },
      };
    };

    const matCountBefore = (NodeMaterial as any).mock.results.length;
    const fmaRenderer = createMockRenderer({ backend: { device: makeFmaDevice(true) } });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return fmaRenderer;
    });

    const onDf64KernelChange = vi.fn();
    const { unmount } = render(
      <FractalCanvas {...defaultProps} onDf64KernelChange={onDf64KernelChange} />,
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });

    expect(onDf64KernelChange).toHaveBeenCalledWith('fma');
    const createdMatsInitial = (NodeMaterial as any).mock.results
      .slice(matCountBefore)
      .map((r: any) => r.value);
    // At zoom=1 (f32), only f32 interactive/accum + blitMat (3 materials) are allocated until df64 is needed
    expect(createdMatsInitial.length).toBe(3);
    unmount();
    for (const m of createdMatsInitial) {
      expect(m.dispose).toHaveBeenCalled();
    }

    // Deep-zoom boot lazily allocates only the verified hardware-FMA df64 pair (+2 = 5 total)
    const deepFmaMatBefore = (NodeMaterial as any).mock.results.length;
    const deepFmaRenderer = createMockRenderer({ backend: { device: makeFmaDevice(true) } });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return deepFmaRenderer;
    });
    const onDeepFmaKernel = vi.fn();
    const deepFmaView = render(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -5e-6]}
        focusDist={5e-6}
        onDf64KernelChange={onDeepFmaKernel}
      />,
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(onDeepFmaKernel).toHaveBeenCalledWith('fma');
    const createdDeepMats = (NodeMaterial as any).mock.results
      .slice(deepFmaMatBefore)
      .map((r: any) => r.value);
    expect(createdDeepMats.length).toBe(5);
    deepFmaView.unmount();
    for (const m of createdDeepMats) {
      expect(m.dispose).toHaveBeenCalled();
    }

    // Double-rounding GPU stays on lean SPLIT and skips lazy FMA material allocation
    const splitMatCountBefore = (NodeMaterial as any).mock.results.length;
    const splitRenderer = createMockRenderer({ backend: { device: makeFmaDevice(false) } });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return splitRenderer;
    });
    const onSplitKernel = vi.fn();
    const splitView = render(
      <FractalCanvas
        {...defaultProps}
        cameraPosition={[0, 0, -5e-6]}
        focusDist={5e-6}
        onDf64KernelChange={onSplitKernel}
      />,
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(onSplitKernel).toHaveBeenCalledWith('split');
      expect(
        (NodeMaterial as any).mock.results.slice(splitMatCountBefore).length,
      ).toBe(5);
      splitView.unmount();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('packs RenderConfig into TSL uniforms and invalidates settled accumulation when renderConfig changes', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const { uniform } = await import('three/tsl');
    const { DEFAULT_RENDER_CONFIG } = await import('../renderConfig/types');

    const rendererMock = createMockRenderer();
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      (uniform as any).mockClear();
      const customConfig = {
        ...DEFAULT_RENDER_CONFIG,
        lighting: {
          ...DEFAULT_RENDER_CONFIG.lighting,
          keyDir: [0, 1, 0] as const,
          keyIntensity: 1.25,
          fillIntensity: 0.4,
          ambient: 0.2,
          specPower: 64,
          specStrength: 0.5,
          rimStrength: 0.3,
        },
        material: {
          ...DEFAULT_RENDER_CONFIG.material,
          exposure: 2.0,
          trapBias: -0.25,
          variationMix: 0.2,
        },
        atmosphere: {
          ...DEFAULT_RENDER_CONFIG.atmosphere,
          fogDensity: 0.6,
          fogStart: 3.0,
          fogScaleExp: 0.5,
          aoStrength: 1.5,
          fogColor: '#112233',
          skyColor: '#445566',
        },
        flags: {
          aoEnabled: false,
          fogEnabled: true,
          slicerInvert: true,
        },
      };

      const onFrameTime = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={1}
          targetSettledSamples={2}
          renderConfig={customConfig}
          onFrameTime={onFrameTime}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 10; i++) await Promise.resolve();
      });

      const allUniforms = (uniform as any).mock.results.map((r: any) => r.value);
      const vec4Uniforms = allUniforms.filter((u: any) => u?.value?.isVector4);
      // Order: uniformParameters, uniformLightMain, uniformLightFill, uniformColorOpts, uniformAtmosphere
      const lightMain = vec4Uniforms[vec4Uniforms.length - 4].value;
      const lightFill = vec4Uniforms[vec4Uniforms.length - 3].value;
      const colorOpts = vec4Uniforms[vec4Uniforms.length - 2].value;
      const atmosphere = vec4Uniforms[vec4Uniforms.length - 1].value;
      expect(lightMain.toArray()).toEqual([0, 1, 0, 1.25]);
      expect(lightFill.toArray()).toEqual([0.4, 0.2, 64, 0.5]);
      expect(colorOpts.toArray()).toEqual([2.0, 0.3, 0.2, -0.25]);
      expect(atmosphere.toArray()).toEqual([0.6, 3.0, 0.5, 1.5]);

      const colorUniforms = allUniforms.filter((u: any) => u?.value?.isColor);
      // Order: uniformBaseColor, uniformAccentColor, uniformFogColor, uniformSkyColor
      const fogColor = colorUniforms[colorUniforms.length - 2].value;
      const skyColor = colorUniforms[colorUniforms.length - 1].value;
      const expectedFog = new THREE.Color('#112233');
      const expectedSky = new THREE.Color('#445566');
      expect(fogColor.r).toBeCloseTo(expectedFog.r, 5);
      expect(fogColor.g).toBeCloseTo(expectedFog.g, 5);
      expect(fogColor.b).toBeCloseTo(expectedFog.b, 5);
      expect(skyColor.r).toBeCloseTo(expectedSky.r, 5);
      expect(skyColor.g).toBeCloseTo(expectedSky.g, 5);
      expect(skyColor.b).toBeCloseTo(expectedSky.b, 5);

      const intUniforms = allUniforms.filter((u: any) => u?._type === 'int');
      const flagsUniform = intUniforms[intUniforms.length - 1];
      // aoEnabled=false (0) | fogEnabled=true (2) | slicerInvert=true (4) => 6
      expect(flagsUniform.value).toBe(6);

      const runNextRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      runNextRaf(100); // cold interactive paint
      runNextRaf(120); // settled sample 0
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice', sampleIndex: 0 }),
      );

      // Mutate renderConfig -> must wake RAF, update packed uniforms, and reset accumRT to sampleIndex 0
      const updatedConfig = {
        ...customConfig,
        material: { ...customConfig.material, exposure: 0.75 },
        flags: { aoEnabled: true, fogEnabled: false, slicerInvert: false },
      };
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={1}
          targetSettledSamples={2}
          renderConfig={updatedConfig}
          onFrameTime={onFrameTime}
        />,
      );
      expect(rafCallbacks.length).toBeGreaterThan(0);
      runNextRaf(140);
      expect(colorOpts.x).toBe(0.75);
      expect(flagsUniform.value).toBe(1);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({ mode: 'settled-slice', sampleIndex: 0 }),
      );

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('emits isSyntheticFirstFrame on frame 1 and propagates non-blocking queue.onSubmittedWorkDone duration only during active interaction', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    let resolveWorkDone!: () => void;
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWorkDone = resolve;
        }),
    );
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          lost: new Promise(() => {}),
          queue: { onSubmittedWorkDone },
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const onFrameTime = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={false}
          settledTileCount={1}
          targetSettledSamples={2}
          onFrameTime={onFrameTime}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0: cold !isActivelyMoving paint -> emits isSyntheticFirstFrame: true, skips GPU probe
      stepRaf(100);
      expect(onFrameTime).toHaveBeenCalledTimes(1);
      expect(onFrameTime).toHaveBeenLastCalledWith(
        expect.any(Number),
        false,
        expect.objectContaining({
          mode: 'interactive',
          isSyntheticFirstFrame: true,
        }),
      );
      expect(onSubmittedWorkDone).not.toHaveBeenCalled();

      // Enter active interaction: interactive frame should arm GPU work-done timing probe
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={true}
          settledTileCount={1}
          targetSettledSamples={2}
          onFrameTime={onFrameTime}
        />,
      );

      stepRaf(116);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);
      const secondMeta = onFrameTime.mock.calls[1][2];
      expect(secondMeta.mode).toBe('interactive');
      expect(secondMeta.isSyntheticFirstFrame).toBeUndefined();

      // Advance clock by 120 ms and resolve GPU probe before next RAF (16 ms rAF delta)
      nowMs = 1120;
      await act(async () => {
        resolveWorkDone();
        await Promise.resolve();
      });

      stepRaf(132);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(2);
      const thirdCall = onFrameTime.mock.calls[2];
      expect(thirdCall[0]).toBeGreaterThanOrEqual(0.119);
      expect(thirdCall[2].mode).toBe('interactive');
      expect(thirdCall[2].isSyntheticFirstFrame).toBeUndefined();

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('invalidates stale in-flight queue.onSubmittedWorkDone probes when interactive DPR resizes', async () => {
    const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const origWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const origHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    Object.defineProperty(window, 'devicePixelRatio', { value: 3.5, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: 412, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 915, configurable: true });

    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    const resolvers: Array<() => void> = [];
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          lost: new Promise(() => {}),
          queue: { onSubmittedWorkDone },
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const onFrameTime = vi.fn();
      const onDprChange = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={true}
          interactiveResolutionScale={1.0}
          settledTileCount={1}
          targetSettledSamples={2}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0 while interacting arms probe #1 at initial 1.5x DPR
      nowMs = 1016;
      stepRaf(100);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);
      expect(onFrameTime).toHaveBeenCalledTimes(1);

      // Resize interactive DPR (1.0 -> 0.5 scale => 1.5 -> 0.75 DPR) while probe #1 is still pending
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          isInteracting={true}
          interactiveResolutionScale={0.5}
          settledTileCount={1}
          targetSettledSamples={2}
          onFrameTime={onFrameTime}
          onDprChange={onDprChange}
        />,
      );
      expect(onDprChange).toHaveBeenLastCalledWith(0.75);

      // Advance clock 120ms and settle stale probe #1 — its duration must be discarded
      nowMs = 1136;
      await act(async () => {
        resolvers[0]!();
        await Promise.resolve();
      });

      // Next frame (16ms rAF delta) must report normal ~16ms delta (not >=119ms) and start probe #2 cleanly
      stepRaf(116);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(2);
      expect(onFrameTime).toHaveBeenCalledTimes(2);
      const postResizeCall = onFrameTime.mock.calls[1];
      expect(postResizeCall[0]).toBeLessThan(0.05);
      expect(postResizeCall[2].mode).toBe('interactive');

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      nowSpy.mockRestore();
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
    }
  });

  it('emits onSettledRenderActiveChange(true) across multi-sample settled accumulation and resets to false on completion or hidden tab', async () => {
    const { WebGPURenderer, RenderTarget } = await import('three/webgpu');
    let resolveWorkDone!: () => void;
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWorkDone = resolve;
        }),
    );
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          lost: new Promise(() => {}),
          queue: { onSubmittedWorkDone },
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(),
      };
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const settleTimeRef = { current: 0 };
      const onSettledRenderActiveChange = vi.fn();
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settledTileCount={1}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
          onSettledRenderActiveChange={onSettledRenderActiveChange}
        />,
      );

      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      // Frame 0: cold interactive paint -> settled render not yet active
      stepRaf(100);
      expect(onSettledRenderActiveChange).not.toHaveBeenCalledWith(true);

      // Frame 1: sample 0 of 2 -> transitions active = true
      stepRaf(120);
      expect(onSettledRenderActiveChange).toHaveBeenCalledWith(true);
      onSettledRenderActiveChange.mockClear();

      // Resolve sample 0 (incomplete) -> remains active without spurious false/true bounce
      await act(async () => {
        resolveWorkDone();
        await Promise.resolve();
      });
      expect(onSettledRenderActiveChange).not.toHaveBeenCalled();

      // Frame 2: sample 1 of 2 -> completes accumulation -> emits false immediately
      stepRaf(140);
      await act(async () => {
        resolveWorkDone();
        await Promise.resolve();
      });
      expect(onSettledRenderActiveChange).toHaveBeenCalledTimes(1);
      expect(onSettledRenderActiveChange).toHaveBeenCalledWith(false);

      // Trigger another accumulation via param edit, enter settled slice, then hide tab
      onSettledRenderActiveChange.mockClear();
      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          parameters={{ qualityOffset: 0, param1: 9, param2: 0, param3: 0 }}
          settledTileCount={1}
          targetSettledSamples={2}
          isVisible={true}
          settleTimeRef={settleTimeRef}
          onSettledRenderActiveChange={onSettledRenderActiveChange}
        />,
      );
      stepRaf(200); // settled sample 0 in flight immediately on param edit
      expect(onSettledRenderActiveChange).toHaveBeenCalledWith(true);

      rerender(
        <FractalCanvas
          {...defaultProps}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          parameters={{ qualityOffset: 0, param1: 9, param2: 0, param3: 0 }}
          settledTileCount={1}
          targetSettledSamples={2}
          isVisible={false}
          settleTimeRef={settleTimeRef}
          onSettledRenderActiveChange={onSettledRenderActiveChange}
        />,
      );
      expect(onSettledRenderActiveChange).toHaveBeenLastCalledWith(false);

      unmount();
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('compiles specialized per-fractal pipelines on demand without stale renders or RAF spin, serializes rapid switching, and disposes every fractal material', async () => {
    const { WebGPURenderer, NodeMaterial, RenderTarget } = await import('three/webgpu');
    const createdMats: any[] = [];
    const callOrder: string[] = [];
    const pendingResolvers: Array<{ resolve: () => void; target: unknown; matIdx: number }> = [];
    let currentTarget: unknown = null;

    (NodeMaterial as any).mockImplementation(function () {
      const mat = {
        fragmentNode: null,
        vertexNode: null,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(() => callOrder.push('mat.dispose')),
      };
      createdMats.push(mat);
      return mat;
    });

    const renderedMatIndices: number[] = [];
    const rendererMock = createMockRenderer({
      depth: false,
      setRenderTarget: vi.fn((rt: unknown) => {
        currentTarget = rt;
      }),
      render: vi.fn((scene: any) => {
        renderedMatIndices.push(createdMats.indexOf(scene?.children?.[0]?.material));
      }),
      dispose: vi.fn(() => callOrder.push('renderer.dispose')),
      compileAsync: vi.fn((scene: any) => {
        const matIdx = createdMats.indexOf(scene?.children?.[0]?.material);
        const snapTarget = currentTarget;
        return new Promise<void>((resolve) => {
          pendingResolvers.push({ resolve, target: snapTarget, matIdx });
        });
      }),
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return rendererMock;
    });
    (RenderTarget as any).mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      return {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        setSize: vi.fn(),
        dispose: vi.fn(() => callOrder.push('rt.dispose')),
      };
    });

    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push({ id, cb });
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafCallbacks.findIndex((item) => item.id === id);
      if (idx !== -1) rafCallbacks.splice(idx, 1);
    });

    try {
      const flushMicrotasks = async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      };
      const stepRaf = (ts: number) => {
        const next = rafCallbacks.shift();
        expect(next).toBeDefined();
        act(() => {
          next!.cb(ts);
        });
      };

      const settleTimeRef = { current: 0 };
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          fractalType={0}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settleTimeRef={settleTimeRef}
        />,
      );

      // Finish boot compileAsync #1 (f32.interactive), #2 (f32.accum), #3 (blit)
      await act(flushMicrotasks);
      expect(pendingResolvers.length).toBe(1);
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          pendingResolvers.shift()!.resolve();
          await flushMicrotasks();
        });
      }
      expect(createdMats.length).toBe(3);
      stepRaf(100);
      expect(renderedMatIndices[renderedMatIndices.length - 1]).toBe(0);

      // Switch to fractal 4: triggers compileAsync for fractal 4's f32 interactiveMat (matIndex 3) synchronously restored
      rerender(
        <FractalCanvas
          {...defaultProps}
          fractalType={4}
          cameraPosition={[0, 0, -7]}
          focusDist={7}
          settleTimeRef={settleTimeRef}
        />,
      );
      await act(flushMicrotasks);
      expect(createdMats.length).toBe(5);
      expect(pendingResolvers.length).toBe(1);
      expect(pendingResolvers[0].matIdx).toBe(3);
      expect(pendingResolvers[0].target).toBeNull();
      expect(currentTarget).toBeNull();
      expect(rendererMock.depth).toBe(false);

      // Scheduled RAF while fractal 4 is still compiling must NOT render fractal 0 or spin RAFs
      const renderCountBeforeWait = renderedMatIndices.length;
      if (rafCallbacks.length > 0) {
        stepRaf(120);
      }
      expect(renderedMatIndices.length).toBe(renderCountBeforeWait);
      expect(rafCallbacks.length).toBe(0);

      // Rapid switch 4 -> 2 while fractal 4's interactiveMat is still in flight: queues fractal 2 cleanly
      rerender(
        <FractalCanvas
          {...defaultProps}
          fractalType={2}
          cameraPosition={[0, 0, -4]}
          focusDist={4}
          settleTimeRef={settleTimeRef}
        />,
      );
      await act(flushMicrotasks);
      expect(createdMats.length).toBe(7);
      // Fractal 2 waits cleanly behind fractal 4 in compileQueue without stomping renderer state
      expect(pendingResolvers.length).toBe(1);

      // Resolve fractal 4's interactiveMat -> skips fractal 4's accumMat and starts fractal 2's interactiveMat (matIndex 5)
      await act(async () => {
        pendingResolvers.shift()!.resolve();
        await flushMicrotasks();
      });
      expect(pendingResolvers.length).toBe(1);
      expect(pendingResolvers[0].matIdx).toBe(5);

      // Resolve fractal 2's interactiveMat -> renders fractal 2 (matIndex 5) and starts fractal 2's accumMat (matIndex 6)
      await act(async () => {
        pendingResolvers.shift()!.resolve();
        await flushMicrotasks();
      });
      expect(pendingResolvers.length).toBe(1);
      expect(pendingResolvers[0].matIdx).toBe(6);
      stepRaf(200);
      expect(renderedMatIndices[renderedMatIndices.length - 1]).toBe(5);

      await act(async () => {
        pendingResolvers.shift()!.resolve();
        await flushMicrotasks();
      });

      unmount();
      // Every single material across fractals 0, 4, 2 + blitMat (7 total) is disposed strictly after renderer.dispose()
      for (const m of createdMats) {
        expect(m.dispose).toHaveBeenCalledTimes(1);
      }
      const rtIdx = callOrder.indexOf('rt.dispose');
      const renIdx = callOrder.indexOf('renderer.dispose');
      const matIdx = callOrder.indexOf('mat.dispose');
      expect(rtIdx).toBeGreaterThanOrEqual(0);
      expect(rtIdx).toBeLessThan(renIdx);
      expect(matIdx).toBeGreaterThan(renIdx);
    } finally {
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
    }
  });

  it('wakes non-presenting settled tiles via MessageChannel without vsync stalls, yields to rAF every >= 48ms, and cancels on interaction/lock', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const rafCallbacks: Array<(ts: number) => void> = [];
    let nowMs = 1000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: any) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      rafCallbacks.length = 0;
    });

    const onSubmittedWorkDone = vi.fn().mockResolvedValue(undefined);
    const rendererMock = createMockRenderer({
      backend: {
        device: {
          lost: new Promise(() => {}),
          queue: { onSubmittedWorkDone },
        },
      },
    });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      return rendererMock;
    });

    const postMessages: number[] = [];
    const origMessageChannel = globalThis.MessageChannel;
    class MockMessageChannel {
      port1 = { onmessage: null as ((ev: MessageEvent<number>) => void) | null, close: vi.fn() };
      port2 = {
        postMessage: (data: number) => {
          postMessages.push(data);
        },
        close: vi.fn(),
      };
      constructor() {
        latestChannel = this;
      }
    }
    let latestChannel: MockMessageChannel | null = null;
    (globalThis as any).MessageChannel = MockMessageChannel;

    try {
      const settleTimeRef = { current: 0 };
      const { rerender, unmount } = render(
        <FractalCanvas
          {...defaultProps}
          settledTileCount={4}
          targetSettledSamples={2}
          settleTimeRef={settleTimeRef}
        />,
      );
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      // Cold paint on first rAF (direct interactive pass + arm settle timer)
      expect(rafCallbacks.length).toBe(1);
      act(() => {
        nowMs = 1010;
        rafCallbacks.shift()!(nowMs);
      });

      // Advance past the 160ms DPR settle timer deterministically without real sleep jitter
      act(() => {
        vi.advanceTimersByTime(170);
      });
      nowMs = 1180;
      expect(rafCallbacks.length).toBe(1);

      // Tile 0/4 of Sample 0: internal tile schedules offscreen MessageChannel instead of rAF (since < 48ms elapsed)
      await act(async () => {
        rafCallbacks.shift()!(nowMs);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);
      expect(postMessages.length).toBe(1);
      expect(rafCallbacks.length).toBe(0);

      // Tile 1/4 wakes synchronously offscreen via MessageChannel port1.onmessage without another rAF
      nowMs = 1192;
      await act(async () => {
        latestChannel!.port1.onmessage?.({ data: postMessages[0] } as MessageEvent<number>);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(postMessages.length).toBe(2);
      expect(rafCallbacks.length).toBe(0);

      // Crossing >= 48ms since last rAF yield triggers rAF breather instead of tight MessageChannel loop
      nowMs = 1235;
      await act(async () => {
        latestChannel!.port1.onmessage?.({ data: postMessages[1] } as MessageEvent<number>);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(rafCallbacks.length).toBe(1);

      // Process breather tile (Tile 3/4 of Sample 0 -> blits & advances to Sample 1, scheduling next MessageChannel/rAF)
      nowMs = 1240;
      await act(async () => {
        rafCallbacks.shift()!(nowMs);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(rafCallbacks.length).toBe(1);
      await act(async () => {
        rafCallbacks.shift()!(1245);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(postMessages.length).toBe(3);
      expect(rafCallbacks.length).toBe(0);

      // Quality lock immediately cancels pending offscreen MessageChannel wake -> stale message triggers zero renders
      const rendersBeforeLock = rendererMock.render.mock.calls.length;
      rerender(
        <FractalCanvas
          {...defaultProps}
          settledTileCount={4}
          targetSettledSamples={2}
          isSettledQualityLocked={true}
          settleTimeRef={settleTimeRef}
        />,
      );
      await act(async () => {
        latestChannel!.port1.onmessage?.({ data: postMessages[2] } as MessageEvent<number>);
        await Promise.resolve();
      });
      expect(rendererMock.render.mock.calls.length).toBe(rendersBeforeLock);
      expect(rafCallbacks.length).toBe(0);
      unmount();
    } finally {
      (globalThis as any).MessageChannel = origMessageChannel;
      cancelSpy.mockRestore();
      rafSpy.mockRestore();
      nowSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('exposes accessible canvas summary attributes and marks the WebGPU status/alert banner data-nosnippet', async () => {
    const { WebGPURenderer } = await import('three/webgpu');
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const origGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    delete (navigator as any).gpu;
    (WebGPURenderer as any).mockImplementation(function () {
      return createMockRenderer({
        init: () => Promise.reject(new Error('No WebGPU')),
      });
    });
    try {
      const { container, unmount } = render(<FractalCanvas {...defaultProps} />);
      const canvas = container.querySelector('canvas');
      expect(canvas).not.toBeNull();
      expect(canvas).toHaveAttribute('aria-label', 'Interactive 3D WebGPU fractal viewport');
      expect(canvas).toHaveAttribute('aria-describedby', 'fractal-diver-description');
      expect(canvas!.textContent).toContain('Mandelbulb');

      expect(screen.getByRole('status')).toHaveAttribute('data-nosnippet');

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole('alert')).toHaveAttribute('data-nosnippet');
      unmount();
    } finally {
      consoleErrorSpy.mockRestore();
      if (origGpu) {
        Object.defineProperty(navigator, 'gpu', origGpu);
      } else {
        delete (navigator as any).gpu;
      }
    }
  });

  it('caps repeated post-init device.lost retries with exponential backoff and disposes renderer immediately on init rejection', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { WebGPURenderer } = await import('three/webgpu');

    let triggerLost: ((info: { reason: string; message: string }) => void) | null = null;
    let initCount = 0;
    const origImpl = (WebGPURenderer as any).getMockImplementation();

    try {
      (WebGPURenderer as any).mockImplementation(function () {
        initCount += 1;
        const lostPromise = new Promise<{ reason: string; message: string }>((resolve) => {
          triggerLost = resolve;
        });
        return createMockRenderer({
          backend: {
            isWebGLBackend: false,
            device: { lost: lostPromise },
          },
        });
      });

      const { unmount } = render(<FractalCanvas {...defaultProps} />);
      for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
      expect(initCount).toBe(1);

      // 3 retries allowed with exponential backoff (1s, 2s, 4s)
      for (const delayMs of [1000, 2000, 4000]) {
        await act(async () => {
          triggerLost?.({ reason: 'unknown', message: 'tdr' });
          await Promise.resolve();
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(delayMs - 100);
        });
        expect(initCount).toBeLessThanOrEqual(4);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(150);
          await Promise.resolve();
        });
      }
      expect(initCount).toBe(4);

      // 4th loss hits MAX_INIT_RETRIES = 3 cap -> shows permanent alert and never retries again
      await act(async () => {
        triggerLost?.({ reason: 'unknown', message: 'tdr' });
        await Promise.resolve();
      });
      expect(screen.getByRole('alert').textContent).toContain('WEBGPU DEVICE LOST REPEATEDLY');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(initCount).toBe(4);
      unmount();

      // Immediate disposal when r.init() rejects while active === true
      const backendDispose = vi.fn();
      const animDispose = vi.fn();
      (WebGPURenderer as any).mockImplementationOnce(function () {
        return createMockRenderer({
          _initialized: false,
          _animation: { stop: vi.fn(), start: vi.fn(), dispose: animDispose },
          backend: { isWebGLBackend: false, dispose: backendDispose },
          init: () => Promise.reject(new Error('boom')),
        });
      });
      const r2 = render(<FractalCanvas {...defaultProps} />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(animDispose).toHaveBeenCalledTimes(1);
      expect(backendDispose).toHaveBeenCalledTimes(1);
      r2.unmount();
    } finally {
      if (origImpl) (WebGPURenderer as any).mockImplementation(origImpl);
      warnSpy.mockRestore();
      errSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('fires deferred 2.5s idle alt-pipeline warm-up only when locked & visible, cancels on unlock, and prevents default contextmenu', async () => {
    vi.useFakeTimers();
    const compileAsync = vi.fn().mockResolvedValue(undefined);
    const { WebGPURenderer } = await import('three/webgpu');
    const origImpl = (WebGPURenderer as any).getMockImplementation();
    (WebGPURenderer as any).mockImplementation(function () {
      return createMockRenderer({ compileAsync });
    });
    try {
      const { container, rerender, unmount } = render(
        <FractalCanvas {...defaultProps} isSettledQualityLocked={false} isVisible={true} />,
      );
      await act(async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      const canvas = container.querySelector('canvas')!;
      const ctxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      canvas.dispatchEvent(ctxEvent);
      expect(ctxEvent.defaultPrevented).toBe(true);

      const bootCompiles = compileAsync.mock.calls.length;

      // Unlocking before 2.5s cancels pending idle warm-up
      rerender(<FractalCanvas {...defaultProps} isSettledQualityLocked={true} isVisible={true} />);
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      rerender(<FractalCanvas {...defaultProps} isSettledQualityLocked={false} isVisible={true} />);
      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(compileAsync.mock.calls.length).toBe(bootCompiles);

      // Re-locking for full 2500ms fires alternate precision pipeline warm-up
      rerender(<FractalCanvas {...defaultProps} isSettledQualityLocked={true} isVisible={true} />);
      await act(async () => {
        vi.advanceTimersByTime(2500);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      expect(compileAsync.mock.calls.length).toBeGreaterThan(bootCompiles);

      unmount();
    } finally {
      if (origImpl) (WebGPURenderer as any).mockImplementation(origImpl);
      vi.useRealTimers();
    }
  });

  it('defers device.lost retry while tab is hidden without burning MAX_INIT_RETRIES and restarts on visibility restore', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { WebGPURenderer } = await import('three/webgpu');
    const origImpl = (WebGPURenderer as any).getMockImplementation();
    let lostResolve!: (info: { reason: string; message: string }) => void;
    let initCalls = 0;
    (WebGPURenderer as any).mockImplementation(function () {
      initCalls += 1;
      const isFirst = initCalls === 1;
      return createMockRenderer({
        backend: {
          device: {
            lost: isFirst
              ? new Promise((res) => {
                  lostResolve = res;
                })
              : new Promise(() => {}),
          },
        },
      });
    });
    try {
      const { rerender, unmount } = render(<FractalCanvas {...defaultProps} isVisible={true} />);
      await act(async () => {
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      expect(initCalls).toBe(1);

      // Hide tab before device loss occurs
      rerender(<FractalCanvas {...defaultProps} isVisible={false} />);
      await act(async () => {
        lostResolve({ reason: 'unknown', message: 'OS reclaimed GPU' });
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });
      // Advance far past 1s + 2s + 4s backoff: no background retries should fire
      await act(async () => {
        vi.advanceTimersByTime(15_000);
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      expect(initCalls).toBe(1);

      // Restoring visibility triggers a single clean restart
      rerender(<FractalCanvas {...defaultProps} isVisible={true} />);
      await act(async () => {
        for (let i = 0; i < 12; i++) await Promise.resolve();
      });
      expect(initCalls).toBe(2);

      unmount();
    } finally {
      if (origImpl) (WebGPURenderer as any).mockImplementation(origImpl);
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('transitions settled -> interactive DPR before evaluating sticky F32 above 10k× and clears stalled GPU probes after timeout', async () => {
    const { FractalRenderSession, INTERACTIVE_GPU_PROBE_TIMEOUT_MS } = await import(
      '../engine/fractalRenderSession'
    );
    const { WebGPURenderer } = await import('three/webgpu');
    const origImpl = (WebGPURenderer as any).getMockImplementation();
    let resolveProbe!: () => void;
    const onSubmittedWorkDone = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveProbe = res;
        }),
    );
    const mockRenderer = createMockRenderer({
      backend: {
        isWebGLBackend: false,
        device: {
          queue: { onSubmittedWorkDone },
          features: new Set<string>(),
          limits: { maxTextureDimension2D: 8192 },
          lost: new Promise(() => {}),
        },
      },
    });
    (WebGPURenderer as any).mockImplementation(function () {
      return mockRenderer;
    });

    const rafCbs: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCbs.push(cb);
      return rafCbs.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
    const nowSpy = vi.spyOn(performance, 'now');
    let clock = 100;
    nowSpy.mockImplementation(() => clock);
    const origDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });

    try {
      const container = document.createElement('div');
      Object.defineProperty(container, 'clientWidth', { configurable: true, value: 1440 });
      Object.defineProperty(container, 'clientHeight', { configurable: true, value: 900 });
      const canvas = document.createElement('canvas');

      const seenMeta: Array<any> = [];
      const props = {
        ...defaultProps,
        fractalType: 0,
        cameraPosition: [0, 0, -0.0001] as [number, number, number],
        focusDist: 5 / 30_000, // 30k× (> 10k×, <= 80k×)
        forceInteractiveF32: true,
        interactiveResolutionScale: 0.25,
        settledResolutionScale: 1.0,
        isInteracting: false,
        isVisible: true,
        settleTimeRef: { current: 1.0 },
      };
      const callbacks = {
        onReadyChange: vi.fn(),
        onStatusChange: vi.fn(),
        onRetry: vi.fn(),
        onDprChange: vi.fn(),
        onFrameTime: vi.fn((_d: number, _m: boolean, meta?: any) => {
          seenMeta.push(meta);
        }),
      };

      const session = new FractalRenderSession(props as any, callbacks);
      const cleanup = session.attachCanvas(canvas, container);
      for (let i = 0; i < 12; i++) await Promise.resolve();

      // Force settled lastConfigured.dpr > 0.375 with SPLIT kernel active
      (session as any).df64KernelMode = 'split';
      (session as any).viewportSizer.isDprSettled = true;
      (session as any).viewportSizer.lastConfigured = {
        width: 1440,
        height: 900,
        dpr: 1.0,
        physW: 1440,
        physH: 900,
      };
      // Pre-warm f32 so sticky F32 can take effect immediately on Frame 1
      const entry = (session as any).pipelineManager.getOrCreateEntry(0);
      entry.f32InteractiveReady = true;
      entry.f32AccumReady = true;
      entry.df64InteractiveReady = true;
      entry.df64AccumReady = true;

      // Trigger a smoothing glide (isStillSmoothing = true, isInteracting = false)
      session.syncProps(
        {
          ...props,
          cameraPosition: [0, 0, -0.00012] as [number, number, number],
          isInteracting: false,
        } as any,
        callbacks,
      );
      clock = 116;
      (session as any).renderFrame(clock, false);

      // Frame 1 must have already dropped DPR <= 0.375 and used F32 (precisionMode === 0)
      expect((session as any).viewportSizer.lastConfigured.dpr).toBeLessThanOrEqual(0.375 + 1e-6);
      expect((session as any).pipelineManager.uniforms.uniformPrecisionMode.value).toBe(0);
      expect((session as any).interactiveGpuProbeInFlight).toBe(true);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(1);

      // Advance past INTERACTIVE_GPU_PROBE_TIMEOUT_MS without resolving probe -> next frame replaces it
      clock += INTERACTIVE_GPU_PROBE_TIMEOUT_MS + 50;
      (session as any).renderFrame(clock, false);
      expect(onSubmittedWorkDone).toHaveBeenCalledTimes(2);
      resolveProbe?.();

      cleanup();
      session.dispose();
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: origDpr });
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      nowSpy.mockRestore();
      if (origImpl) (WebGPURenderer as any).mockImplementation(origImpl);
    }
  });

  it('onFractalTypeChanged warms the target fractal precisionMode rather than stale previous df64 mode', async () => {
    const { FractalRenderSession } = await import('../engine/fractalRenderSession');
    const warmSpy = vi.fn();
    const session = new FractalRenderSession(
      {
        ...defaultProps,
        fractalType: 0,
        cameraPosition: [0, 0, -0.0001] as [number, number, number],
        focusDist: 5 / 30_000, // boot in df64 (precisionMode === 1)
        isVisible: true,
        settleTimeRef: { current: 0 },
      } as any,
      {
        onReadyChange: vi.fn(),
        onStatusChange: vi.fn(),
        onRetry: vi.fn(),
      },
    );
    expect(session.initialDf64).toBe(true);
    (session as any).isReady = true;
    (session as any).warmModeFn = warmSpy;

    // Switch to macro fractal 1 (focusDist = 5 -> target precisionMode === 0)
    session.syncProps(
      {
        ...defaultProps,
        fractalType: 1,
        cameraPosition: [0, 0, -5] as [number, number, number],
        focusDist: 5,
        isVisible: true,
        settleTimeRef: { current: 0 },
      } as any,
      {
        onReadyChange: vi.fn(),
        onStatusChange: vi.fn(),
        onRetry: vi.fn(),
      },
    );
    session.onFractalTypeChanged();

    expect(warmSpy).toHaveBeenCalledTimes(1);
    expect(warmSpy).toHaveBeenCalledWith(1, 0);
    session.dispose();
  });
});
