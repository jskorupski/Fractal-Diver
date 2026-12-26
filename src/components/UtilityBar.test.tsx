/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { UtilityBar } from './UtilityBar';

describe('UtilityBar overflow menu keyboard a11y', () => {
  it('exposes role="menu"/menuitem (incl. Engine Telemetry when isTestMode=false), focuses first item, arrows/Home/End, and closes on Tab', () => {
    const onCloseOverflow = vi.fn();
    render(
      <UtilityBar
        topRightRef={createRef()}
        shareButtonRef={createRef()}
        moreButtonRef={createRef()}
        fallbackShareInputRef={createRef()}
        uiHidden={false}
        isUiFaded={false}
        isTestMode={false}
        isCapturing={false}
        isWebGpuUnavailable={false}
        helpOpen={false}
        overflowOpen={true}
        debugExpanded={false}
        shareState="idle"
        shareText="Share"
        shareAriaLabel="Share view link"
        copyAnnouncement=""
        fallbackShareUrl={null}
        onRestoreUi={vi.fn()}
        onCopyShareLink={vi.fn()}
        onCloseFallbackShare={vi.fn()}
        onScreenshot={vi.fn()}
        onOpenHelp={vi.fn()}
        onToggleOverflow={vi.fn()}
        onCloseOverflow={onCloseOverflow}
        onResetView={vi.fn()}
        onToggleDebug={vi.fn()}
        onHideUi={vi.fn()}
      />,
    );

    const moreBtn = screen.getByTestId('more-menu-button');
    expect(moreBtn).toHaveAttribute('aria-haspopup', 'menu');
    expect(moreBtn).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByTestId('overflow-menu');
    expect(menu).toHaveAttribute('role', 'menu');
    const items = screen.getAllByRole('menuitem');
    expect(items.some((el) => el.textContent?.includes('Engine Telemetry'))).toBe(true);
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);

    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);

    fireEvent.keyDown(menu, { key: 'Tab' });
    expect(onCloseOverflow).toHaveBeenCalledTimes(1);
  });
});
