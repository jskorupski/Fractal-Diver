/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import DebugPanel from './DebugPanel';

describe('DebugPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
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

    expect(screen.getByRole('heading', { level: 2, name: /engine telemetry/i })).toBeInTheDocument();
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
    expect(screen.queryByRole('heading', { level: 2, name: /engine telemetry/i })).not.toBeInTheDocument();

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

  it('does not slam GPU mid-keystroke, handles scientific notation (1e9 -> 800), cancels on Escape, syncs immediately on fractal switch/readOnly, and resets overrides', () => {
    const onUpdateKnobs = vi.fn();
    const onResetKnobs = vi.fn();
    const { rerender } = render(
      <DebugPanel
        {...baseProps}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={onResetKnobs}
      />,
    );

    expect(screen.getByTestId('debug-panel')).toHaveAttribute('role', 'region');

    // Mid-keystroke typing "0", "0.", "0.000" into settled epsilon must NOT call onUpdateKnobs
    const setEps = document.getElementById('dbg-set-eps') as HTMLInputElement;
    fireEvent.focus(setEps);
    fireEvent.change(setEps, { target: { value: '0' } });
    fireEvent.change(setEps, { target: { value: '0.' } });
    fireEvent.change(setEps, { target: { value: '0.000' } });
    expect(onUpdateKnobs).not.toHaveBeenCalled();

    // Pressing Escape cancels draft cleanly without committing
    fireEvent.keyDown(setEps, { key: 'Escape' });
    expect(onUpdateKnobs).not.toHaveBeenCalled();
    expect(setEps.value).toBe('0.000050');

    // Scientific notation "1e9" in Int. Steps clamps to 800 (not parseInt -> 1) on Enter
    const intSteps = document.getElementById('dbg-int-steps') as HTMLInputElement;
    fireEvent.focus(intSteps);
    fireEvent.change(intSteps, { target: { value: '1e9' } });
    expect(onUpdateKnobs).not.toHaveBeenCalled();
    fireEvent.keyDown(intSteps, { key: 'Enter' });
    expect(onUpdateKnobs).toHaveBeenCalledWith({ interactiveSteps: 800 });

    // Switching fractal immediately syncs displayed values and drops active focused draft
    fireEvent.focus(intSteps);
    fireEvent.change(intSteps, { target: { value: '42' } });
    rerender(
      <DebugPanel
        {...baseProps}
        fractalType={2}
        currentInteractiveIterations={32}
        performanceKnobs={{ ...baseProps.performanceKnobs, interactiveSteps: 80 }}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={onResetKnobs}
      />,
    );
    expect(intSteps.value).toBe('80');

    // Reset performance overrides button invokes onResetKnobs and immediately updates displayed values (Julia default interactiveSteps = 96)
    fireEvent.click(screen.getByRole('button', { name: /Reset performance overrides/i }));
    expect(onResetKnobs).toHaveBeenCalledTimes(1);
    expect(intSteps.value).toBe('96');
  });

  it('prevents Escape from committing cancelled draft and Enter from double-committing when input has real DOM focus', () => {
    const onUpdateKnobs = vi.fn();
    const onResetKnobs = vi.fn();
    const { rerender } = render(
      <DebugPanel
        {...baseProps}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={onResetKnobs}
      />,
    );

    const setEps = document.getElementById('dbg-set-eps') as HTMLInputElement;
    act(() => {
      setEps.focus();
    });
    expect(document.activeElement).toBe(setEps);
    fireEvent.change(setEps, { target: { value: '0.000' } });
    fireEvent.keyDown(setEps, { key: 'Escape' });
    expect(document.activeElement).not.toBe(setEps);
    expect(onUpdateKnobs).not.toHaveBeenCalled();
    expect(setEps.value).toBe('0.000050');

    // Focusing again after Escape still commits cleanly on normal blur
    act(() => {
      setEps.focus();
    });
    fireEvent.change(setEps, { target: { value: '0.0002' } });
    act(() => {
      setEps.blur();
    });
    expect(onUpdateKnobs).toHaveBeenCalledTimes(1);
    expect(onUpdateKnobs).toHaveBeenLastCalledWith({ settledEpsilon: 0.0002 });
    expect(setEps.value).toBe('0.000200');

    // Pressing Enter with real DOM focus commits exactly once (no duplicate blur commit)
    const intSteps = document.getElementById('dbg-int-steps') as HTMLInputElement;
    act(() => {
      intSteps.focus();
    });
    expect(document.activeElement).toBe(intSteps);
    fireEvent.change(intSteps, { target: { value: '1e9' } });
    fireEvent.keyDown(intSteps, { key: 'Enter' });
    expect(document.activeElement).not.toBe(intSteps);
    expect(onUpdateKnobs).toHaveBeenCalledTimes(2);
    expect(onUpdateKnobs).toHaveBeenLastCalledWith({ interactiveSteps: 800 });
    expect(intSteps.value).toBe('800');

    // Clicking Reset immediately updates displayed values back to Mandelbulb defaults without waiting 500ms,
    // and syncs immediately when resetKnobs delivers tier-adapted settled props
    fireEvent.click(screen.getByRole('button', { name: /Reset performance overrides/i }));
    expect(onResetKnobs).toHaveBeenCalledTimes(1);
    expect(setEps.value).toBe('0.000100');
    expect(intSteps.value).toBe('120');

    rerender(
      <DebugPanel
        {...baseProps}
        performanceKnobs={{ ...baseProps.performanceKnobs, settledSteps: 240, settledEpsilon: 0.0001 }}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={onResetKnobs}
      />,
    );
    expect((document.getElementById('dbg-set-steps') as HTMLInputElement).value).toBe('240');
  });

  it('displays the DF64 FMA/SPLIT kernel badge alongside the unchanged precision regime pill', () => {
    const { rerender, container } = render(
      <DebugPanel {...baseProps} activeDf64={true} df64Kernel="fma" />,
    );
    expect(container.querySelector('.fd-accent-pill')?.textContent?.trim()).toBe('DF64');
    expect(screen.getByTestId('df64-kernel-badge').textContent?.trim()).toBe('fma');

    rerender(<DebugPanel {...baseProps} activeDf64={true} fractalType={1} df64Kernel="split" />);
    expect(container.querySelector('.fd-accent-pill')?.textContent?.trim()).toBe('TF72');
    expect(screen.getByTestId('df64-kernel-badge').textContent?.trim()).toBe('split');
    expect(screen.getByText('2.00×')).toBeInTheDocument();

    rerender(<DebugPanel {...baseProps} dprRef={{ current: 0.375 }} />);
    expect(screen.getByText('0.375×')).toBeInTheDocument();

    rerender(<DebugPanel {...baseProps} fractalType={2} dprRef={{ current: 0.5 }} />);
    expect(screen.getByText('0.50×')).toBeInTheDocument();
  });

  it('displays full Menger Sponge name without truncation and pauses 2Hz poll when settled & locked', () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const { rerender } = render(
      <DebugPanel {...baseProps} fractalType={1} isSettledQualityLocked={true} isInteracting={false} />,
    );

    const worldVal = screen.getByText('Menger Sponge');
    expect(worldVal.className).not.toContain('truncate');
    expect(worldVal.parentElement?.className).toContain('col-span-2');
    expect(setIntervalSpy).not.toHaveBeenCalled();

    rerender(
      <DebugPanel {...baseProps} fractalType={1} isSettledQualityLocked={false} isInteracting={false} />,
    );
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 500);
  });

  it('uses tier-deterministic Auto settled defaults for data-modified and Math.floor for Buffer dims', () => {
    render(
      <DebugPanel
        {...baseProps}
        gpuTierId="mobile-high"
        fractalType={0}
        currentSettledIterations={18}
        performanceKnobs={{ ...baseProps.performanceKnobs, settledEpsilon: 0.00005, settledSteps: 800 }}
        viewportSize={{ width: 430, height: 932 }}
        dprRef={{ current: 0.1875 }}
      />,
    );
    expect(document.getElementById('dbg-set-iter')).not.toHaveAttribute('data-modified');
    expect(document.getElementById('dbg-set-eps')).not.toHaveAttribute('data-modified');
    // 430 * 0.1875 = 80.625 -> ViewportSizer Math.floor => 80 (not Math.round 81)
    expect(screen.getByText('80 × 174 px')).toBeInTheDocument();
  });

  it('ignores empty/NaN/readOnly commits, supports fallback reset without onResetKnobs, and handles unknown fractalType', () => {
    const onUpdateKnobs = vi.fn();
    const { rerender } = render(
      <DebugPanel
        {...baseProps}
        fractalType={99}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={undefined}
      />,
    );
    expect(screen.getByText('World 99')).toBeInTheDocument();

    const intSteps = document.getElementById('dbg-int-steps') as HTMLInputElement;
    fireEvent.focus(intSteps);
    fireEvent.change(intSteps, { target: { value: '' } });
    fireEvent.blur(intSteps);
    fireEvent.focus(intSteps);
    fireEvent.change(intSteps, { target: { value: 'abc' } });
    fireEvent.blur(intSteps);
    expect(onUpdateKnobs).not.toHaveBeenCalled();

    // Unfocused change commits immediately
    fireEvent.change(intSteps, { target: { value: '220' } });
    expect(onUpdateKnobs).toHaveBeenLastCalledWith({ interactiveSteps: 220 });

    // Valid world without onResetKnobs falls back to calling onUpdateKnobs with defaults
    onUpdateKnobs.mockClear();
    rerender(
      <DebugPanel
        {...baseProps}
        fractalType={0}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Reset performance overrides/i }));
    expect(onUpdateKnobs).toHaveBeenCalledTimes(1);
    expect(onUpdateKnobs).toHaveBeenCalledWith(
      expect.objectContaining({ interactiveSteps: expect.any(Number), settledSteps: expect.any(Number) }),
    );

    // Read-only mode ignores focus/change/reset
    onUpdateKnobs.mockClear();
    rerender(
      <DebugPanel
        {...baseProps}
        isInteracting={true}
        onUpdateKnobs={onUpdateKnobs}
        onResetKnobs={undefined}
      />,
    );
    fireEvent.focus(document.getElementById('dbg-int-steps') as HTMLInputElement);
    fireEvent.change(document.getElementById('dbg-int-steps') as HTMLInputElement, { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /Reset performance overrides/i }));
    expect(onUpdateKnobs).not.toHaveBeenCalled();
  });
});
