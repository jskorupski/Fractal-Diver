/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { FractalSelector } from './FractalSelector';
import { FRACTAL_NAMES } from '../constants/fractals';

describe('FractalSelector', () => {
  it('displays the current fractal name and dynamically colored SVG specimen', async () => {
    render(
      <FractalSelector
        fractalType={1}
        onFractalChange={vi.fn()}
        paletteStates={{ 1: ['#ff6600', '#112233'], 2: ['#00e5ff', '#102030'] }}
      />,
    );
    expect(screen.getByText(FRACTAL_NAMES['1'])).toBeInTheDocument();
    const trigger = screen.getByRole('combobox', { name: /select fractal/i });
    const triggerGlyph = trigger.querySelector('svg[data-fractal-specimen="1"]');
    expect(triggerGlyph).not.toBeNull();
    expect(triggerGlyph).toHaveAttribute('data-base-color', '#ff6600');
    expect(triggerGlyph).toHaveAttribute('data-accent-color', '#112233');
    expect(trigger.querySelector('img')).toBeNull();

    await act(async () => {
      fireEvent.click(trigger);
    });
    const juliaOption = screen.getByRole('option', { name: FRACTAL_NAMES['2'] });
    const juliaGlyph = juliaOption.querySelector('svg[data-fractal-specimen="2"]');
    expect(juliaGlyph).not.toBeNull();
    expect(juliaGlyph).toHaveAttribute('data-base-color', '#00e5ff');
    expect(juliaGlyph).toHaveAttribute('data-accent-color', '#102030');
    expect(juliaOption.querySelector('img')).toBeNull();
  });

  it('selects another fractal type from the visual world gallery', async () => {
    const onFractalChange = vi.fn();

    render(<FractalSelector fractalType={0} onFractalChange={onFractalChange} />);

    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await act(async () => {
      fireEvent.click(trigger);
    });

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const selectedOption = screen.getByRole('option', { name: FRACTAL_NAMES['0'] });
    expect(selectedOption).toHaveAttribute('aria-selected', 'true');

    const juliaOption = screen.getByRole('option', { name: FRACTAL_NAMES['2'] });
    expect(juliaOption).toHaveAttribute('aria-selected', 'false');
    await act(async () => {
      fireEvent.click(juliaOption);
    });

    expect(onFractalChange).toHaveBeenCalledWith(2);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('supports keyboard navigation (Arrow/Home/End/Enter/Space) without Space keyup self-close', async () => {
    const onFractalChange = vi.fn();

    render(<FractalSelector fractalType={1} onFractalChange={onFractalChange} />);

    const trigger = screen.getByRole('combobox');
    trigger.focus();

    await act(async () => {
      fireEvent.keyDown(trigger, { key: ' ' });
    });
    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyUp(document.activeElement || listbox, { key: ' ' });
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(listbox, { key: 'End' });
    });
    expect(document.activeElement).toBe(screen.getByRole('option', { name: FRACTAL_NAMES['5'] }));

    await act(async () => {
      fireEvent.keyDown(listbox, { key: 'Home' });
    });
    expect(document.activeElement).toBe(screen.getByRole('option', { name: FRACTAL_NAMES['0'] }));

    await act(async () => {
      fireEvent.keyDown(listbox, { key: 'ArrowDown' });
      fireEvent.keyDown(listbox, { key: 'ArrowDown' });
      fireEvent.keyDown(listbox, { key: 'ArrowUp' });
      fireEvent.keyDown(listbox, { key: 'Enter' });
    });
    expect(onFractalChange).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    });
    const reopenedList = screen.getByRole('listbox');
    await act(async () => {
      fireEvent.keyDown(reopenedList, { key: 'ArrowDown' });
      fireEvent.keyDown(reopenedList, { key: 'ArrowDown' });
      fireEvent.keyDown(reopenedList, { key: ' ' });
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyUp(reopenedList, { key: ' ' });
    });
    expect(onFractalChange).toHaveBeenCalledWith(3);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes cleanly on Escape, Tab, and outside pointerdown without changing selection', async () => {
    const onFractalChange = vi.fn();

    render(
      <div>
        <div data-testid="outside">Outside</div>
        <FractalSelector fractalType={0} onFractalChange={onFractalChange} />
      </div>,
    );

    const trigger = screen.getByRole('combobox');
    await act(async () => {
      fireEvent.click(trigger);
    });
    const listbox = screen.getByRole('listbox');

    await act(async () => {
      fireEvent.keyDown(listbox, { key: 'Escape' });
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      fireEvent.click(trigger);
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Tab' });
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      fireEvent.click(trigger);
    });
    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId('outside'));
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onFractalChange).not.toHaveBeenCalled();
  });
});
