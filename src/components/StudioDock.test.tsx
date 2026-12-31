/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import { StudioDock } from './StudioDock';

function makeDockProps(overrides: Partial<React.ComponentProps<typeof StudioDock>> = {}): React.ComponentProps<typeof StudioDock> {
  return {
    dockOverlayRef: createRef<HTMLDivElement | null>(),
    fractalType: 0,
    parameters: { param1: 8, param2: 0, param3: 0 },
    slicer: { enabled: false, axis: 2, offset: 0 },
    renderConfig: DEFAULT_RENDER_CONFIG,
    hasOpenDockPanel: false,
    debugExpanded: false,
    uiHidden: false,
    hideChromeOnDrag: false,
    navNotice: null,
    showWhisper: false,
    isTouchDevice: false,
    worldPickerOpen: false,
    worldListboxId: 'worlds-list',
    worldTriggerRef: createRef<HTMLButtonElement | null>(),
    worldInitialFocusRef: { current: null },
    worldOpenedViaSpaceRef: { current: false },
    slicerExpanded: false,
    paramsEnabled: false,
    isDragging: false,
    draggingParam: null,
    canUndo: false,
    canRedo: false,
    onDismissWhisper: vi.fn(),
    onSelectFractal: vi.fn(),
    onCloseWorldPicker: vi.fn(),
    onToggleWorldPicker: vi.fn(),
    onOpenWorldPickerWithFocus: vi.fn(),
    onToggleSlicerPopover: vi.fn(),
    onCloseSlicer: vi.fn(),
    onToggleSlicerEnabled: vi.fn(),
    onToggleSlicerInvert: vi.fn(),
    onUpdateSlicer: vi.fn(),
    onToggleSculptPopover: vi.fn(),
    onCloseParams: vi.fn(),
    onResetParams: vi.fn(),
    onUpdateParameters: vi.fn(),
    onUpdateRenderConfig: vi.fn(),
    onStepBack: vi.fn(),
    onStepForward: vi.fn(),
    setIsDragging: vi.fn(),
    setDraggingParam: vi.fn(),
    ...overrides,
  };
}

describe('StudioDock', () => {
  it('renders touch whisper copy, always-mounted sr-only live status, and inert/aria-hidden when uiHidden', () => {
    const onDismissWhisper = vi.fn();
    const { rerender } = render(
      <StudioDock
        {...makeDockProps({
          showWhisper: true,
          isTouchDevice: true,
          navNotice: 'Reached overview',
          onDismissWhisper,
        })}
      />,
    );

    expect(screen.getByTestId('gesture-whisper')).toHaveTextContent('Orbit · Pinch · Double-tap to dive');
    const liveStatus = screen.getByRole('status');
    expect(liveStatus).toHaveTextContent('Reached overview');
    expect(liveStatus.className).toContain('sr-only');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss hint' }));
    expect(onDismissWhisper).toHaveBeenCalledTimes(1);

    rerender(<StudioDock {...makeDockProps({ uiHidden: true })} />);
    const overlay = screen.getByTestId('ui-controls-overlay');
    expect(overlay).toHaveAttribute('inert');
    expect(overlay).toHaveAttribute('aria-hidden', 'true');
  });

  it('blocks Undo/Redo clicks when disabled and dispatches when enabled', () => {
    const onStepBack = vi.fn();
    const onStepForward = vi.fn();
    const { rerender } = render(
      <StudioDock {...makeDockProps({ canUndo: false, canRedo: false, onStepBack, onStepForward })} />,
    );

    fireEvent.click(screen.getByTestId('undo-btn'));
    fireEvent.click(screen.getByTestId('redo-btn'));
    expect(onStepBack).not.toHaveBeenCalled();
    expect(onStepForward).not.toHaveBeenCalled();

    rerender(
      <StudioDock {...makeDockProps({ canUndo: true, canRedo: true, onStepBack, onStepForward })} />,
    );
    fireEvent.click(screen.getByTestId('undo-btn'));
    fireEvent.click(screen.getByTestId('redo-btn'));
    expect(onStepBack).toHaveBeenCalledTimes(1);
    expect(onStepForward).toHaveBeenCalledTimes(1);
  });
});
