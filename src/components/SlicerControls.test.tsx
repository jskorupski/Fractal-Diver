import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { SlicerToggle, SlicerPanel } from './SlicerControls';

describe('SlicerControls', () => {
  describe('SlicerToggle', () => {
    it('renders and calls onToggle', () => {
      const onToggle = vi.fn();
      render(<SlicerToggle enabled={false} onToggle={onToggle} />);
      const toggleBox = screen.getByTestId('slicer-toggle');
      expect(toggleBox).toBeInTheDocument();
      fireEvent.click(toggleBox);
      expect(onToggle).toHaveBeenCalledTimes(1);
    });
  });

  describe('SlicerPanel', () => {
    it('renders slicer panel when enabled', () => {
      const onUpdate = vi.fn();
      const onExpandToggle = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();
      
      render(
        <SlicerPanel
          enabled={true}
          offset={0}
          axis={2}
          expanded={true}
          onExpandToggle={onExpandToggle}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      );

      expect(screen.getByText('Slicer Controls')).toBeInTheDocument();

      const buttons = screen.getAllByRole('button');
      // Header collapse/expand toggle + Axis buttons: X, Y, Z
      expect(buttons.length).toBe(4);
      fireEvent.click(screen.getByRole('button', { name: 'X' }));
      expect(onUpdate).toHaveBeenCalledWith({ axis: 0 });
      fireEvent.click(screen.getByRole('button', { name: /slicer controls/i }));
      expect(onExpandToggle).toHaveBeenCalledTimes(1);
    });

    it('returns null when not enabled', () => {
      const onUpdate = vi.fn();
      const onExpandToggle = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();
      
      const { container } = render(
        <SlicerPanel
          enabled={false}
          offset={0}
          axis={2}
          expanded={true}
          onExpandToggle={onExpandToggle}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      );

      expect(container.firstChild).toBeNull();
    });

    it('handles offset slider changes', () => {
        const onUpdate = vi.fn();
        const onExpandToggle = vi.fn();
        const setIsDragging = vi.fn();
        const setDraggingParam = vi.fn();
        
        render(
          <SlicerPanel
            enabled={true}
            offset={0}
            axis={2}
            expanded={true}
            onExpandToggle={onExpandToggle}
            onUpdate={onUpdate}
            isDragging={false}
            draggingParam={null}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
          />
        );
  
        const sliders = screen.getAllByRole('slider');
        expect(sliders.length).toBeGreaterThan(0);
        fireEvent.change(sliders[0]!, { target: { value: '1.5' } });
        expect(onUpdate).toHaveBeenCalledWith({ offset: 1.5 });
    });

    it('handles dragging events on slicer slider', () => {
      const onUpdate = vi.fn();
      const onExpandToggle = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();
      
      render(
        <SlicerPanel
          enabled={true}
          offset={0}
          axis={2}
          expanded={true}
          onExpandToggle={onExpandToggle}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      );

      const slider = screen.getAllByRole('slider')[0]!;
      
      fireEvent.mouseDown(slider);
      expect(setIsDragging).toHaveBeenCalledWith(true);
      expect(setDraggingParam).toHaveBeenCalledWith('slicer');
      
      fireEvent.mouseUp(slider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
      expect(setDraggingParam).toHaveBeenCalledWith(null);

      fireEvent.touchStart(slider);
      expect(setIsDragging).toHaveBeenCalledWith(true);

      fireEvent.touchEnd(slider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
    });

    it('toggles expansion when header is clicked and hides controls when collapsed', () => {
      const onUpdate = vi.fn();
      const onExpandToggle = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();

      render(
        <SlicerPanel
          enabled={true}
          offset={0}
          axis={1}
          expanded={false}
          onExpandToggle={onExpandToggle}
          onUpdate={onUpdate}
          isDragging={true}
          draggingParam="param1"
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      );

      expect(screen.queryByRole('slider')).not.toBeInTheDocument();
      fireEvent.click(screen.getByText('Slicer Controls'));
      expect(onExpandToggle).toHaveBeenCalledTimes(1);
    });

    it('matches visible Offset label with Slicer Offset aria-label and groups X/Y/Z axis toggles', () => {
      render(
        <SlicerPanel
          enabled={true}
          offset={0.25}
          axis={0}
          expanded={true}
          onExpandToggle={vi.fn()}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      expect(screen.getByText('Offset')).toBeInTheDocument();
      expect(screen.getByRole('slider', { name: 'Slicer Offset' })).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Slicer axis' })).toBeInTheDocument();
    });
  });
});
