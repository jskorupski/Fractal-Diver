/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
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
}) => (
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
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 outline-none p-4"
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

    {!isCapturing && pendingSave && (
      <div
        data-testid="wallpaper-ready-dialog"
        data-nosnippet=""
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-ready-title"
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 outline-none p-4"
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
              type="button"
              onClick={onSavePendingWallpaper}
              className="fd-focus fd-pill-btn px-4 py-2 text-xs"
            >
              Save Wallpaper
            </button>
            <button
              type="button"
              onClick={onDismissPendingSave}
              className="fd-focus fd-icon-btn w-8 h-8 fd-muted"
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
        className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] flex items-center gap-2.5 px-4 py-2.5 fd-surface-panel border-rose-400/50 text-rose-200 text-xs"
      >
        <span>{captureError}</span>
        <button
          type="button"
          onClick={onDismissCaptureError}
          aria-label="Dismiss wallpaper error"
          className="fd-focus fd-icon-btn w-8 h-8 text-rose-200"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    )}
  </>
);
