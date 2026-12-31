/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildDefaultViewState, type FractalViewState } from '../utils/debugBridge';
import * as pwa from '../utils/pwa';
import { createWaypoint, decodeViewHash, encodeViewHash, type ViewWaypoint } from '../utils/viewHistory';
import { clearStaleViewHash, readBootView, useViewPersistence } from './useViewPersistence';

vi.mock('../utils/pwa', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/pwa')>();
  return {
    ...actual,
    setPwaReloadHooks: vi.fn(actual.setPwaReloadHooks),
  };
});

describe('useViewPersistence', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('prefers PWA sessionStorage view over location.hash and clears stale hash without losing query params', () => {
    const sessionHash = encodeViewHash(4, buildDefaultViewState('4'));
    const urlHash = encodeViewHash(2, buildDefaultViewState('2'));
    window.sessionStorage.setItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY, sessionHash);
    window.history.replaceState(null, '', `/?utm_source=audit${urlHash}`);

    const boot = readBootView();
    expect(boot.bootedFromSession).toBe(true);
    expect(boot.bootView?.fractalType).toBe(4);

    clearStaleViewHash();
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?utm_source=audit');
  });

  it('clears sessionStorage key on mount and restores views on hashchange events', () => {
    const view0 = buildDefaultViewState('0');
    const savedHash = encodeViewHash(4, buildDefaultViewState('4'));
    window.sessionStorage.setItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY, savedHash);

    const fractalTypeRef = { current: 0 };
    const fractalViewsRef = { current: { 0: view0 } as Record<number, FractalViewState> };
    const isCapturingRef = { current: false };
    const pushViewToHistory = vi.fn();
    const restoreDecodedView = vi.fn();

    renderHook(() =>
      useViewPersistence({
        bootedFromSession: true,
        fractalTypeRef,
        fractalViewsRef,
        isCapturingRef,
        pushViewToHistory,
        restoreDecodedView,
      }),
    );

    expect(window.sessionStorage.getItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY)).toBeNull();

    const juliaHash = encodeViewHash(2, buildDefaultViewState('2'));
    window.history.replaceState(null, '', `/${juliaHash}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(pushViewToHistory).toHaveBeenCalledWith(0, view0);
    expect(restoreDecodedView).toHaveBeenCalledWith(
      2,
      expect.objectContaining({
        parameters: expect.any(Object),
        slicer: expect.any(Object),
      }),
    );
  });

  it('invokes onBeforeRestore (stopFlyHold) on same-fractal hashchange', () => {
    const view0 = buildDefaultViewState('0');
    const fractalTypeRef = { current: 0 };
    const fractalViewsRef = { current: { 0: view0 } as Record<number, FractalViewState> };
    const isCapturingRef = { current: false };
    const pushViewToHistory = vi.fn();
    const restoreDecodedView = vi.fn();
    const onBeforeRestore = vi.fn();

    renderHook(() =>
      useViewPersistence({
        bootedFromSession: false,
        fractalTypeRef,
        fractalViewsRef,
        isCapturingRef,
        pushViewToHistory,
        restoreDecodedView,
        onBeforeRestore,
      }),
    );

    const movedView0 = {
      ...view0,
      position: [0.1, 0.2, -1.5] as [number, number, number],
      focusDist: 1.5,
    };
    window.history.replaceState(null, '', `/${encodeViewHash(0, movedView0)}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(onBeforeRestore).toHaveBeenCalledTimes(1);
    expect(restoreDecodedView).toHaveBeenCalledWith(0, expect.objectContaining({ focusDist: 1.5 }));
  });

  it('skips pushing curView on hashchange when decoded view matches adjacent Undo/Redo waypoint', () => {
    const view0 = buildDefaultViewState('0');
    const view4 = buildDefaultViewState('4');
    const fractalTypeRef = { current: 0 };
    const fractalViewsRef = { current: { 0: view0, 4: view4 } as Record<number, FractalViewState> };
    const isCapturingRef = { current: false };
    const viewHistoryRef = { current: [createWaypoint(4, view4)] as ViewWaypoint[] };
    const redoHistoryRef = { current: [] as ViewWaypoint[] };
    const pushViewToHistory = vi.fn();
    const restoreDecodedView = vi.fn();

    renderHook(() =>
      useViewPersistence({
        bootedFromSession: false,
        fractalTypeRef,
        fractalViewsRef,
        isCapturingRef,
        viewHistoryRef,
        redoHistoryRef,
        pushViewToHistory,
        restoreDecodedView,
      }),
    );

    window.history.replaceState(null, '', `/${encodeViewHash(4, view4)}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(pushViewToHistory).not.toHaveBeenCalled();
    expect(restoreDecodedView).toHaveBeenCalledWith(4, expect.any(Object));
  });

  it('registers PWA reload hooks that block during capture, serialize Fly view to sessionStorage, handle quota errors, and clear on unmount', () => {
    const setHooksMock = vi.mocked(pwa.setPwaReloadHooks);
    setHooksMock.mockClear();

    const view0 = buildDefaultViewState('0');
    const fractalTypeRef = { current: 0 };
    const fractalViewsRef = { current: { 0: view0 } as Record<number, FractalViewState> };
    const isCapturingRef = { current: true };
    const navModeRef = { current: 'fly' as const };

    const { unmount } = renderHook(() =>
      useViewPersistence({
        bootedFromSession: false,
        fractalTypeRef,
        fractalViewsRef,
        isCapturingRef,
        navModeRef,
        pushViewToHistory: vi.fn(),
        restoreDecodedView: vi.fn(),
      }),
    );

    const hooks = setHooksMock.mock.calls[setHooksMock.mock.calls.length - 1][0]!;
    expect(hooks.canReload?.()).toBe(false);
    isCapturingRef.current = false;
    expect(hooks.canReload?.()).toBe(true);

    hooks.beforeReload?.();
    const saved = window.sessionStorage.getItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY);
    expect(saved).toContain('#v=');
    expect(decodeViewHash(saved!)?.navMode).toBe('fly');

    // Quota/security error does not throw
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => hooks.beforeReload?.()).not.toThrow();

    // Missing activeView is a safe no-op
    fractalTypeRef.current = 99;
    window.sessionStorage.removeItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY);
    hooks.beforeReload?.();
    expect(window.sessionStorage.getItem(pwa.PWA_RELOAD_VIEW_STORAGE_KEY)).toBeNull();

    unmount();
    expect(setHooksMock).toHaveBeenLastCalledWith(null);
  });
});
