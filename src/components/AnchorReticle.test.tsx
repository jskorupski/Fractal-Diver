/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { createRef } from 'react';
import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AnchorReticle, type AnchorReticleHandle } from './AnchorReticle';

describe('AnchorReticle', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders hidden by default and triggers transient dive and phase pulses cleanly', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList);

    const ref = createRef<AnchorReticleHandle>();
    render(<AnchorReticle ref={ref} />);

    const el = screen.getByTestId('anchor-reticle');
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el.style.opacity).toBe('0');

    act(() => {
      ref.current?.show(640, 360, 'dive');
    });
    expect(el.style.borderStyle).toBe('solid');
    expect(el.style.transform).toContain('translate3d(622px, 342px, 0)');
    expect(el.style.transform).toContain('scale(1.35)');

    act(() => {
      ref.current?.show(100, 200, 'phase');
    });
    expect(el.style.borderStyle).toBe('dashed');
    expect(el.style.transform).toContain('translate3d(82px, 182px, 0)');

    act(() => {
      ref.current?.show(320, 240, 'surface');
    });
    expect(el.style.borderStyle).toBe('solid');
    expect(el.style.transform).toContain('scale(1.85)');

    act(() => {
      vi.advanceTimersByTime(360);
    });
    expect(el.style.opacity).toBe('0');
  });

  it('respects prefers-reduced-motion without scaling and cleans up timers on unmount', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList);

    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const ref = createRef<AnchorReticleHandle>();
    const { unmount } = render(<AnchorReticle ref={ref} />);

    act(() => {
      ref.current?.show(300, 150, 'dive');
    });
    const el = screen.getByTestId('anchor-reticle');
    expect(el.style.transform).toContain('scale(1)');

    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });
});
