/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef } from 'react';
import { STOP_HUD_PROPS } from '../utils/theme';
import { Icon } from './Icons';
import { ShareStatusPopover } from './ShareStatusPopover';

interface UtilityBarProps {
  topRightRef: React.RefObject<HTMLDivElement | null>;
  shareButtonRef: React.RefObject<HTMLButtonElement | null>;
  moreButtonRef: React.RefObject<HTMLButtonElement | null>;
  fallbackShareInputRef: React.RefObject<HTMLInputElement | null>;
  uiHidden: boolean;
  isUiFaded: boolean;
  isTestMode: boolean;
  isCapturing: boolean;
  isWebGpuUnavailable: boolean;
  helpOpen: boolean;
  overflowOpen: boolean;
  debugExpanded: boolean;
  shareState: 'idle' | 'copied' | 'shared' | 'failed';
  shareText: string;
  shareAriaLabel: string;
  copyAnnouncement: string;
  fallbackShareUrl: string | null;
  onRestoreUi: () => void;
  onCopyShareLink: () => void;
  onCloseFallbackShare: () => void;
  onScreenshot: () => void;
  onOpenHelp: () => void;
  onToggleOverflow: () => void;
  onCloseOverflow: () => void;
  onResetView: () => void;
  onToggleDebug: () => void;
  onHideUi: () => void;
}

const NAV_BTN_CLS = 'fd-focus fd-icon-btn min-w-11 min-h-11 sm:min-w-9 sm:min-h-9';

/** Top-right utility dock (Share, Wallpaper, Help, More menu) and clean-view restore pill. */
export const UtilityBar: React.FC<UtilityBarProps> = React.memo(({
  topRightRef,
  shareButtonRef,
  moreButtonRef,
  fallbackShareInputRef,
  uiHidden,
  isUiFaded,
  isTestMode,
  isCapturing,
  isWebGpuUnavailable,
  helpOpen,
  overflowOpen,
  debugExpanded,
  shareState,
  shareText,
  shareAriaLabel,
  copyAnnouncement,
  fallbackShareUrl,
  onRestoreUi,
  onCopyShareLink,
  onCloseFallbackShare,
  onScreenshot,
  onOpenHelp,
  onToggleOverflow,
  onCloseOverflow,
  onResetView,
  onToggleDebug,
  onHideUi,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  const getMenuItems = (): HTMLElement[] => {
    if (!menuRef.current) return [];
    return Array.from(
      menuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).filter(
      (el) =>
        el.getAttribute('aria-hidden') !== 'true' &&
        window.getComputedStyle(el).display !== 'none',
    );
  };

  useEffect(() => {
    if (!overflowOpen) return;
    const rafItems = getMenuItems();
    rafItems[0]?.focus();
  }, [overflowOpen]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      onCloseOverflow();
      return;
    }
    const items = getMenuItems();
    if (items.length === 0) return;
    const curIdx = items.findIndex((el) => el === document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(curIdx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(curIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  return (
  <>
    {uiHidden && (
      <div data-nosnippet="" className="contents">
        <button
          type="button"
          data-testid="restore-ui-btn"
          onClick={onRestoreUi}
          aria-label="Show controls"
          className="fd-focus fd-surface-dock fixed bottom-5 right-5 z-30 inline-flex items-center gap-2 min-h-10 px-3.5 text-xs font-medium fd-ink cursor-pointer"
        >
          Show controls <kbd className="fd-kbd">H</kbd>
        </button>
      </div>
    )}

    <div
      ref={topRightRef}
      data-testid="top-right-controls"
      data-nosnippet=""
      {...STOP_HUD_PROPS}
      inert={uiHidden || undefined}
      aria-hidden={uiHidden || undefined}
      className={`fd-hud-top-right fixed z-30 flex items-center transition-opacity duration-200 ${
        uiHidden || (isUiFaded && !fallbackShareUrl && !helpOpen && !overflowOpen)
          ? 'opacity-0 pointer-events-none'
          : 'opacity-100'
      }`}
    >
      <div className="fd-surface-dock inline-flex items-stretch p-0.5">
        <button
          ref={shareButtonRef}
          type="button"
          data-testid="share-button"
          onClick={onCopyShareLink}
          aria-label={shareAriaLabel}
          title={shareAriaLabel}
          className="fd-focus fd-pill-btn hidden sm:inline-flex min-h-9 px-3"
        >
          <Icon
            name={shareState === 'copied' || shareState === 'shared' ? 'check' : 'share'}
            size={14}
            className={shareState !== 'idle' ? 'fd-accent-text' : undefined}
          />
          <span>{shareText}</span>
        </button>

        <span aria-hidden="true" className="hidden sm:block fd-divider" />

        <button
          type="button"
          onClick={onScreenshot}
          disabled={isCapturing || isWebGpuUnavailable}
          aria-label="Save Wallpaper"
          title={
            isWebGpuUnavailable
              ? 'WebGPU unavailable — wallpaper export disabled'
              : 'Save Native-Resolution Wallpaper'
          }
          className={`${NAV_BTN_CLS} ${isCapturing ? 'fd-accent-text cursor-wait' : ''}`}
        >
          <Icon
            name={isCapturing ? 'spinner' : 'camera'}
            size={18}
            className={isCapturing ? 'animate-spin motion-reduce:animate-none' : undefined}
          />
        </button>

        <span aria-hidden="true" className="fd-divider" />

        <button
          type="button"
          data-testid="help-button"
          onClick={onOpenHelp}
          aria-label="Navigation Guide"
          aria-haspopup="dialog"
          aria-expanded={helpOpen}
          title="Navigation Guide (?)"
          className={`${NAV_BTN_CLS} ${helpOpen ? 'fd-accent-pill' : ''}`}
        >
          <Icon name="help" size={16} />
        </button>

        <span aria-hidden="true" className="fd-divider" />

        <button
          ref={moreButtonRef}
          type="button"
          data-testid="more-menu-button"
          onClick={onToggleOverflow}
          aria-label="More options"
          aria-haspopup="menu"
          aria-expanded={overflowOpen}
          title="More options"
          className={`${NAV_BTN_CLS} ${overflowOpen || debugExpanded ? 'fd-accent-pill' : ''}`}
        >
          <Icon name="more" size={16} />
        </button>
      </div>

      <ShareStatusPopover
        copyAnnouncement={copyAnnouncement}
        shareState={shareState}
        fallbackShareUrl={fallbackShareUrl}
        fallbackShareInputRef={fallbackShareInputRef}
        onCloseFallbackShare={onCloseFallbackShare}
      />

      {overflowOpen && (
        <div
          ref={menuRef}
          data-testid="overflow-menu"
          role="menu"
          aria-label="More options"
          onKeyDown={handleMenuKeyDown}
          className="fd-overflow-menu absolute top-full right-0 mt-2.5 w-56 max-w-[calc(100vw-1.75rem)] p-2 fd-surface-panel animate-in fade-in z-40 flex flex-col gap-0.5"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              onCloseOverflow();
              onCopyShareLink();
            }}
            className="fd-focus fd-menu-item sm:hidden"
          >
            <span className="inline-flex items-center gap-2.5">
              <Icon name="share" size={15} className="fd-muted" /> Share View
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              onCloseOverflow();
              onResetView();
            }}
            aria-label="Reset View"
            title="Reset View (Shift+R)"
            className="fd-focus fd-menu-item"
          >
            <span className="inline-flex items-center gap-2.5">
              <Icon name="reset" size={14} className="fd-muted" /> Reset View
            </span>
            <kbd className="fd-kbd hidden sm:inline-flex">⇧R</kbd>
          </button>

          {!isTestMode && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                onCloseOverflow();
                onToggleDebug();
              }}
              aria-expanded={debugExpanded}
              aria-label={debugExpanded ? 'Close Debug Panel' : 'Open Debug Panel'}
              className="fd-focus fd-menu-item"
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon name="activity" size={14} className={debugExpanded ? 'fd-accent-text' : 'fd-muted'} />
                Engine Telemetry
              </span>
              <kbd className="fd-kbd hidden sm:inline-flex">⌥D</kbd>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              onCloseOverflow();
              onHideUi();
            }}
            className="fd-focus fd-menu-item"
          >
            <span className="inline-flex items-center gap-2.5">
              <Icon name="eyeOff" size={14} className="fd-muted" /> Hide UI
            </span>
            <kbd className="fd-kbd hidden sm:inline-flex">H</kbd>
          </button>

          <div aria-hidden="true" className="fd-menu-sep" />

          <a
            href="https://github.com/jskorupski/Fractal-Diver"
            target="_blank"
            rel="noopener noreferrer"
            role="menuitem"
            tabIndex={-1}
            aria-label="Source Code on GitHub"
            onClick={onCloseOverflow}
            className="fd-focus fd-menu-item fd-muted"
          >
            <span>GitHub Source</span>
            <Icon name="ext" size={13} />
          </a>
        </div>
      )}
    </div>
  </>
  );
});
