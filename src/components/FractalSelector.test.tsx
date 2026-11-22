/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { FractalSelector } from './FractalSelector';
import { FRACTAL_NAMES } from '../constants/fractals';

describe('FractalSelector', () => {
  it('renders and calls onResetView', () => {
    const onFractalChange = vi.fn();
    const onResetView = vi.fn();

    render(
      <FractalSelector
        fractalType={0}
        onFractalChange={onFractalChange}
        onResetView={onResetView}
      />,
    );

    const resetButton = screen.getByTitle(/reset view/i);
    expect(resetButton).toBeInTheDocument();
    fireEvent.click(resetButton);
    expect(onResetView).toHaveBeenCalledTimes(1);
  });

  it('displays the current fractal name', () => {
    const onFractalChange = vi.fn();
    const onResetView = vi.fn();

    render(
      <FractalSelector
        fractalType={1}
        onFractalChange={onFractalChange}
        onResetView={onResetView}
      />,
    );

    expect(screen.getByText(FRACTAL_NAMES['1'])).toBeInTheDocument();
  });

  it('selects another fractal type from the dropdown menu', async () => {
    const onFractalChange = vi.fn();
    const onResetView = vi.fn();

    render(
      <FractalSelector
        fractalType={0}
        onFractalChange={onFractalChange}
        onResetView={onResetView}
      />,
    );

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
      fireEvent.focus(juliaOption);
      fireEvent.mouseMove(juliaOption);
    });
    await act(async () => {
      fireEvent.click(juliaOption);
    });

    expect(onFractalChange).toHaveBeenCalledWith(2);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('supports keyboard navigation (ArrowDown/ArrowUp/Home/End/Enter/Space) without Space keyup self-close', async () => {
    const onFractalChange = vi.fn();
    const onResetView = vi.fn();

    render(
      <FractalSelector
        fractalType={1}
        onFractalChange={onFractalChange}
        onResetView={onResetView}
      />,
    );

    const trigger = screen.getByRole('combobox');
    trigger.focus();

    // Opening via Space must keep listbox open even when the Space keyup fires inside the listbox
    await act(async () => {
      fireEvent.keyDown(trigger, { key: ' ' });
    });
    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyUp(document.activeElement || listbox, { key: ' ' });
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    // Navigate Home -> End -> ArrowUp -> ArrowDown -> Enter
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

    // Open with ArrowDown, move down, and commit with Space keydown + keyup
    await act(async () => {
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    });
    const reopenedList = screen.getByRole('listbox');
    await act(async () => {
      fireEvent.keyDown(reopenedList, { key: 'ArrowDown' });
      fireEvent.keyDown(reopenedList, { key: 'ArrowDown' });
      fireEvent.keyDown(reopenedList, { key: ' ' });
    });
    // Still open until keyup (native button activation contract)
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyUp(reopenedList, { key: ' ' });
    });
    expect(onFractalChange).toHaveBeenCalledWith(3);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes cleanly on Escape and outside pointerdown without changing selection', async () => {
    const onFractalChange = vi.fn();
    const onResetView = vi.fn();

    render(
      <div>
        <div data-testid="outside">Outside</div>
        <FractalSelector
          fractalType={0}
          onFractalChange={onFractalChange}
          onResetView={onResetView}
        />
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

    // Reopen and dismiss via outside pointerdown
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId('outside'));
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onFractalChange).not.toHaveBeenCalled();
  });

  it('renders optional Step Back button with aria-disabled guard when onStepBack is provided', () => {
    const onStepBack = vi.fn();
    const { rerender } = render(
      <FractalSelector
        fractalType={0}
        onFractalChange={vi.fn()}
        onResetView={vi.fn()}
        canStepBack={false}
        onStepBack={onStepBack}
      />,
    );

    const backBtn = screen.getByRole('button', { name: /step back/i });
    expect(backBtn).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(backBtn);
    expect(onStepBack).not.toHaveBeenCalled();

    rerender(
      <FractalSelector
        fractalType={0}
        onFractalChange={vi.fn()}
        onResetView={vi.fn()}
        canStepBack={true}
        onStepBack={onStepBack}
      />,
    );
    expect(backBtn).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(backBtn);
    expect(onStepBack).toHaveBeenCalledTimes(1);
  });

  it('restores focus to trigger on Tab and closes via Escape pressed on trigger', async () => {
    render(
      <FractalSelector
        fractalType={0}
        onFractalChange={vi.fn()}
        onResetView={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: /select fractal/i });
    await act(async () => {
      fireEvent.click(trigger);
    });
    const listbox = screen.getByRole('listbox');
    await act(async () => {
      fireEvent.keyDown(listbox, { key: 'Tab' });
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(trigger, { key: 'Escape' });
    });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
