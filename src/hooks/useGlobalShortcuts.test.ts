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
          worldPickerOpen: false,
          paramsEnabled: false,
          slicerExpanded: false,
          overflowOpen: false,
          debugExpanded: true,
          uiHidden: false,
          closeOverlays,
          setUiHidden,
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
    expect(closeOverlays).toHaveBeenCalledTimes(1);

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
});
