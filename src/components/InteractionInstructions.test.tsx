/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { InteractionInstructions } from './InteractionInstructions';

describe('InteractionInstructions', () => {
  it('renders dark-backdrop title, Slicer-as-Doorway step-inside label, and transient nav notice', () => {
    const onStepInside = vi.fn();
    const onSurfaceOneLevel = vi.fn();
    const onSurfaceToOverview = vi.fn();

    const { rerender } = render(
      <InteractionInstructions
        isDragging={false}
        focusDist={2.5}
        isInside={false}
        slicerEnabled={true}
        navNotice={null}
        onStepInside={onStepInside}
        onSurfaceOneLevel={onSurfaceOneLevel}
        onSurfaceToOverview={onSurfaceToOverview}
      />,
    );

    const h1 = screen.getByRole('heading', { level: 1, name: /Fractal Diver/i });
    expect(h1.parentElement?.className).toContain('bg-black/65');

    const stepBtn = screen.getByTestId('step-inside-btn');
    expect(stepBtn).toHaveAttribute('aria-label', 'Step inside through slicer');
    expect(stepBtn.className).toContain('min-w-11 min-h-11 sm:min-w-9 sm:min-h-9');
    fireEvent.click(stepBtn);
    expect(onStepInside).toHaveBeenCalledTimes(1);

    expect(screen.getByTestId('nav-notice').className).toContain('opacity-0');

    rerender(
      <InteractionInstructions
        isDragging={false}
        focusDist={2.5}
        isInside={true}
        slicerEnabled={false}
        navNotice="Aim at fractal to step inside"
        onStepInside={onStepInside}
        onSurfaceOneLevel={onSurfaceOneLevel}
        onSurfaceToOverview={onSurfaceToOverview}
      />,
    );

    expect(screen.getByTestId('step-inside-btn')).toHaveAttribute(
      'aria-label',
      'Step to next chamber',
    );
    const notice = screen.getByTestId('nav-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice.className).toContain('opacity-100');
    expect(notice.textContent).toBe('Aim at fractal to step inside');
  });
});
