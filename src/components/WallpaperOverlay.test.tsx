/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { WallpaperOverlay } from './WallpaperOverlay';

describe('WallpaperOverlay', () => {
  it('renders capturing alertdialog with exact dims and Native Resolution fallback', () => {
    const overlayRef = createRef<HTMLDivElement | null>();
    const { rerender } = render(
      <WallpaperOverlay
        isCapturing={true}
        captureDims={null}
        captureOverlayRef={overlayRef}
        captureError={null}
        onDismissCaptureError={vi.fn()}
      />,
    );

    const capturing = screen.getByRole('alertdialog');
    expect(capturing).toHaveAttribute('aria-modal', 'true');
    expect(capturing).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Native Resolution')).toBeInTheDocument();
    expect(overlayRef.current).toBe(capturing);

    rerender(
      <WallpaperOverlay
        isCapturing={true}
        captureDims={{ finalWidth: 2560, finalHeight: 1440 }}
        captureOverlayRef={overlayRef}
        captureError={null}
        onDismissCaptureError={vi.fn()}
      />,
    );
    expect(screen.getByText('2560 × 1440 px')).toBeInTheDocument();
  });

  it('focuses Save Wallpaper on pendingSave open, traps Tab/Shift+Tab (incl. backdrop), and dismisses on Escape', () => {
    const onSavePendingWallpaper = vi.fn();
    const onDismissPendingSave = vi.fn();

    render(
      <div>
        <button type="button" data-testid="behind-btn">
          Behind
        </button>
        <WallpaperOverlay
          isCapturing={false}
          captureDims={{ finalWidth: 1440, finalHeight: 900 }}
          captureOverlayRef={createRef<HTMLDivElement | null>()}
          captureError={null}
          onDismissCaptureError={vi.fn()}
          pendingSave={{ filename: 'fractal.jpg', url: 'blob:test' }}
          onSavePendingWallpaper={onSavePendingWallpaper}
          onDismissPendingSave={onDismissPendingSave}
        />
      </div>,
    );

    const dialog = screen.getByTestId('wallpaper-ready-dialog');
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('1440 × 900 px')).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: 'Save Wallpaper' });
    const closeBtn = screen.getByRole('button', { name: 'Close wallpaper save dialog' });
    const behindBtn = screen.getByTestId('behind-btn');
    expect(document.activeElement).toBe(saveBtn);

    // Tab wraps forward: closeBtn -> saveBtn
    closeBtn.focus();
    const wrapFwd = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    window.dispatchEvent(wrapFwd);
    expect(wrapFwd.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(saveBtn);

    // Shift+Tab wraps backward: saveBtn -> closeBtn
    const wrapBack = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    window.dispatchEvent(wrapBack);
    expect(wrapBack.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    // Focus escaped to backdrop/behind: Tab pulls to first, Shift+Tab pulls to last
    behindBtn.focus();
    const trapFwd = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    window.dispatchEvent(trapFwd);
    expect(trapFwd.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(saveBtn);

    behindBtn.focus();
    const trapBack = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    window.dispatchEvent(trapBack);
    expect(trapBack.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    // Save button action
    fireEvent.click(saveBtn);
    expect(onSavePendingWallpaper).toHaveBeenCalledTimes(1);

    // Escape calls onDismissPendingSave and prevents propagation
    const escEvt = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    const stopSpy = vi.spyOn(escEvt, 'stopPropagation');
    window.dispatchEvent(escEvt);
    expect(escEvt.defaultPrevented).toBe(true);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(onDismissPendingSave).toHaveBeenCalledTimes(1);
  });

  it('shows Native Resolution fallback for pendingSave without dims and dismisses captureError alert', () => {
    const onDismissCaptureError = vi.fn();
    render(
      <WallpaperOverlay
        isCapturing={false}
        captureDims={null}
        captureOverlayRef={createRef<HTMLDivElement | null>()}
        captureError="Export failed"
        onDismissCaptureError={onDismissCaptureError}
        pendingSave={{ filename: 'fractal.jpg', url: 'blob:test' }}
        onSavePendingWallpaper={vi.fn()}
        onDismissPendingSave={vi.fn()}
      />,
    );

    expect(screen.getByText('Native Resolution')).toBeInTheDocument();
    const alert = screen.getByTestId('capture-error-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('Export failed');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss wallpaper error' }));
    expect(onDismissCaptureError).toHaveBeenCalledTimes(1);
  });
});
