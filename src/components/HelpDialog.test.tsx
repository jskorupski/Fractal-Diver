/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HelpDialog } from './HelpDialog';

describe('HelpDialog', () => {
  it('focuses close button on open, restores opener focus on close, and displays accurate desktop/mobile bindings', async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <div>
        <button type="button" data-testid="opener">
          Open Guide
        </button>
        <HelpDialog open={false} onClose={onClose} />
      </div>,
    );

    const opener = screen.getByTestId('opener');
    opener.focus();
    expect(document.activeElement).toBe(opener);

    await act(async () => {
      rerender(
        <div>
          <button type="button" data-testid="opener">
            Open Guide
          </button>
          <HelpDialog open={true} onClose={onClose} />
        </div>,
      );
    });

    const closeBtn = screen.getByRole('button', { name: /Close navigation guide/i });
    expect(document.activeElement).toBe(closeBtn);
    expect(screen.getByText(/Save & Share/i)).toBeInTheDocument();

    // Switching to Touch mode reveals touch gesture bindings with non-truncating stacked mobile rows
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Touch$/i }));
    });
    expect(screen.getByText(/2-finger pinch/i)).toBeInTheDocument();
    const dialog = screen.getByTestId('help-dialog') as HTMLDialogElement;
    dialog.querySelectorAll('dt span:not([aria-hidden])').forEach((label) => {
      expect(label.className).not.toContain('truncate');
    });
    dialog.querySelectorAll('dl > div').forEach((row) => {
      expect(row.className).toContain('flex-col');
      expect(row.querySelector('dd')?.className).not.toContain('sm:shrink-0');
    });

    // Header stays sticky and scroll container is not stripped of scrollbars
    expect(dialog.querySelector('.sticky')).not.toBeNull();
    expect(dialog.querySelector('.no-scrollbar')).toBeNull();

    await act(async () => {
      fireEvent.click(closeBtn);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it('ignores text drag-out and pointercancel in light-dismiss fallback when closedBy is unavailable', async () => {
    const origClosedBy = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'closedBy');
    if (origClosedBy) {
      delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).closedBy;
    }

    try {
      const onClose = vi.fn();
      render(<HelpDialog open={true} onClose={onClose} />);
      const dialog = screen.getByTestId('help-dialog') as HTMLDialogElement;
      vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        right: 500,
        top: 100,
        bottom: 400,
        width: 400,
        height: 300,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      } as DOMRect);

      // Drag started inside, released outside -> must NOT close
      fireEvent.pointerDown(dialog, { clientX: 200, clientY: 200 });
      fireEvent.pointerUp(dialog, { clientX: 10, clientY: 10 });
      expect(dialog.open).toBe(true);

      // Press outside, cancelled by pointercancel, then pointerup outside -> must NOT close
      fireEvent.pointerDown(dialog, { clientX: 10, clientY: 10 });
      fireEvent.pointerCancel(dialog);
      fireEvent.pointerUp(dialog, { clientX: 10, clientY: 10 });
      expect(dialog.open).toBe(true);

      // Clean click outside -> closes dialog
      fireEvent.pointerDown(dialog, { clientX: 10, clientY: 10 });
      fireEvent.pointerUp(dialog, { clientX: 10, clientY: 10 });
      expect(dialog.open).toBe(false);
    } finally {
      if (origClosedBy) {
        Object.defineProperty(HTMLDialogElement.prototype, 'closedBy', origClosedBy);
      }
    }
  });
});
