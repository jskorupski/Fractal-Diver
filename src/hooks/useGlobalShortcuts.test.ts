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

  it('blocks Tab and wheel while capturing, yields Escape to aria-modal dialogs, lets Escape pass through sliders, and suppresses hotkeys inside inputs', () => {
    const container = document.createElement('main');
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    const slider = document.createElement('input');
    slider.type = 'range';
    const svSlider = document.createElement('div');
    svSlider.setAttribute('role', 'slider');
    const textInput = document.createElement('input');
    textInput.type = 'text';
    container.append(slider, svSlider, textInput);
    document.body.appendChild(container);

    const isCapturingRef = { current: true };
    const handleWheel = vi.fn();
    const setParamsEnabled = vi.fn();
    const setDebugExpanded = vi.fn();
    const resetView = vi.fn();
    const toggleNavMode = vi.fn();
    const handleSelectFractal = vi.fn();

    const { unmount } = renderHook(() =>
      useGlobalShortcuts({
        containerRef: { current: container },
        isCapturingRef,
        views: {
          viewHistoryRef: { current: [] },
          redoHistoryRef: { current: [] },
          handleStepBack: vi.fn(),
          handleStepForward: vi.fn(),
          resetView,
          handleSelectFractal,
        },
        overlays: {
          moreButtonRef: createRef(),
          worldTriggerRef: createRef(),
          worldPickerOpen: false,
          paramsEnabled: true,
          slicerExpanded: false,
          overflowOpen: false,
          debugExpanded: true,
          uiHidden: false,
          closeOverlays: vi.fn(),
          setUiHidden: vi.fn(),
          setWorldPickerOpen: vi.fn(),
          setParamsEnabled,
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
          toggleNavMode,
          handleSurfaceToOverview: vi.fn(),
          handleMoveStep: vi.fn(),
          handleRollStep: vi.fn(),
        },
        handleToggleSlicerPopover: vi.fn(),
        handleWheel,
      }),
    );

    // Capturing blocks Tab and wheel
    const tabEvt = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    window.dispatchEvent(tabEvt);
    expect(tabEvt.defaultPrevented).toBe(true);
    const capWheel = new WheelEvent('wheel', { deltaY: -20, bubbles: true, cancelable: true });
    container.dispatchEvent(capWheel);
    expect(capWheel.defaultPrevented).toBe(true);
    expect(handleWheel).not.toHaveBeenCalled();

    isCapturingRef.current = false;

    // Escape yields when an aria-modal dialog is mounted
    document.body.appendChild(modal);
    const modalEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(modalEsc);
    expect(modalEsc.defaultPrevented).toBe(false);
    expect(setParamsEnabled).not.toHaveBeenCalled();
    expect(setDebugExpanded).not.toHaveBeenCalled();
    modal.remove();

    // Escape inside range/slider closes only topmost panel (Sculpt, NOT Debug)
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(setParamsEnabled).toHaveBeenCalledWith(false);
    expect(setDebugExpanded).not.toHaveBeenCalled();

    svSlider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(setParamsEnabled).toHaveBeenCalledTimes(2);

    // Hotkeys inside text/numeric input do NOT trigger navigation/reset/fractal switch
    for (const key of ['w', '1', 'm', 'R']) {
      textInput.dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey: key === 'R', bubbles: true, cancelable: true }),
      );
    }
    expect(resetView).not.toHaveBeenCalled();
    expect(toggleNavMode).not.toHaveBeenCalled();
    expect(handleSelectFractal).not.toHaveBeenCalled();

    // Plain Alt+D closes active debugExpanded, Shift+R and M fire normally outside inputs
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', altKey: true, cancelable: true }));
    expect(setDebugExpanded).toHaveBeenCalledWith(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, cancelable: true }));
    expect(resetView).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', cancelable: true }));
    expect(toggleNavMode).toHaveBeenCalledTimes(1);

    unmount();
    container.remove();
  });
});
