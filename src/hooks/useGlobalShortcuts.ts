/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect } from 'react';
import type { useCameraNavigation } from './useCameraNavigation';
import type { useFractalViews } from './useFractalViews';
import type { useFrameTiming } from './useFrameTiming';
import type { useHudOverlays } from './useHudOverlays';

interface UseGlobalShortcutsOptions {
  containerRef: React.RefObject<HTMLElement | null>;
  isCapturingRef: React.MutableRefObject<boolean>;
  views: Pick<
    ReturnType<typeof useFractalViews>,
    | 'viewHistoryRef'
    | 'redoHistoryRef'
    | 'handleStepBack'
    | 'handleStepForward'
    | 'resetView'
    | 'handleSelectFractal'
  >;
  overlays: Pick<
    ReturnType<typeof useHudOverlays>,
    | 'moreButtonRef'
    | 'worldPickerOpen'
    | 'paramsEnabled'
    | 'slicerExpanded'
    | 'overflowOpen'
    | 'uiHidden'
    | 'closeOverlays'
    | 'setUiHidden'
    | 'setOverflowOpen'
    | 'setHelpOpen'
    | 'setDebugExpanded'
    | 'handleToggleSculptPopover'
  >;
  timing: Pick<ReturnType<typeof useFrameTiming>, 'startCameraTransition'>;
  nav: Pick<
    ReturnType<typeof useCameraNavigation>,
    | 'navMode'
    | 'setNavMode'
    | 'stopFlyHold'
    | 'handleZoomInOneLevel'
    | 'handleSurfaceOneLevel'
    | 'toggleNavMode'
    | 'handleSurfaceToOverview'
    | 'handleMoveStep'
    | 'handleRollStep'
  >;
  handleToggleSlicerPopover: () => void;
  handleWheel: (e: WheelEvent) => void;
}

/**
 * Registers global keyboard navigation/studio shortcuts and non-passive wheel zoom guards
 * over HUD overlays and open modal dialogs.
 */
export function useGlobalShortcuts({
  containerRef,
  isCapturingRef,
  views,
  overlays,
  timing,
  nav,
  handleToggleSlicerPopover,
  handleWheel,
}: UseGlobalShortcutsOptions): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCapturingRef.current) {
        if (e.key === 'Tab') e.preventDefault();
        return;
      }
      if (e.defaultPrevented) return;
      const target = e.target as Element | null;
      if (
        target &&
        (target.matches?.(
          'input,textarea,select,[role="combobox"],[role="slider"],[contenteditable="true"]',
        ) ||
          target.closest?.('[contenteditable="true"]'))
      ) {
        return;
      }

      const k = e.key.toLowerCase();
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;

      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open]')) return;
        if (
          overlays.worldPickerOpen ||
          overlays.paramsEnabled ||
          overlays.slicerExpanded ||
          overlays.overflowOpen ||
          overlays.uiHidden
        ) {
          e.preventDefault();
          const hadOverflow = overlays.overflowOpen;
          overlays.closeOverlays();
          overlays.setUiHidden(false);
          if (hadOverflow) overlays.moreButtonRef.current?.focus();
        } else if (nav.navMode === 'fly') {
          e.preventDefault();
          nav.stopFlyHold();
          timing.startCameraTransition();
          nav.setNavMode('inspect');
        }
        return;
      }
      if (document.querySelector('[role="listbox"]')) return;
      if (e.key === '?' && plain) {
        if (e.repeat) return;
        e.preventDefault();
        overlays.setOverflowOpen(false);
        overlays.setHelpOpen((prev) => !prev);
        return;
      }
      if (document.querySelector('dialog[open]')) return;

      const once = (fn: () => void) => {
        if (!e.repeat) {
          e.preventDefault();
          fn();
        }
      };

      if (
        (mod && !e.shiftKey && k === 'z') ||
        (plain && !e.shiftKey && e.key === 'Backspace') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft')
      ) {
        if (views.viewHistoryRef.current.length > 0) once(views.handleStepBack);
      } else if (
        (mod && e.shiftKey && k === 'z') ||
        (mod && !e.shiftKey && k === 'y') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')
      ) {
        if (views.redoHistoryRef.current.length > 0) once(views.handleStepForward);
      } else if (k === 'd' && e.altKey && !e.metaKey && !e.ctrlKey) {
        once(() => {
          overlays.setOverflowOpen(false);
          overlays.setDebugExpanded((p) => !p);
        });
      } else if (plain && e.shiftKey && k === 'r') {
        once(views.resetView);
      } else if (plain && (e.key === '+' || (!e.shiftKey && (e.key === '=' || e.key === ']')))) {
        once(nav.handleZoomInOneLevel);
      } else if (plain && !e.shiftKey) {
        if (e.key >= '1' && e.key <= '6') {
          once(() => views.handleSelectFractal(Number(e.key) - 1));
        } else if (k === 'x') {
          once(() => {
            overlays.setUiHidden(false);
            handleToggleSlicerPopover();
          });
        } else if (k === 'p') {
          once(() => {
            overlays.setUiHidden(false);
            overlays.handleToggleSculptPopover();
          });
        } else if (k === 'h') {
          once(() => {
            overlays.closeOverlays();
            overlays.setUiHidden((p) => !p);
          });
        } else if (e.key === '-' || e.key === '[') {
          once(() => nav.handleSurfaceOneLevel());
        } else if (k === 'm') {
          once(nav.toggleNavMode);
        } else if (k === 'f' || e.key === '0') {
          once(nav.handleSurfaceToOverview);
        } else if (k === 'w' || e.key === 'ArrowUp') {
          e.preventDefault();
          nav.handleMoveStep('fly', 1, e.repeat);
        } else if (k === 's' || e.key === 'ArrowDown') {
          e.preventDefault();
          nav.handleMoveStep('fly', -1, e.repeat);
        } else if (k === 'a' || e.key === 'ArrowLeft') {
          e.preventDefault();
          nav.handleMoveStep('strafe', -1, e.repeat);
        } else if (k === 'd' || e.key === 'ArrowRight') {
          e.preventDefault();
          nav.handleMoveStep('strafe', 1, e.repeat);
        } else if (k === 'q') {
          e.preventDefault();
          nav.handleRollStep(1, e.repeat);
        } else if (k === 'e') {
          e.preventDefault();
          nav.handleRollStep(-1, e.repeat);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleSlicerPopover, isCapturingRef, nav, overlays, timing, views]);

  useEffect(() => {
    const container = containerRef.current;
    const onWheel = (e: WheelEvent) => {
      if (isCapturingRef.current) {
        e.preventDefault();
        return;
      }
      if (document.querySelector('dialog[open]')) {
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest(
          'dialog, [data-testid="ui-controls-overlay"], [data-testid="camera-rail"], [data-testid="debug-panel"], [data-testid="top-right-controls"], [data-testid="scale-readout"], [role="listbox"]',
        )
      ) {
        return;
      }
      handleWheel(e);
    };
    if (container) {
      container.addEventListener('wheel', onWheel, { passive: false });
    }
    return () => {
      if (container) container.removeEventListener('wheel', onWheel);
    };
  }, [containerRef, handleWheel, isCapturingRef]);
}
