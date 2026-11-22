/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import DebugPanel from './DebugPanel';

describe('DebugPanel', () => {
  const baseProps = {
    expanded: true,
    onClose: vi.fn(),
    currentInteractiveIterations: 12,
    currentSettledIterations: 18,
    settleTimeRef: { current: 0.5 },
    fractalType: 0,
    renderCountRef: { current: 3 },
    fpsRef: { current: 60 },
    dprRef: { current: 2 },
    tileCountRef: { current: 4 },
    gpuTierId: 'desktop-high' as const,
    isInteracting: false,
    performanceKnobs: {
      interactiveSteps: 120,
      settledSteps: 360,
      interactiveEpsilon: 0.0005,
      settledEpsilon: 0.00005,
    },
    onUpdateKnobs: vi.fn(),
  };

  it('uses an h2 heading, >=24px close button, linked input labels, and readOnly state during interaction', () => {
    const onClose = vi.fn();
    const { rerender } = render(<DebugPanel {...baseProps} onClose={onClose} />);

    expect(screen.getByRole('heading', { level: 2, name: /debug/i })).toBeInTheDocument();
    const closeBtn = screen.getByRole('button', { name: 'Close Debug Panel' });
    expect(closeBtn.className).toContain('min-w-6');
    expect(closeBtn.className).toContain('min-h-6');
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);

    expect(document.getElementById('dbg-int-eps')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('dbg-set-eps')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('dbg-int-iter')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('dbg-set-iter')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('dbg-int-steps')).toBeInstanceOf(HTMLInputElement);
    expect(document.getElementById('dbg-set-steps')).toBeInstanceOf(HTMLInputElement);

    const intSteps = screen.getByLabelText('Int. Steps:') as HTMLInputElement;
    expect(intSteps.readOnly).toBe(false);

    rerender(<DebugPanel {...baseProps} isInteracting={true} />);
    expect((screen.getByLabelText('Int. Steps:') as HTMLInputElement).readOnly).toBe(true);
  });

  it('syncs immediately on open, preserves draft typing while focused, and clamps integer overrides', () => {
    const onUpdateKnobs = vi.fn();
    const { rerender } = render(
      <DebugPanel {...baseProps} expanded={false} onUpdateKnobs={onUpdateKnobs} />,
    );
    expect(screen.queryByRole('heading', { level: 2, name: /debug/i })).not.toBeInTheDocument();

    rerender(<DebugPanel {...baseProps} expanded={true} onUpdateKnobs={onUpdateKnobs} />);
    const intSteps = screen.getByLabelText('Int. Steps:') as HTMLInputElement;
    expect(intSteps.value).toBe('120');

    const intEps = document.getElementById('dbg-int-eps') as HTMLInputElement;
    fireEvent.focus(intEps);
    fireEvent.change(intEps, { target: { value: '0.000' } });
    expect(intEps.value).toBe('0.000');

    fireEvent.focus(intSteps);
    fireEvent.change(intSteps, { target: { value: '9999' } });
    fireEvent.blur(intSteps);
    expect(onUpdateKnobs).toHaveBeenCalledWith({ interactiveSteps: 800 });
    expect(intSteps.value).toBe('800');
  });
});
