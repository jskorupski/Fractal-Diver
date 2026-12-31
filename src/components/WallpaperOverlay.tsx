/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef } from 'react';
import { Icon } from './Icons';

interface WallpaperOverlayProps {
  isCapturing: boolean;
  captureDims: { finalWidth: number; finalHeight: number } | null;
  captureOverlayRef: React.RefObject<HTMLDivElement | null>;
  captureError: string | null;
  onDismissCaptureError: () => void;
  pendingSave?: { filename: string; url: string } | null;
  onSavePendingWallpaper?: () => void;
  onDismissPendingSave?: () => void;
}

/** Modal wallpaper rendering indicator, iOS deferred-save prompt, and dismissible error alert banner. */
export const WallpaperOverlay: React.FC<WallpaperOverlayProps> = ({
  isCapturing,
  captureDims,
  captureOverlayRef,
  captureError,
  onDismissCaptureError,
  pendingSave,
  onSavePendingWallpaper,
  onDismissPendingSave,
}) => {
  const readyDialogRef = useRef<HTMLDivElement | null>(null);
  const saveBtnRef = useRef<HTMLButtonElement | null>(null);
  const dismissPendingRef = useRef(onDismissPendingSave);
  dismissPendingRef.current = onDismissPendingSave;
  const readyOpen = !isCapturing && Boolean(pendingSave);

  useEffect(() => {
    if (!readyOpen) return;
    saveBtnRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissPendingRef.current?.();
      } else if (e.key === 'Tab' && readyDialogRef.current) {
        const focusables = Array.from(
          readyDialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled)'),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!readyDialogRef.current.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [readyOpen]);

  return (
  <>
    {isCapturing && (
      <div
        ref={captureOverlayRef}
        data-nosnippet=""
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-busy="true"
        aria-labelledby="capture-overlay-title"
        className="fixed inset-0 z-[60] flex items-center justify-center fd-backdrop outline-none p-4"
      >
        <div className="fd-surface-dialog px-8 py-7 flex flex-col items-center text-center max-w-sm w-full">
          <Icon name="spinner" size={44} className="fd-accent-text animate-spin motion-reduce:animate-none mb-5" />
          <h2 id="capture-overlay-title" className="font-serif text-2xl font-normal fd-ink mb-1.5">
            Rendering Wallpaper
          </h2>
          <p className="font-sans text-[11px] uppercase tracking-widest fd-muted tabular-nums">
            {captureDims
              ? `${captureDims.finalWidth} × ${captureDims.finalHeight} px`
              : 'Native Resolution'}
          </p>
        </div>
      </div>
    )}

    {readyOpen && (
      <div
        ref={readyDialogRef}
        data-testid="wallpaper-ready-dialog"
        data-nosnippet=""
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-ready-title"
        className="fixed inset-0 z-[60] flex items-center justify-center fd-backdrop outline-none p-4"
      >
        <div className="fd-surface-dialog px-8 py-7 flex flex-col items-center text-center max-w-sm w-full">
          <h2 id="capture-ready-title" className="font-serif text-2xl font-normal fd-ink mb-1.5">
            Wallpaper Ready
          </h2>
          <p className="font-sans text-[11px] uppercase tracking-widest fd-muted tabular-nums">
            {captureDims
              ? `${captureDims.finalWidth} × ${captureDims.finalHeight} px`
              : 'Native Resolution'}
          </p>
          <div className="flex items-center justify-center gap-2 mt-5">
            <button
              ref={saveBtnRef}
              type="button"
              onClick={onSavePendingWallpaper}
              className="fd-focus fd-pill-btn min-h-11 sm:min-h-9 px-4 py-2 text-xs"
            >
              Save Wallpaper
            </button>
            <button
              type="button"
              onClick={onDismissPendingSave}
              className="fd-focus fd-icon-btn w-11 h-11 sm:w-8 sm:h-8 fd-muted"
              aria-label="Close wallpaper save dialog"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
      </div>
    )}

    {captureError && (
      <div
        role="alert"
        data-testid="capture-error-alert"
        data-nosnippet=""
        className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] flex items-center gap-2.5 px-4 py-2.5 fd-surface-panel fd-panel-error text-rose-200 text-xs"
      >
        <span>{captureError}</span>
        <button
          type="button"
          onClick={onDismissCaptureError}
          aria-label="Dismiss wallpaper error"
          className="fd-focus fd-icon-btn w-11 h-11 sm:w-8 sm:h-8 text-rose-200"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    )}
  </>
  );
};
