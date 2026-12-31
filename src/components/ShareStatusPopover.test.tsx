/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShareStatusPopover } from './ShareStatusPopover';

describe('ShareStatusPopover', () => {
  it('renders transparent status bubble when shareState is non-idle with empty copyAnnouncement', () => {
    render(
      <ShareStatusPopover
        copyAnnouncement=""
        shareState="copied"
        fallbackShareUrl={null}
        fallbackShareInputRef={createRef<HTMLInputElement | null>()}
        onCloseFallbackShare={vi.fn()}
      />,
    );

    const bubble = screen.getByTestId('share-status-bubble');
    expect(bubble.className).toContain('opacity-0');
  });

  it('renders read-only fallback URL input, selects on focus, and invokes close handler', () => {
    const onCloseFallbackShare = vi.fn();
    const inputRef = createRef<HTMLInputElement | null>();

    render(
      <ShareStatusPopover
        copyAnnouncement="Copy failed"
        shareState="failed"
        fallbackShareUrl="https://example.test/#v=abc"
        fallbackShareInputRef={inputRef}
        onCloseFallbackShare={onCloseFallbackShare}
      />,
    );

    expect(screen.getByTestId('share-status-bubble').className).toContain('opacity-100');
    expect(screen.getByRole('status')).toHaveTextContent('Copy failed');

    const input = screen.getByLabelText('Shareable view URL') as HTMLInputElement;
    expect(inputRef.current).toBe(input);
    expect(input.readOnly).toBe(true);
    const selectSpy = vi.spyOn(input, 'select');
    fireEvent.focus(input);
    expect(selectSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close share link' }));
    expect(onCloseFallbackShare).toHaveBeenCalledTimes(1);
  });
});
