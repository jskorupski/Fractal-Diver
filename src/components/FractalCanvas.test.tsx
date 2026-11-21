/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import FractalCanvas, { calculateTargetDpr, getDprBounds } from './FractalCanvas';
import * as THREE from 'three';

function createMockRenderer(overrides: Record<string, any> = {}) {
  return {
    outputColorSpace: '',
    toneMapping: 0,
    init: vi.fn().mockResolvedValue(undefined),
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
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

// Mock WebGPURenderer & MeshBasicNodeMaterial
vi.mock('three/webgpu', () => {
  return {
    WebGPURenderer: vi.fn().mockImplementation(function () {
      return createMockRenderer();
    }),
    MeshBasicNodeMaterial: vi.fn().mockImplementation(function () {
      return {
        colorNode: null,
        dispose: vi.fn(),
      };
    }),
  };
});

// Mock TSL
vi.mock('three/tsl', () => ({
  uniform: vi.fn((val) => ({
    value: val,
    _raw: val,
  })),
  uv: vi.fn(),
  int: vi.fn((v) => v),
  wgslFn: vi.fn(() => vi.fn()),
}));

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
    expect(rendererMock.outputColorSpace).toBe(THREE.SRGBColorSpace);
    expect(rendererMock.toneMapping).toBe(THREE.ACESFilmicToneMapping);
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

    unmount();
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it('retries on init failure, measures containerRef on resize, and drives demand RAF smoothing + slow frames', async () => {
    vi.useFakeTimers();
    const { WebGPURenderer } = await import('three/webgpu');
    const { uniform } = await import('three/tsl');

    const rendererMock = createMockRenderer();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    (WebGPURenderer as any)
      .mockImplementationOnce(function () {
        return createMockRenderer({
          init: () => Promise.reject(new Error('No WebGPU adapter')),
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
    const resolutionUniform = resolutionUniforms[resolutionUniforms.length - 1];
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
    expect(onFrameTime).toHaveBeenLastCalledWith(0.016, true);

    runNextRaf(1766);
    expect(onFrameTime).toHaveBeenLastCalledWith(0.75, true);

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
    expect(onFrameTime).toHaveBeenLastCalledWith(1.0, false);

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
    expect(onFrameTime).toHaveBeenLastCalledWith(1 / 60, true);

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
    cancelSpy.mockRestore();
    rafSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
  });

  it('computes pixel-budget DPR across mobile, tablet, Retina desktop, and 1x displays', () => {
    expect(calculateTargetDpr(412, 915, 3.5, false)).toBe(1.5);
    expect(calculateTargetDpr(412, 915, 3.5, true)).toBe(2.25);

    expect(calculateTargetDpr(820, 1180, 2.0, false)).toBe(1);
    expect(calculateTargetDpr(820, 1180, 2.0, true)).toBe(1.5);

    expect(calculateTargetDpr(1728, 1117, 2.0, false)).toBe(1);
    expect(calculateTargetDpr(1728, 1117, 2.0, true)).toBe(1);

    expect(calculateTargetDpr(1920, 1080, 1.0, true)).toBe(1);
    expect(calculateTargetDpr(412, 915, 0, true)).toBe(1);
    expect(calculateTargetDpr(412, 915, Number.NaN, true)).toBe(1);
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

      // After 150ms idle settle, steps cleanly up to 2.25x
      await act(async () => {
        vi.advanceTimersByTime(110);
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

  it('computes getDprBounds and resolutionScale DPR steps across mobile and Retina desktops', () => {
    expect(getDprBounds(412, 915, 3.5, false)).toEqual({ minDpr: 1, maxDpr: 1.5 });
    expect(getDprBounds(412, 915, 3.5, true)).toEqual({ minDpr: 1, maxDpr: 2.25 });
    expect(calculateTargetDpr(412, 915, 3.5, false, 1.0)).toBe(1.5);
    expect(calculateTargetDpr(412, 915, 3.5, false, 0.85)).toBe(1.25);
    expect(calculateTargetDpr(412, 915, 3.5, false, 0.67)).toBe(1.0);
    expect(calculateTargetDpr(412, 915, 3.5, false, 0.25)).toBe(1.0);

    expect(getDprBounds(1728, 1117, 2.0, false)).toEqual({ minDpr: 0.75, maxDpr: 1 });
    expect(getDprBounds(1728, 1117, 2.0, true)).toEqual({ minDpr: 1, maxDpr: 1 });
    expect(calculateTargetDpr(1728, 1117, 2.0, false, 1.0)).toBe(1.0);
    expect(calculateTargetDpr(1728, 1117, 2.0, false, 0.75)).toBe(0.75);
    expect(calculateTargetDpr(1728, 1117, 2.0, false, 0.4)).toBe(0.75);
    expect(calculateTargetDpr(1728, 1117, 2.0, true, 0.5)).toBe(1.0);
  });

  it('reconfigures DPR when interactiveResolutionScale drops and fires onDprChange', async () => {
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
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.25);
      expect(onDprChange).toHaveBeenLastCalledWith(1.25);

      rerender(
        <FractalCanvas
          {...defaultProps}
          isInteracting={true}
          interactiveResolutionScale={0.67}
          onDprChange={onDprChange}
        />,
      );
      expect(rendererMock.setPixelRatio).toHaveBeenLastCalledWith(1.0);
      expect(onDprChange).toHaveBeenLastCalledWith(1.0);

      unmount();
    } finally {
      if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
      else delete (window as any).devicePixelRatio;
      if (origWidth) Object.defineProperty(window, 'innerWidth', origWidth);
      if (origHeight) Object.defineProperty(window, 'innerHeight', origHeight);
    }
  });
});
