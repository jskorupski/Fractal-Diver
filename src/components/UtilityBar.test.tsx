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

  it('toggles debug panel from menu, disables wallpaper while capturing or unavailable, and renders inert uiHidden restore bar', () => {
    const onToggleDebug = vi.fn();
    const onCloseOverflow = vi.fn();
    const onRestoreUi = vi.fn();

    const { rerender } = render(
      <UtilityBar
        topRightRef={createRef()}
        shareButtonRef={createRef()}
        moreButtonRef={createRef()}
        fallbackShareInputRef={createRef()}
        uiHidden={false}
        isUiFaded={false}
        isTestMode={false}
        isCapturing={true}
        isWebGpuUnavailable={false}
        helpOpen={false}
        overflowOpen={true}
        debugExpanded={false}
        shareState="idle"
        shareText="Share"
        shareAriaLabel="Share view link"
        copyAnnouncement=""
        fallbackShareUrl={null}
        onRestoreUi={onRestoreUi}
        onCopyShareLink={vi.fn()}
        onCloseFallbackShare={vi.fn()}
        onScreenshot={vi.fn()}
        onOpenHelp={vi.fn()}
        onToggleOverflow={vi.fn()}
        onCloseOverflow={onCloseOverflow}
        onResetView={vi.fn()}
        onToggleDebug={onToggleDebug}
        onHideUi={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Save Wallpaper' })).toBeDisabled();
    fireEvent.click(screen.getByRole('menuitem', { name: /Open Debug Panel/i }));
    expect(onCloseOverflow).toHaveBeenCalledTimes(1);
    expect(onToggleDebug).toHaveBeenCalledTimes(1);

    rerender(
      <UtilityBar
        topRightRef={createRef()}
        shareButtonRef={createRef()}
        moreButtonRef={createRef()}
        fallbackShareInputRef={createRef()}
        uiHidden={true}
        isUiFaded={false}
        isTestMode={false}
        isCapturing={false}
        isWebGpuUnavailable={true}
        helpOpen={false}
        overflowOpen={false}
        debugExpanded={false}
        shareState="idle"
        shareText="Share"
        shareAriaLabel="Share view link"
        copyAnnouncement=""
        fallbackShareUrl={null}
        onRestoreUi={onRestoreUi}
        onCopyShareLink={vi.fn()}
        onCloseFallbackShare={vi.fn()}
        onScreenshot={vi.fn()}
        onOpenHelp={vi.fn()}
        onToggleOverflow={vi.fn()}
        onCloseOverflow={onCloseOverflow}
        onResetView={vi.fn()}
        onToggleDebug={onToggleDebug}
        onHideUi={vi.fn()}
      />,
    );

    const topRight = screen.getByTestId('top-right-controls');
    expect(topRight).toHaveAttribute('inert');
    expect(topRight).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: 'Save Wallpaper' })).toBeNull();
    fireEvent.click(screen.getByTestId('restore-ui-btn'));
    expect(onRestoreUi).toHaveBeenCalledTimes(1);

    rerender(
      <UtilityBar
        topRightRef={createRef()}
        shareButtonRef={createRef()}
        moreButtonRef={createRef()}
        fallbackShareInputRef={createRef()}
        uiHidden={false}
        isUiFaded={false}
        isTestMode={false}
        isCapturing={false}
        isWebGpuUnavailable={true}
        helpOpen={false}
        overflowOpen={false}
        debugExpanded={false}
        shareState="idle"
        shareText="Share"
        shareAriaLabel="Share view link"
        copyAnnouncement=""
        fallbackShareUrl={null}
        onRestoreUi={onRestoreUi}
        onCopyShareLink={vi.fn()}
        onCloseFallbackShare={vi.fn()}
        onScreenshot={vi.fn()}
        onOpenHelp={vi.fn()}
        onToggleOverflow={vi.fn()}
        onCloseOverflow={onCloseOverflow}
        onResetView={vi.fn()}
        onToggleDebug={onToggleDebug}
        onHideUi={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save Wallpaper' })).toBeDisabled();
  });
});
