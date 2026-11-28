/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { SlicerToggle, SlicerPanel } from './SlicerControls';

describe('SlicerControls', () => {
  describe('SlicerToggle', () => {
    it('renders and calls onToggle with active indicator state', () => {
      const onToggle = vi.fn();
      render(<SlicerToggle enabled={true} panelOpen={false} onToggle={onToggle} />);
      const toggleBox = screen.getByTestId('slicer-toggle');
      expect(toggleBox).toBeInTheDocument();
      expect(toggleBox).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggleBox);
      expect(onToggle).toHaveBeenCalledTimes(1);
    });
  });

  describe('SlicerPanel', () => {
    it('renders instant-reveal Cross-Section controls, power switch, X/Y/Z/View axes, and contextual Peel Depth label', () => {
      const onUpdate = vi.fn();
      const onToggleEnabled = vi.fn();
      const onClose = vi.fn();

      const { rerender } = render(
        <SlicerPanel
          open={true}
          enabled={true}
          offset={0.5}
          axis={2}
          onToggleEnabled={onToggleEnabled}
          onClose={onClose}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      expect(screen.getByText('Cross-Section')).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Slicer axis' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /step inside cut/i })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'X' }));
      expect(onUpdate).toHaveBeenCalledWith({ axis: 0 });

      fireEvent.click(screen.getByRole('button', { name: 'View' }));
      expect(onUpdate).toHaveBeenCalledWith({ axis: 3 });

      fireEvent.click(screen.getByTestId('slicer-power-switch'));
      expect(onToggleEnabled).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByRole('button', { name: 'Center' }));
      expect(onUpdate).toHaveBeenCalledWith({ offset: 0 });

      rerender(
        <SlicerPanel
          open={true}
          enabled={true}
          offset={0}
          axis={3}
          onToggleEnabled={onToggleEnabled}
          onClose={onClose}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );
      expect(screen.getByRole('slider', { name: 'Peel Depth' })).toBeInTheDocument();
      expect(screen.getByText(/Peels open front layers/i)).toBeInTheDocument();
    });

    it('returns null when closed', () => {
      const { container } = render(
        <SlicerPanel
          open={false}
          enabled={true}
          offset={0}
          axis={2}
          onToggleEnabled={vi.fn()}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      expect(container.firstChild).toBeNull();
    });

    it('handles offset slider updates and drag chrome-dissolve events', () => {
      const onUpdate = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();

      const { rerender } = render(
        <SlicerPanel
          open={true}
          enabled={true}
          offset={0}
          axis={2}
          onToggleEnabled={vi.fn()}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />,
      );

      const slider = screen.getByRole('slider', { name: 'Slicer Offset' });
      fireEvent.change(slider, { target: { value: '1.5' } });
      expect(onUpdate).toHaveBeenCalledWith({ offset: 1.5 });

      fireEvent.mouseDown(slider, { button: 0 });
      expect(setIsDragging).toHaveBeenCalledWith(true);
      expect(setDraggingParam).toHaveBeenCalledWith('slicer');

      fireEvent.mouseUp(slider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
      expect(setDraggingParam).toHaveBeenCalledWith(null);

      // Right-click ignored; touch drag and double-click reset work cleanly
      setIsDragging.mockClear();
      setDraggingParam.mockClear();
      fireEvent.mouseDown(slider, { button: 2 });
      expect(setIsDragging).not.toHaveBeenCalled();

      fireEvent.touchStart(slider);
      expect(setIsDragging).toHaveBeenCalledWith(true);
      expect(setDraggingParam).toHaveBeenCalledWith('slicer');

      fireEvent.touchCancel(slider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
      expect(setDraggingParam).toHaveBeenCalledWith(null);

      fireEvent.doubleClick(slider);
      expect(onUpdate).toHaveBeenCalledWith({ offset: 0 });

      rerender(
        <SlicerPanel
          open={true}
          enabled={true}
          offset={0}
          axis={2}
          onToggleEnabled={vi.fn()}
          onUpdate={onUpdate}
          isDragging={true}
          draggingParam="slicer"
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />,
      );

      expect(screen.getByTestId('slicer-panel').className).toContain('bg-transparent');
    });

    it('renders and toggles optional slicerInvert switch', () => {
      const onToggleInvert = vi.fn();
      render(
        <SlicerPanel
          open={true}
          enabled={true}
          offset={0}
          axis={2}
          slicerInvert={false}
          onToggleEnabled={vi.fn()}
          onToggleInvert={onToggleInvert}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      const invertSwitch = screen.getByTestId('slicer-invert-switch');
      expect(invertSwitch).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(invertSwitch);
      expect(onToggleInvert).toHaveBeenCalledTimes(1);
    });
  });
});
