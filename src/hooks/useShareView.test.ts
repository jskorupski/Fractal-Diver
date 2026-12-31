/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildDefaultViewState, type FractalViewState } from '../utils/debugBridge';
import { useShareView } from './useShareView';

describe('useShareView', () => {
  const origMatchMedia = window.matchMedia;
  const origShareDesc = Object.getOwnPropertyDescriptor(navigator, 'share');
  const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const origStandaloneDesc = Object.getOwnPropertyDescriptor(navigator, 'standalone');
  const origExecCommand = (document as unknown as { execCommand?: unknown }).execCommand;

  let isStandaloneMock = false;
  let isCoarseMock = false;

  beforeEach(() => {
    isStandaloneMock = false;
    isCoarseMock = false;
    window.history.replaceState(null, '', '/?utm_source=test');
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches:
        query === '(display-mode: standalone)'
          ? isStandaloneMock
          : query === '(pointer: coarse)'
            ? isCoarseMock
            : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/');
    window.matchMedia = origMatchMedia;
    if (origShareDesc) Object.defineProperty(navigator, 'share', origShareDesc);
    else delete (navigator as unknown as Record<string, unknown>).share;
    if (origClipboardDesc) Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
    else delete (navigator as unknown as Record<string, unknown>).clipboard;
    if (origStandaloneDesc) Object.defineProperty(navigator, 'standalone', origStandaloneDesc);
    (document as unknown as { execCommand?: unknown }).execCommand = origExecCommand;
  });

  function setupHook() {
    const viewsRef: { current: Record<number, FractalViewState> } = {
      current: { 0: buildDefaultViewState('0') },
    };
    const typeRef = { current: 0 };
    return renderHook(() =>
      useShareView({ fractalTypeRef: typeRef, fractalViewsRef: viewsRef }),
    );
  }

  it('prefers clipboard on desktop even when navigator.share exists and strips query params', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const nativeShare = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare });

    const { result } = setupHook();
    await act(async () => {
      await result.current.handleCopyShareLink();
    });

    expect(nativeShare).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledTimes(1);
    const url = writeText.mock.calls[0][0] as string;
    expect(url).toContain('#v=');
    expect(url).not.toContain('utm_source');
    expect(window.location.search).toBe('?utm_source=test');
    expect(window.location.hash.startsWith('#v=')).toBe(true);
    expect(result.current.shareState).toBe('copied');
    expect(result.current.shareText).toBe('Copied');
  });

  it('preserves window.location.hash in standalone PWA mode and uses navigator.share on coarse pointers', async () => {
    isStandaloneMock = true;
    isCoarseMock = true;
    window.history.replaceState(null, '', '/');

    const writeText = vi.fn().mockResolvedValue(undefined);
    const nativeShare = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: nativeShare });

    const { result } = setupHook();
    await act(async () => {
      await result.current.handleCopyShareLink();
    });
    expect(window.location.hash).toBe('');
    expect(nativeShare).toHaveBeenCalledTimes(1);
    expect(result.current.shareState).toBe('shared');

    nativeShare.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await act(async () => {
      await result.current.handleCopyShareLink();
    });
    expect(writeText).not.toHaveBeenCalled();

    // Cancelled share sheet must NOT mutate browser URL bar on non-standalone coarse pointer
    isStandaloneMock = false;
    window.history.replaceState(null, '', '/?q=keep');
    nativeShare.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await act(async () => {
      await result.current.handleCopyShareLink();
    });
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?q=keep');
    isStandaloneMock = true;

    nativeShare.mockRejectedValueOnce(new Error('Share unavailable'));
    await act(async () => {
      await result.current.handleCopyShareLink();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(result.current.shareState).toBe('copied');
  });

  it('opens fallbackShareUrl when clipboard and execCommand both fail and resets after timeout', async () => {
    delete (navigator as unknown as Record<string, unknown>).share;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(false);
    vi.useFakeTimers();

    const { result } = setupHook();
    await act(async () => {
      await result.current.handleCopyShareLink();
    });

    expect(result.current.shareState).toBe('failed');
    expect(result.current.shareText).toBe('Link Ready');
    expect(result.current.fallbackShareUrl).toContain('#v=');

    act(() => {
      result.current.closeFallbackShare();
      vi.advanceTimersByTime(2005);
    });
    expect(result.current.fallbackShareUrl).toBeNull();
    expect(result.current.shareState).toBe('idle');
  });

  it('encodes fly navMode, prevents Escape propagation from fallback popover, and skips hidden shareButtonRef on mobile', async () => {
    delete (navigator as unknown as Record<string, unknown>).share;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(false);

    const hiddenShareBtn = document.createElement('button');
    hiddenShareBtn.style.display = 'none';
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'more-menu-button');
    document.body.append(hiddenShareBtn, moreBtn);

    try {
      const viewsRef: { current: Record<number, FractalViewState> } = {
        current: { 0: buildDefaultViewState('0') },
      };
      const typeRef = { current: 0 };
      const navModeRef: { current: 'inspect' | 'fly' } = { current: 'fly' };
      const { result } = renderHook(() =>
        useShareView({ fractalTypeRef: typeRef, fractalViewsRef: viewsRef, navModeRef }),
      );
      result.current.shareButtonRef.current = hiddenShareBtn;

      await act(async () => {
        await result.current.handleCopyShareLink();
      });

      const sharedUrl = result.current.fallbackShareUrl!;
      const token = sharedUrl.split('#v=')[1];
      const payload = JSON.parse(atob(token.replace(/-/g, '+').replace(/_/g, '/')));
      expect(payload.m).toBe(1);

      // Switching back to Inspect must omit `m` even if activeView carried stale navMode: 'fly'
      viewsRef.current[0] = {
        ...viewsRef.current[0],
        navMode: 'fly',
      } as FractalViewState;
      navModeRef.current = 'inspect';
      await act(async () => {
        await result.current.handleCopyShareLink();
      });
      const inspectUrl = result.current.fallbackShareUrl!;
      const inspectToken = inspectUrl.split('#v=')[1];
      const inspectPayload = JSON.parse(atob(inspectToken.replace(/-/g, '+').replace(/_/g, '/')));
      expect(inspectPayload.m).toBeUndefined();

      const escEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      act(() => {
        window.dispatchEvent(escEvent);
      });
      expect(escEvent.defaultPrevented).toBe(true);
      expect(result.current.fallbackShareUrl).toBeNull();
      expect(document.activeElement).toBe(moreBtn);
    } finally {
      hiddenShareBtn.remove();
      moreBtn.remove();
    }
  });

  it('guards concurrent share clicks, handles execCommand success/throw, and ignores post-unmount resolves', async () => {
    delete (navigator as unknown as Record<string, unknown>).share;
    let resolveClip!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClip = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    const { result, unmount } = setupHook();
    let firstPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.handleCopyShareLink();
      await result.current.handleCopyShareLink();
    });
    expect(writeText).toHaveBeenCalledTimes(1);

    // Unmount before clipboard resolves — must not throw or flip state
    unmount();
    await act(async () => {
      resolveClip();
      await firstPromise;
    });

    // execCommand('copy') success path restores focus to shareButtonRef
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(true);
    const shareBtn = document.createElement('button');
    document.body.append(shareBtn);
    try {
      const hook2 = setupHook();
      hook2.result.current.shareButtonRef.current = shareBtn;
      await act(async () => {
        await hook2.result.current.handleCopyShareLink();
      });
      expect(hook2.result.current.shareState).toBe('copied');
      expect(document.activeElement).toBe(shareBtn);

      // execCommand throw falls back to manual popover cleanly
      (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => {
        throw new Error('blocked');
      });
      await act(async () => {
        await hook2.result.current.handleCopyShareLink();
      });
      expect(hook2.result.current.shareState).toBe('failed');
      expect(hook2.result.current.fallbackShareUrl).toContain('#v=');
    } finally {
      shareBtn.remove();
    }
  });
});
