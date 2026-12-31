/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import type { FractalViewState } from '../utils/debugBridge';
import type { WallpaperScreenshotProps } from '../utils/screenshot';

const mockTakeWallpaperScreenshot = vi.fn<(opts: WallpaperScreenshotProps) => Promise<void>>();

vi.mock('../utils/screenshot', () => ({
  takeWallpaperScreenshot: (opts: WallpaperScreenshotProps) => mockTakeWallpaperScreenshot(opts),
}));

import { useWallpaperExport } from './useWallpaperExport';

const makeView = (overrides: Partial<FractalViewState> = {}): FractalViewState => ({
  position: [0, 0, -4],
  focusDist: 4,
  zoom: 1.25,
  offset: { x: 0, y: 0, z: 0 } as any,
  rotation: { x: 0, y: 0, z: 0, w: 1 } as any,
  parameters: { qualityOffset: 1.5, param1: 8, param2: 0, param3: 0 },
  slicer: { enabled: false, offset: 0, axis: 2 },
  renderConfig: DEFAULT_RENDER_CONFIG,
  ...overrides,
});

describe('useWallpaperExport', () => {
  const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');
  const origCanShare = Object.getOwnPropertyDescriptor(navigator, 'canShare');
  const origRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    vi.useFakeTimers();
    mockTakeWallpaperScreenshot.mockReset();
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    if (origShare) Object.defineProperty(navigator, 'share', origShare);
    else delete (navigator as { share?: unknown }).share;
    if (origCanShare) Object.defineProperty(navigator, 'canShare', origCanShare);
    else delete (navigator as { canShare?: unknown }).canShare;
    URL.revokeObjectURL = origRevoke;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const baseOptions = {
    fractalType: 0,
    currentView: makeView(),
    settledIterations: 16,
    settledSteps: 600,
    interactiveSteps: 120,
    interactiveEpsilon: 0.0005,
    settledEpsilon: 0.0001,
    targetFocalLength: 2.0,
    useFma: true,
  };

  it('guards double invocation, passes Fly export-aspect focalLength and useFma, and restores focus', async () => {
    let resolveExport!: () => void;
    mockTakeWallpaperScreenshot.mockImplementation(
      () =>
        new Promise<void>((res) => {
          resolveExport = res;
        }),
    );

    const triggerBtn = document.createElement('button');
    document.body.appendChild(triggerBtn);
    triggerBtn.focus();

    const { result } = renderHook(() =>
      useWallpaperExport({ ...baseOptions, navMode: 'fly' }),
    );
    const overlay = document.createElement('div');
    overlay.tabIndex = -1;
    const overlayFocusSpy = vi.spyOn(overlay, 'focus');
    result.current.captureOverlayRef.current = overlay;

    let firstPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.handleScreenshot();
      // Second call while capturing must be ignored
      await result.current.handleScreenshot();
      await Promise.resolve();
    });

    expect(result.current.isCapturing).toBe(true);
    expect(overlayFocusSpy).toHaveBeenCalledTimes(1);
    expect(mockTakeWallpaperScreenshot).toHaveBeenCalledTimes(1);
    const calledOpts = mockTakeWallpaperScreenshot.mock.calls[0][0];
    expect(calledOpts.useFma).toBe(true);
    expect(calledOpts.focalLength).not.toBe(baseOptions.targetFocalLength);

    await act(async () => {
      resolveExport();
      await firstPromise;
    });

    expect(result.current.isCapturing).toBe(false);
    expect(document.activeElement).toBe(triggerBtn);
    document.body.removeChild(triggerBtn);
  });

  it('differentiates chunk-load errors from generic GPU errors, replaces timers, and auto-dismisses after 5s', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockTakeWallpaperScreenshot.mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'));
    const { result } = renderHook(() => useWallpaperExport(baseOptions));

    await act(async () => {
      await result.current.handleScreenshot();
    });
    expect(result.current.captureError).toMatch(/reload the page/i);

    // Second error replaces the first 5s timer
    mockTakeWallpaperScreenshot.mockRejectedValueOnce(new Error('GPU boom'));
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await result.current.handleScreenshot();
    });
    expect(result.current.captureError).toMatch(/WebGPU unavailable or GPU busy/i);

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.captureError).toMatch(/WebGPU unavailable or GPU busy/i);

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.captureError).toBeNull();
    errSpy.mockRestore();
  });

  it('handles deferred iOS save: AbortError keeps prompt open, share success clears & revokes, unmount revokes', async () => {
    const shareMock = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'share', { value: shareMock, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: vi.fn(() => true), configurable: true });

    const save = {
      blob: new Blob(['jpg'], { type: 'image/jpeg' }),
      filename: 'fractal.jpg',
      url: 'blob:fractal-1',
    };
    mockTakeWallpaperScreenshot.mockImplementation(async (opts) => {
      opts.onDeferredSave?.(save);
    });

    const { result, unmount } = renderHook(() => useWallpaperExport(baseOptions));
    await act(async () => {
      await result.current.handleScreenshot();
    });
    expect(result.current.pendingSave).toEqual(save);

    // AbortError keeps pendingSave open and does not revoke URL
    await act(async () => {
      await result.current.savePendingWallpaper();
    });
    expect(result.current.pendingSave).toEqual(save);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    // Successful share clears pendingSave and revokes URL
    await act(async () => {
      await result.current.savePendingWallpaper();
    });
    expect(result.current.pendingSave).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fractal-1');

    // Re-trigger and unmount -> revokes un-saved blob URL
    const save2 = { ...save, url: 'blob:fractal-2' };
    mockTakeWallpaperScreenshot.mockImplementationOnce(async (opts) => {
      opts.onDeferredSave?.(save2);
    });
    await act(async () => {
      await result.current.handleScreenshot();
    });
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fractal-2');
  });

  it('falls back to synchronous mounted anchor download when navigator.share is unavailable and revokes after 10s', async () => {
    delete (navigator as { share?: unknown }).share;
    delete (navigator as { canShare?: unknown }).canShare;

    const save = {
      blob: new Blob(['jpg'], { type: 'image/jpeg' }),
      filename: 'fallback.jpg',
      url: 'blob:fallback',
    };
    mockTakeWallpaperScreenshot.mockImplementationOnce(async (opts) => {
      opts.onDeferredSave?.(save);
    });

    const clickOrder: string[] = [];
    const origAppend = document.body.appendChild.bind(document.body);
    const origRemove = document.body.removeChild.bind(document.body);
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document.body, 'appendChild').mockImplementation((node: Node) => {
      if ((node as HTMLElement).tagName === 'A') clickOrder.push('append');
      return origAppend(node);
    });
    vi.spyOn(document.body, 'removeChild').mockImplementation((node: Node) => {
      if ((node as HTMLElement).tagName === 'A') clickOrder.push('remove');
      return origRemove(node);
    });
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') {
        el.click = () => clickOrder.push('click');
      }
      return el;
    });

    const { result } = renderHook(() => useWallpaperExport(baseOptions));
    await act(async () => {
      await result.current.handleScreenshot();
    });
    await act(async () => {
      await result.current.savePendingWallpaper();
    });

    expect(clickOrder).toEqual(['append', 'click', 'remove']);
    expect(result.current.pendingSave).toBeNull();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:fallback');

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fallback');
  });

  it('revokes deferred save immediately when export finishes after unmount', async () => {
    let finishExport!: (opts: WallpaperScreenshotProps) => void;
    let capturedOpts!: WallpaperScreenshotProps;
    mockTakeWallpaperScreenshot.mockImplementationOnce(
      (opts) =>
        new Promise<void>((res) => {
          capturedOpts = opts;
          finishExport = () => res();
        }),
    );

    const { result, unmount } = renderHook(() => useWallpaperExport(baseOptions));
    let exportPromise!: Promise<void>;
    await act(async () => {
      exportPromise = result.current.handleScreenshot();
      await Promise.resolve();
    });
    unmount();

    capturedOpts.onDeferredSave?.({
      blob: new Blob(['x'], { type: 'image/jpeg' }),
      filename: 'late.jpg',
      url: 'blob:late',
    });
    finishExport(capturedOpts);
    await exportPromise;

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:late');
  });
});
