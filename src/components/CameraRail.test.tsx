/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { formatScaleReadout } from '../utils/viewHistory';
import { CameraRail } from './CameraRail';

describe('CameraRail', () => {
  it('fits deep-zoom scientific scale readout (1.0×10¹²) cleanly within narrow mobile rail', () => {
    const scaleReadout = formatScaleReadout(5e-12);
    render(
      <CameraRail
        navMode="inspect"
        flyHoldDir={0}
        isFlyHolding={false}
        hideChromeOnDrag={false}
        uiHidden={false}
        isSliderDragging={false}
        isAtPrecisionLimit={true}
        canSurface={true}
        canOverview={true}
        scaleReadout={scaleReadout}
        onZoomInOneLevel={vi.fn()}
        onSurfaceOneLevelClick={vi.fn()}
        onSurfaceToOverview={vi.fn()}
        onToggleNavMode={vi.fn()}
        onFlyPointerDown={() => vi.fn()}
        onFlyClick={() => vi.fn()}
      />,
    );

    const readout = screen.getByTestId('scale-readout');
    const valueSpan = readout.querySelector('.fd-scale-value')!;
    expect(valueSpan.className).toContain('text-[8.5px]');
    expect(valueSpan.className).toContain('sm:text-[10px]');
    expect(valueSpan.className).toContain('tracking-tighter');
    expect(valueSpan.textContent).toBe('1.0×1012');
    expect(screen.getByTestId('precision-limit-badge')).toHaveTextContent('Max');
  });
});
