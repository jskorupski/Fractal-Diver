/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it, vi } from 'vitest';
import {
  hasRendererFeature,
  initRenderTargetSafe,
  safeDisposeRenderer,
  stopInternalAnimationLoop,
  updateRendererNodeFrame,
} from './threeWebGpuInterop';

describe('stopInternalAnimationLoop', () => {
  it('stops _animation and neutralizes subsequent start() calls from renderer.render()', () => {
    const startSpy = vi.fn();
    const stopSpy = vi.fn();
    const renderer = {
      _animation: {
        start: startSpy,
        stop: stopSpy,
      },
    };

    stopInternalAnimationLoop(renderer);
    expect(stopSpy).toHaveBeenCalledTimes(1);

    // Three.js >= 0.187 invokes this._animation.start() inside Renderer.render()
    renderer._animation.start();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it('safely ignores nullish renderers or missing _animation handles', () => {
    expect(() => stopInternalAnimationLoop(null)).not.toThrow();
    expect(() => stopInternalAnimationLoop(undefined)).not.toThrow();
    expect(() => stopInternalAnimationLoop({})).not.toThrow();
  });

  it('syncs renderer.info.frame with nodeFrame.frameId on updateRendererNodeFrame', () => {
    const nodeFrame = {
      frameId: 0,
      update: vi.fn(() => {
        nodeFrame.frameId += 1;
      }),
    };
    const renderer = {
      _nodes: { nodeFrame },
      info: { frame: 0 },
    };

    updateRendererNodeFrame(renderer);
    expect(nodeFrame.update).toHaveBeenCalledTimes(1);
    expect(renderer.info.frame).toBe(1);
  });

  it('guards hasRendererFeature and initRenderTargetSafe before renderer initialization resolves', () => {
    const uninitRenderer = {
      initialized: false,
      _initialized: false,
      hasFeature: vi.fn(() => {
        throw new Error('called before init');
      }),
      initRenderTarget: vi.fn(() => {
        throw new Error('called before init');
      }),
      backend: {
        device: {
          features: new Set(['float32-filterable']),
        },
      },
    };

    expect(hasRendererFeature(uninitRenderer, 'float32-filterable')).toBe(true);
    expect(uninitRenderer.hasFeature).not.toHaveBeenCalled();
    expect(() => initRenderTargetSafe(uninitRenderer, {} as any)).not.toThrow();
    expect(uninitRenderer.initRenderTarget).not.toHaveBeenCalled();
  });

  it('catches async dispose Promises and handles sync/uninitialized renderers safely', async () => {
    const rejectingInitRenderer = {
      initialized: true,
      dispose: vi.fn(() => Promise.reject(new Error('dispose error'))),
    };
    await expect(safeDisposeRenderer(rejectingInitRenderer)).resolves.toBeUndefined();

    const rejectingUninitRenderer = {
      initialized: false,
      _animation: { dispose: vi.fn() },
      backend: { dispose: vi.fn(() => Promise.reject(new Error('null renderer'))) },
    };
    await expect(safeDisposeRenderer(rejectingUninitRenderer)).resolves.toBeUndefined();
    expect(rejectingUninitRenderer._animation.dispose).toHaveBeenCalledTimes(1);
  });
});
