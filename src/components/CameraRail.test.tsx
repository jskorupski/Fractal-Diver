/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { fireEvent, render, screen } from '@testing-library/react';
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
    expect(valueSpan.textContent).toBe('1.0×1012');
    expect(screen.getByTestId('precision-limit-badge')).toHaveTextContent('Max');
    expect(screen.getByTestId('zoom-in-btn')).toBeDisabled();
  });

  it('wires Inspect/Fly actions, pressed states, disabled flags, and inert uiHidden rail state', () => {
    const onZoomInOneLevel = vi.fn();
    const onSurfaceOneLevelClick = vi.fn();
    const onSurfaceToOverview = vi.fn();
    const onToggleNavMode = vi.fn();
    const onFlyDownFwd = vi.fn();
    const onFlyClickBack = vi.fn();

    const { rerender } = render(
      <CameraRail
        navMode="inspect"
        flyHoldDir={0}
        isFlyHolding={false}
        hideChromeOnDrag={false}
        uiHidden={false}
        isSliderDragging={false}
        isAtPrecisionLimit={false}
        canSurface={true}
        canOverview={true}
        scaleReadout={formatScaleReadout(1)}
        onZoomInOneLevel={onZoomInOneLevel}
        onSurfaceOneLevelClick={onSurfaceOneLevelClick}
        onSurfaceToOverview={onSurfaceToOverview}
        onToggleNavMode={onToggleNavMode}
        onFlyPointerDown={(dir) => (dir === 1 ? onFlyDownFwd : vi.fn())}
        onFlyClick={(dir) => (dir === -1 ? onFlyClickBack : vi.fn())}
      />,
    );

    fireEvent.click(screen.getByTestId('zoom-in-btn'));
    fireEvent.click(screen.getByTestId('surface-one-btn'));
    fireEvent.click(screen.getByTestId('surface-overview-btn'));
    fireEvent.click(screen.getByTestId('fly-mode-btn'));
    expect(onZoomInOneLevel).toHaveBeenCalledTimes(1);
    expect(onSurfaceOneLevelClick).toHaveBeenCalledTimes(1);
    expect(onSurfaceToOverview).toHaveBeenCalledTimes(1);
    expect(onToggleNavMode).toHaveBeenCalledTimes(1);

    rerender(
      <CameraRail
        navMode="fly"
        flyHoldDir={-1}
        isFlyHolding={true}
        hideChromeOnDrag={true}
        uiHidden={true}
        isSliderDragging={false}
        isAtPrecisionLimit={false}
        canSurface={false}
        canOverview={false}
        scaleReadout={formatScaleReadout(1)}
        onZoomInOneLevel={onZoomInOneLevel}
        onSurfaceOneLevelClick={onSurfaceOneLevelClick}
        onSurfaceToOverview={onSurfaceToOverview}
        onToggleNavMode={onToggleNavMode}
        onFlyPointerDown={(dir) => (dir === 1 ? onFlyDownFwd : vi.fn())}
        onFlyClick={(dir) => (dir === -1 ? onFlyClickBack : vi.fn())}
      />,
    );

    const rail = screen.getByTestId('camera-rail');
    expect(rail).toHaveAttribute('inert');
    expect(rail).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('fly-back-btn')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.pointerDown(screen.getByTestId('fly-forward-btn'));
    fireEvent.click(screen.getByTestId('fly-back-btn'));
    expect(onFlyDownFwd).toHaveBeenCalledTimes(1);
    expect(onFlyClickBack).toHaveBeenCalledTimes(1);
  });
});
