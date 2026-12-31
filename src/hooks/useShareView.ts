/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FRACTAL_NAMES } from '../constants/fractals';
import type { FractalViewState } from '../utils/debugBridge';
import { isStandaloneDisplayMode } from '../utils/pwa';
import { type ViewNavMode, encodeViewHash } from '../utils/viewHistory';

const SHARE_UI: Record<'idle' | 'copied' | 'shared' | 'failed', readonly [string, string]> = {
  idle: ['Share', 'Share view link'],
  copied: ['Copied', 'Copied shareable view link'],
  shared: ['Shared', 'Shared view link'],
  failed: ['Link Ready', 'Copy failed — view link ready'],
};

interface UseShareViewOptions {
  fractalTypeRef: React.MutableRefObject<number>;
  fractalViewsRef: React.MutableRefObject<Record<number, FractalViewState>>;
  navModeRef?: React.MutableRefObject<ViewNavMode>;
}

/**
 * Handles `#v=` URL hash serialization, standalone PWA URL preservation, touch Web Share API,
 * async clipboard copy + `execCommand` fallback, and manual read-only fallback popover.
 */
export function useShareView({ fractalTypeRef, fractalViewsRef, navModeRef }: UseShareViewOptions) {
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'shared' | 'failed'>('idle');
  const [fallbackShareUrl, setFallbackShareUrl] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState<string>('');

  const shareButtonRef = useRef<HTMLButtonElement | null>(null);
  const fallbackShareInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const isSharingRef = useRef<boolean>(false);
  const lastAnnouncementRef = useRef<string>('');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const focusShareRestoreTarget = useCallback((prevActive?: HTMLElement | null) => {
    const isVisibleFocusable = (el: HTMLElement | null | undefined): el is HTMLElement => {
      if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
      return typeof window === 'undefined' || window.getComputedStyle(el).display !== 'none';
    };
    if (isVisibleFocusable(shareButtonRef.current)) {
      shareButtonRef.current.focus();
      return;
    }
    if (isVisibleFocusable(prevActive)) {
      prevActive.focus();
      return;
    }
    const moreBtn =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLElement>('[data-testid="more-menu-button"]')
        : null;
    if (isVisibleFocusable(moreBtn)) {
      moreBtn.focus();
    }
  }, []);

  useEffect(() => {
    if (!fallbackShareUrl) return;
    fallbackShareInputRef.current?.focus();
    fallbackShareInputRef.current?.select();
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setFallbackShareUrl(null);
        focusShareRestoreTarget();
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [fallbackShareUrl, focusShareRestoreTarget]);

  const closeFallbackShare = useCallback(() => {
    setFallbackShareUrl(null);
    focusShareRestoreTarget();
  }, [focusShareRestoreTarget]);

  const handleCopyShareLink = useCallback(async () => {
    if (isSharingRef.current) return;
    const activeType = fractalTypeRef.current;
    const activeView = fractalViewsRef.current[activeType];
    if (!activeView) return;

    isSharingRef.current = true;
    try {
      const hash = encodeViewHash(activeType, {
        ...activeView,
        ...(navModeRef?.current === 'fly' ? { navMode: 'fly' as const } : {}),
      });
      const win = typeof window !== 'undefined' ? window : null;
      const shareUrl = win
        ? win.location.origin && win.location.origin !== 'null'
          ? `${win.location.origin}${win.location.pathname}${hash}`
          : win.location.protocol === 'file:'
            ? `${win.location.href.split('#')[0].split('?')[0]}${hash}`
            : hash
        : hash;

      const announceShare = (nextState: 'copied' | 'shared' | 'failed', message: string) => {
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        setShareState(nextState);
        const msg = message === lastAnnouncementRef.current ? `${message}\u00A0` : message;
        lastAnnouncementRef.current = msg;
        setCopyAnnouncement(msg);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          if (!isMountedRef.current) return;
          setShareState('idle');
          setCopyAnnouncement('');
        }, 2000);
      };

      const isStandalone = isStandaloneDisplayMode();
      const syncBrowserUrl = () => {
        if (win && !isStandalone) {
          try {
            win.history.replaceState(null, '', `${win.location.pathname}${win.location.search}${hash}`);
          } catch {
            // Ignore history restrictions in sandboxed/opaque origins
          }
        }
      };

      if (typeof navigator.share === 'function' && win?.matchMedia?.('(pointer: coarse)').matches) {
        try {
          await navigator.share({
            title: `Fractal Diver — ${FRACTAL_NAMES[String(activeType)] ?? '3D Fractal'}`,
            url: shareUrl,
          });
          if (!isMountedRef.current) return;
          syncBrowserUrl();
          setFallbackShareUrl(null);
          announceShare('shared', 'Shared');
          return;
        } catch (err) {
          if (!isMountedRef.current || (err as { name?: string } | null)?.name === 'AbortError') {
            return;
          }
        }
      }

      syncBrowserUrl();

      let ok = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(shareUrl);
          ok = true;
        }
      } catch {
        ok = false;
      }

      if (!isMountedRef.current) return;

      if (!ok) {
        const prevActive = document.activeElement as HTMLElement | null;
        const field = document.createElement('textarea');
        try {
          field.value = shareUrl;
          field.setAttribute('readonly', '');
          field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
          document.body.append(field);
          field.select();
          ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        } catch {
          ok = false;
        } finally {
          field.remove();
          if (ok) {
            focusShareRestoreTarget(prevActive);
          }
        }
      }

      if (ok) {
        setFallbackShareUrl(null);
        announceShare('copied', 'Copied');
      } else {
        setFallbackShareUrl(shareUrl);
        announceShare('failed', 'Copy failed');
      }
    } finally {
      isSharingRef.current = false;
    }
  }, [focusShareRestoreTarget, fractalTypeRef, fractalViewsRef, navModeRef]);

  const [shareText, shareAriaLabel] = SHARE_UI[shareState];

  return {
    shareState,
    shareText,
    shareAriaLabel,
    fallbackShareUrl,
    copyAnnouncement,
    shareButtonRef,
    fallbackShareInputRef,
    handleCopyShareLink,
    closeFallbackShare,
  };
}
