/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useGlobalShortcuts } from './useGlobalShortcuts';

describe('useGlobalShortcuts', () => {
  it('closes debugExpanded on Escape and always prevents browser Back/Forward on Alt+Arrow / Backspace even when history is empty', () => {
    const closeOverlays = vi.fn();
    const setDebugExpanded = vi.fn();
    const setUiHidden = vi.fn();
    const handleStepBack = vi.fn();
    const handleStepForward = vi.fn();

    renderHook(() =>
      useGlobalShortcuts({
        containerRef: createRef<HTMLElement>(),
        isCapturingRef: { current: false },
        views: {
          viewHistoryRef: { current: [] },
          redoHistoryRef: { current: [] },
          handleStepBack,
          handleStepForward,
          resetView: vi.fn(),
          handleSelectFractal: vi.fn(),
        },
        overlays: {
          moreButtonRef: createRef(),
          worldTriggerRef: createRef(),
          worldPickerOpen: false,
          paramsEnabled: false,
          slicerExpanded: false,
          overflowOpen: false,
          debugExpanded: true,
          uiHidden: false,
          closeOverlays,
          setUiHidden,
          setWorldPickerOpen: vi.fn(),
          setParamsEnabled: vi.fn(),
          setSlicerExpanded: vi.fn(),
          setOverflowOpen: vi.fn(),
          setHelpOpen: vi.fn(),
          setDebugExpanded,
          handleToggleSculptPopover: vi.fn(),
        },
        timing: { startCameraTransition: vi.fn() },
        nav: {
          navMode: 'inspect',
          setNavMode: vi.fn(),
          stopFlyHold: vi.fn(),
          handleZoomInOneLevel: vi.fn(),
          handleSurfaceOneLevel: vi.fn(),
          toggleNavMode: vi.fn(),
          handleSurfaceToOverview: vi.fn(),
          handleMoveStep: vi.fn(),
          handleRollStep: vi.fn(),
        },
        handleToggleSlicerPopover: vi.fn(),
        handleWheel: vi.fn(),
      }),
    );

    const escEvt = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(escEvt);
    expect(escEvt.defaultPrevented).toBe(true);
    expect(setDebugExpanded).toHaveBeenCalledWith(false);
    expect(closeOverlays).not.toHaveBeenCalled();

    const altLeftEvt = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, cancelable: true });
    window.dispatchEvent(altLeftEvt);
    expect(altLeftEvt.defaultPrevented).toBe(true);
    expect(handleStepBack).not.toHaveBeenCalled();

    const backspaceEvt = new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true });
    window.dispatchEvent(backspaceEvt);
    expect(backspaceEvt.defaultPrevented).toBe(true);
    expect(handleStepBack).not.toHaveBeenCalled();

    const altRightEvt = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, cancelable: true });
    window.dispatchEvent(altRightEvt);
    expect(altRightEvt.defaultPrevented).toBe(true);
    expect(handleStepForward).not.toHaveBeenCalled();
  });

  it('prevents browser page zoom on ctrlKey wheel events over HUD panels while allowing normal scroll and dialogs', () => {
    const container = document.createElement('main');
    const rail = document.createElement('aside');
    rail.setAttribute('data-testid', 'camera-rail');
    container.appendChild(rail);
    const dialog = document.createElement('dialog');
    container.appendChild(dialog);
    document.body.appendChild(container);
    const handleWheel = vi.fn();

    const { unmount } = renderHook(() =>
      useGlobalShortcuts({
        containerRef: { current: container },
        isCapturingRef: { current: false },
        views: {
          viewHistoryRef: { current: [] },
          redoHistoryRef: { current: [] },
          handleStepBack: vi.fn(),
          handleStepForward: vi.fn(),
          resetView: vi.fn(),
          handleSelectFractal: vi.fn(),
        },
        overlays: {
          moreButtonRef: createRef(),
          worldTriggerRef: createRef(),
          worldPickerOpen: false,
          paramsEnabled: false,
          slicerExpanded: false,
          overflowOpen: false,
          debugExpanded: false,
          uiHidden: false,
          closeOverlays: vi.fn(),
          setUiHidden: vi.fn(),
          setWorldPickerOpen: vi.fn(),
          setParamsEnabled: vi.fn(),
          setSlicerExpanded: vi.fn(),
          setOverflowOpen: vi.fn(),
          setHelpOpen: vi.fn(),
          setDebugExpanded: vi.fn(),
          handleToggleSculptPopover: vi.fn(),
        },
        timing: { startCameraTransition: vi.fn() },
        nav: {
          navMode: 'inspect',
          setNavMode: vi.fn(),
          stopFlyHold: vi.fn(),
          handleZoomInOneLevel: vi.fn(),
          handleSurfaceOneLevel: vi.fn(),
          toggleNavMode: vi.fn(),
          handleSurfaceToOverview: vi.fn(),
          handleMoveStep: vi.fn(),
          handleRollStep: vi.fn(),
        },
        handleToggleSlicerPopover: vi.fn(),
        handleWheel,
      }),
    );

    const hudCtrlWheel = new WheelEvent('wheel', { deltaY: -10, bubbles: true, cancelable: true });
    Object.defineProperty(hudCtrlWheel, 'ctrlKey', { value: true });
    rail.dispatchEvent(hudCtrlWheel);
    expect(hudCtrlWheel.defaultPrevented).toBe(true);
    expect(handleWheel).not.toHaveBeenCalled();

    const hudNormalWheel = new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true });
    Object.defineProperty(hudNormalWheel, 'ctrlKey', { value: false });
    rail.dispatchEvent(hudNormalWheel);
    expect(hudNormalWheel.defaultPrevented).toBe(false);
    expect(handleWheel).not.toHaveBeenCalled();

    const dialogCtrlWheel = new WheelEvent('wheel', { deltaY: -10, bubbles: true, cancelable: true });
    Object.defineProperty(dialogCtrlWheel, 'ctrlKey', { value: true });
    dialog.dispatchEvent(dialogCtrlWheel);
    expect(dialogCtrlWheel.defaultPrevented).toBe(false);

    unmount();
    container.remove();
  });
});
