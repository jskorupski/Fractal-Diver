import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { RefiningStatusChip } from './RefiningStatusChip';

describe('RefiningStatusChip', () => {
  it('stays unmounted when visible is false', () => {
    render(<RefiningStatusChip visible={false} />);
    expect(screen.queryByTestId('refining-status-chip')).toBeNull();
  });

  it('mounts with polite Refining status and indeterminate progress bar (no value attribute or percentage text)', () => {
    render(<RefiningStatusChip visible={true} />);

    const chip = screen.getByTestId('refining-status-chip');
    expect(chip.querySelector('[role="status"]')?.textContent).toBe('Refining');
    expect(chip.textContent).not.toContain('%');

    const progressEl = screen.getByRole('progressbar', {
      name: /refining high-resolution fractal/i,
    }) as HTMLProgressElement;
    expect(progressEl.hasAttribute('value')).toBe(false);
    expect(progressEl.hasAttribute('max')).toBe(false);
  });
});
