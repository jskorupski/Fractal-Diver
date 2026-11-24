/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

describe('Select UI primitive', () => {
  it('scrolls active options into view on open and keyboard navigation and labels the listbox', async () => {
    const scrollSpy = vi.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    try {
      const onChange = vi.fn();
      render(
        <Select value="1" onValueChange={onChange}>
          <SelectTrigger aria-label="Select fractal">
            <SelectValue>Menger Sponge</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="0">Mandelbulb</SelectItem>
            <SelectItem value="1">Menger Sponge</SelectItem>
            <SelectItem value="2">Julia Set</SelectItem>
            <SelectItem value="3">Sierpinski</SelectItem>
          </SelectContent>
        </Select>,
      );

      const trigger = screen.getByRole('combobox', { name: 'Select fractal' });
      await act(async () => {
        fireEvent.click(trigger);
      });

      const listbox = screen.getByRole('listbox', { name: 'Select fractal' });
      expect(listbox).toBeInTheDocument();
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

      scrollSpy.mockClear();
      await act(async () => {
        fireEvent.keyDown(listbox, { key: 'ArrowDown' });
      });
      expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Julia Set' }));
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

      scrollSpy.mockClear();
      await act(async () => {
        fireEvent.keyDown(listbox, { key: 'End' });
      });
      expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Sierpinski' }));
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

      scrollSpy.mockClear();
      await act(async () => {
        fireEvent.keyDown(listbox, { key: 'Home' });
      });
      expect(document.activeElement).toBe(screen.getByRole('option', { name: 'Mandelbulb' }));
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });
});
