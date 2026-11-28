import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { RefiningStatusChip, type RefiningStatusChipHandle } from './RefiningStatusChip';

describe('RefiningStatusChip', () => {
  it('stays unmounted when visible is false', () => {
    render(<RefiningStatusChip visible={false} initialProgress={42} />);
    expect(screen.queryByTestId('refining-status-chip')).toBeNull();
  });

  it('mounts in indeterminate state without value attribute when initialProgress is null, then updates imperatively via ref', () => {
    const chipRef = createRef<RefiningStatusChipHandle>();
    const { rerender } = render(
      <RefiningStatusChip ref={chipRef} visible={true} initialProgress={null} />,
    );

    const chip = screen.getByTestId('refining-status-chip');
    expect(chip.querySelector('[role="status"]')?.textContent).toBe('Refining');

    const progressEl = screen.getByRole('progressbar', {
      name: /refining high-resolution fractal/i,
    }) as HTMLProgressElement;
    expect(progressEl.hasAttribute('value')).toBe(false);

    const pctEl = chip.querySelector('.fd-refining-pct') as HTMLElement;
    const sepEl = chip.querySelector('.fd-refining-sep') as HTMLElement;
    expect(pctEl.classList.contains('hidden')).toBe(true);
    expect(sepEl.classList.contains('hidden')).toBe(true);
    expect(pctEl.textContent).toBe('');

    // Clamp & update imperatively without React re-render
    chipRef.current?.setProgress(0);
    expect(progressEl.value).toBe(1);
    expect(pctEl.textContent).toBe('1%');
    expect(pctEl.classList.contains('hidden')).toBe(false);
    expect(sepEl.classList.contains('hidden')).toBe(false);

    chipRef.current?.setProgress(73);
    expect(progressEl.value).toBe(73);
    expect(pctEl.textContent).toBe('73%');

    chipRef.current?.setProgress(100);
    expect(progressEl.value).toBe(99);
    expect(pctEl.textContent).toBe('99%');

    // Revert cleanly back to indeterminate
    chipRef.current?.setProgress(null);
    expect(progressEl.hasAttribute('value')).toBe(false);
    expect(pctEl.classList.contains('hidden')).toBe(true);
    expect(pctEl.textContent).toBe('');

    // Re-mounting with initial determinate value applies it synchronously
    rerender(<RefiningStatusChip ref={chipRef} visible={false} initialProgress={null} />);
    rerender(<RefiningStatusChip ref={chipRef} visible={true} initialProgress={42} />);
    const remountedProgress = screen.getByRole('progressbar', {
      name: /refining high-resolution fractal/i,
    }) as HTMLProgressElement;
    expect(remountedProgress.value).toBe(42);
    expect(screen.getByTestId('refining-status-chip').querySelector('.fd-refining-pct')?.textContent).toBe('42%');
  });
});
