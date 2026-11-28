/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildDefaultViewState, type FractalViewState } from '../utils/debugBridge';
import { PWA_RELOAD_VIEW_STORAGE_KEY } from '../utils/pwa';
import { encodeViewHash } from '../utils/viewHistory';
import { clearStaleViewHash, readBootView, useViewPersistence } from './useViewPersistence';

describe('useViewPersistence', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('prefers PWA sessionStorage view over location.hash and clears stale hash without losing query params', () => {
    const sessionHash = encodeViewHash(4, buildDefaultViewState('4'));
    const urlHash = encodeViewHash(2, buildDefaultViewState('2'));
    window.sessionStorage.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, sessionHash);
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
    window.sessionStorage.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, savedHash);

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

    expect(window.sessionStorage.getItem(PWA_RELOAD_VIEW_STORAGE_KEY)).toBeNull();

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
});
