/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect } from 'react';
import type { useCameraNavigation } from './useCameraNavigation';
import type { useFractalViews } from './useFractalViews';
import type { useFrameTiming } from './useFrameTiming';
import { isCompactViewport, type useHudOverlays } from './useHudOverlays';

const OPEN_MODAL_SELECTOR =
  'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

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
    | 'worldTriggerRef'
    | 'worldPickerOpen'
    | 'paramsEnabled'
    | 'slicerExpanded'
    | 'overflowOpen'
    | 'debugExpanded'
    | 'uiHidden'
    | 'closeOverlays'
    | 'setUiHidden'
    | 'setWorldPickerOpen'
    | 'setParamsEnabled'
    | 'setSlicerExpanded'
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
  const {
    viewHistoryRef,
    redoHistoryRef,
    handleStepBack,
    handleStepForward,
    resetView,
    handleSelectFractal,
  } = views;
  const {
    moreButtonRef,
    worldTriggerRef,
    worldPickerOpen,
    paramsEnabled,
    slicerExpanded,
    overflowOpen,
    debugExpanded,
    uiHidden,
    closeOverlays,
    setUiHidden,
    setWorldPickerOpen,
    setParamsEnabled,
    setSlicerExpanded,
    setOverflowOpen,
    setHelpOpen,
    setDebugExpanded,
    handleToggleSculptPopover,
  } = overlays;
  const { startCameraTransition } = timing;
  const {
    navMode,
    setNavMode,
    stopFlyHold,
    handleZoomInOneLevel,
    handleSurfaceOneLevel,
    toggleNavMode,
    handleSurfaceToOverview,
    handleMoveStep,
    handleRollStep,
  } = nav;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCapturingRef.current) {
        if (e.key === 'Tab') e.preventDefault();
        return;
      }
      if (e.defaultPrevented) return;
      const target = e.target as Element | null;
      const isRangeOrSlider = Boolean(
        target?.matches?.('input[type="range"], [role="slider"]'),
      );
      if (
        target &&
        (target.matches?.(
          'input,textarea,select,[role="combobox"],[role="slider"],[contenteditable="true"]',
        ) ||
          target.closest?.('[contenteditable="true"]')) &&
        !(e.key === 'Escape' && isRangeOrSlider)
      ) {
        return;
      }

      const k = e.key.toLowerCase();
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;

      if (e.key === 'Escape') {
        if (
          document.querySelector(OPEN_MODAL_SELECTOR) ||
          document.querySelector('[data-testid="share-fallback-popover"]')
        ) {
          return;
        }
        if (overflowOpen) {
          e.preventDefault();
          setOverflowOpen(false);
          moreButtonRef.current?.focus();
        } else if (worldPickerOpen) {
          e.preventDefault();
          setWorldPickerOpen(false);
          worldTriggerRef.current?.focus();
        } else if (slicerExpanded) {
          e.preventDefault();
          setSlicerExpanded(false);
          document.querySelector<HTMLElement>('[data-testid="slicer-toggle"]')?.focus();
        } else if (paramsEnabled) {
          e.preventDefault();
          setParamsEnabled(false);
          document.querySelector<HTMLElement>('[data-testid="sculpt-toggle"]')?.focus();
        } else if (debugExpanded) {
          e.preventDefault();
          setDebugExpanded(false);
          moreButtonRef.current?.focus();
        } else if (uiHidden) {
          e.preventDefault();
          setUiHidden(false);
        } else if (navMode === 'fly') {
          e.preventDefault();
          stopFlyHold();
          startCameraTransition();
          setNavMode('inspect');
        }
        return;
      }
      if (document.querySelector('[role="listbox"]')) return;
      if (e.key === '?' && plain) {
        if (e.repeat) return;
        e.preventDefault();
        setOverflowOpen(false);
        setHelpOpen((prev) => !prev);
        return;
      }
      if (document.querySelector(OPEN_MODAL_SELECTOR)) return;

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
        e.preventDefault();
        if (viewHistoryRef.current.length > 0 && !e.repeat) handleStepBack();
      } else if (
        (mod && e.shiftKey && k === 'z') ||
        (mod && !e.shiftKey && k === 'y') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        if (redoHistoryRef.current.length > 0 && !e.repeat) handleStepForward();
      } else if (k === 'd' && e.altKey && !e.metaKey && !e.ctrlKey) {
        once(() => {
          setOverflowOpen(false);
          if (!debugExpanded && isCompactViewport()) closeOverlays('debug');
          setDebugExpanded(!debugExpanded);
        });
      } else if (plain && e.shiftKey && k === 'r') {
        once(resetView);
      } else if (plain && (e.key === '+' || (!e.shiftKey && (e.key === '=' || e.key === ']')))) {
        once(handleZoomInOneLevel);
      } else if (plain && !e.shiftKey) {
        if (e.key >= '1' && e.key <= '6') {
          once(() => handleSelectFractal(Number(e.key) - 1));
        } else if (k === 'x') {
          once(() => {
            setUiHidden(false);
            handleToggleSlicerPopover();
          });
        } else if (k === 'p') {
          once(() => {
            setUiHidden(false);
            handleToggleSculptPopover();
          });
        } else if (k === 'h') {
          once(() => {
            closeOverlays();
            setUiHidden((p) => !p);
          });
        } else if (e.key === '-' || e.key === '[') {
          once(() => handleSurfaceOneLevel());
        } else if (k === 'm') {
          once(toggleNavMode);
        } else if (k === 'f' || e.key === '0') {
          once(handleSurfaceToOverview);
        } else if (k === 'w' || e.key === 'ArrowUp') {
          e.preventDefault();
          handleMoveStep('fly', 1, e.repeat);
        } else if (k === 's' || e.key === 'ArrowDown') {
          e.preventDefault();
          handleMoveStep('fly', -1, e.repeat);
        } else if (k === 'a' || e.key === 'ArrowLeft') {
          e.preventDefault();
          handleMoveStep('strafe', -1, e.repeat);
        } else if (k === 'd' || e.key === 'ArrowRight') {
          e.preventDefault();
          handleMoveStep('strafe', 1, e.repeat);
        } else if (k === 'q') {
          e.preventDefault();
          handleRollStep(1, e.repeat);
        } else if (k === 'e') {
          e.preventDefault();
          handleRollStep(-1, e.repeat);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    closeOverlays,
    handleMoveStep,
    handleRollStep,
    handleSelectFractal,
    handleStepBack,
    handleStepForward,
    handleSurfaceOneLevel,
    handleSurfaceToOverview,
    handleToggleSculptPopover,
    handleToggleSlicerPopover,
    handleZoomInOneLevel,
    isCapturingRef,
    moreButtonRef,
    worldTriggerRef,
    navMode,
    overflowOpen,
    debugExpanded,
    paramsEnabled,
    redoHistoryRef,
    resetView,
    setDebugExpanded,
    setHelpOpen,
    setNavMode,
    setOverflowOpen,
    setParamsEnabled,
    setSlicerExpanded,
    setUiHidden,
    setWorldPickerOpen,
    slicerExpanded,
    startCameraTransition,
    stopFlyHold,
    toggleNavMode,
    uiHidden,
    viewHistoryRef,
    worldPickerOpen,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    const onWheel = (e: WheelEvent) => {
      if (isCapturingRef.current) {
        e.preventDefault();
        return;
      }
      if (document.querySelector(OPEN_MODAL_SELECTOR)) {
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest(
          'dialog, [role="dialog"], [role="alertdialog"], [data-testid="ui-controls-overlay"], [data-testid="camera-rail"], [data-testid="debug-panel"], [data-testid="top-right-controls"], [data-testid="scale-readout"], [role="listbox"]',
        )
      ) {
        if (e.ctrlKey && !target.closest('dialog, [role="dialog"], [role="alertdialog"]')) {
          e.preventDefault();
        }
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
