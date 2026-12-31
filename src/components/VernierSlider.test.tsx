/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VernierSlider } from './VernierSlider';

describe('VernierSlider', () => {
  it('renders unipolar fill, inferred decimals, and defaults double-click reset to defaultValue when onReset is omitted', () => {
    const onChange = vi.fn();
    const { container } = render(
      <VernierSlider
        paramKey="power"
        label="Power"
        value={12}
        defaultValue={8}
        min={2}
        max={16}
        step={0.005}
        draggingParam={null}
        setIsDragging={vi.fn()}
        setDraggingParam={vi.fn()}
        onChange={onChange}
      />,
    );

    expect(screen.getByText('12.000')).toBeInTheDocument();
    const fill = container.querySelector('.fd-rail-fill') as HTMLElement;
    expect(fill.style.left).toBe('0%');
    expect(parseFloat(fill.style.width)).toBeCloseTo(((12 - 2) / 14) * 100, 4);

    const slider = screen.getByRole('slider', { name: 'Power' });
    fireEvent.doubleClick(slider);
    expect(onChange).toHaveBeenCalledWith(8);
  });

  it('renders bipolar fill and signed positive readout, prefers custom onReset, and cleans up drag state on unmount', () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    const setIsDragging = vi.fn();
    const setDraggingParam = vi.fn();

    const { container, unmount } = render(
      <VernierSlider
        paramKey="offset"
        label="Offset"
        value={0.5}
        defaultValue={0}
        min={-2}
        max={2}
        step={1}
        signed={true}
        draggingParam="offset"
        setIsDragging={setIsDragging}
        setDraggingParam={setDraggingParam}
        onChange={onChange}
        onReset={onReset}
      />,
    );

    expect(screen.getByText('+1')).toBeInTheDocument();
    const fill = container.querySelector('.fd-rail-fill') as HTMLElement;
    expect(fill.style.left).toBe('50%');
    expect(fill.style.width).toBe('12.5%');

    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Offset' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();

    unmount();
    expect(setIsDragging).toHaveBeenCalledWith(false);
    expect(setDraggingParam).toHaveBeenCalledWith(null);
  });

  it('hides sibling slider chrome while another parameter is actively dragged', () => {
    const { container } = render(
      <VernierSlider
        paramKey="a"
        label="Alpha"
        value={0.5}
        defaultValue={0.5}
        min={0}
        max={1}
        step={0.1}
        draggingParam="b"
        setIsDragging={vi.fn()}
        setDraggingParam={vi.fn()}
        onChange={vi.fn()}
      />,
    );

    expect(container.firstElementChild?.className).toContain('opacity-0');
    expect(container.firstElementChild?.className).toContain('pointer-events-none');
  });
});
