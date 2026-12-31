/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { STOP_HUD_PROPS } from '../utils/theme';
import type { ScaleReadoutData } from '../utils/viewHistory';
import { Icon } from './Icons';

interface CameraRailProps {
  navMode: 'inspect' | 'fly';
  flyHoldDir: 0 | 1 | -1;
  isFlyHolding: boolean;
  hideChromeOnDrag: boolean;
  uiHidden: boolean;
  isSliderDragging: boolean;
  isAtPrecisionLimit: boolean;
  canSurface: boolean;
  canOverview: boolean;
  scaleReadout: ScaleReadoutData;
  onZoomInOneLevel: () => void;
  onSurfaceOneLevelClick: () => void;
  onSurfaceToOverview: () => void;
  onToggleNavMode: () => void;
  onFlyPointerDown: (dir: 1 | -1) => (e: React.PointerEvent<HTMLButtonElement>) => void;
  onFlyClick: (dir: 1 | -1) => () => void;
}

/** Right-side vernier navigation rail for Powers-of-Ten zoom, Fit, and Fly mode thrusters. */
export const CameraRail: React.FC<CameraRailProps> = React.memo(({
  navMode,
  flyHoldDir,
  isFlyHolding,
  hideChromeOnDrag,
  uiHidden,
  isSliderDragging,
  isAtPrecisionLimit,
  canSurface,
  canOverview,
  scaleReadout,
  onZoomInOneLevel,
  onSurfaceOneLevelClick,
  onSurfaceToOverview,
  onToggleNavMode,
  onFlyPointerDown,
  onFlyClick,
}) => {
  const fadeOnCanvasDrag = hideChromeOnDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';
  const scaleReadoutOpacityCls = isSliderDragging
    ? 'opacity-0 pointer-events-none'
    : hideChromeOnDrag
      ? 'opacity-30 pointer-events-none'
      : 'opacity-100';

  return (
    <aside
      data-testid="camera-rail"
      data-nosnippet=""
      data-nav-mode={navMode}
      data-ghost={hideChromeOnDrag ? 'true' : undefined}
      aria-label="Camera navigation"
      {...STOP_HUD_PROPS}
      inert={uiHidden || undefined}
      aria-hidden={uiHidden || undefined}
      className={`fd-rail-dock transition-opacity duration-200 ${
        hideChromeOnDrag && !isFlyHolding ? 'pointer-events-none' : ''
      } ${uiHidden || isSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div data-nosnippet="" className="contents">
      {navMode === 'fly' ? (
        <button
          type="button"
          data-testid="fly-forward-btn"
          onPointerDown={onFlyPointerDown(1)}
          onClick={onFlyClick(1)}
          aria-label="Fly forward"
          aria-pressed={flyHoldDir === 1}
          title="Tap to step forward · Hold to fly smoothly (W / ↑)"
          className={`fd-focus fd-rail-btn touch-none select-none ${
            flyHoldDir === 1 ? 'fd-accent-pill opacity-100 pointer-events-auto' : fadeOnCanvasDrag
          }`}
        >
          <Icon name="fly" size={14} />
          <span className="fd-rail-lbl">Fwd</span>
        </button>
      ) : (
        <button
          type="button"
          data-testid="zoom-in-btn"
          onClick={onZoomInOneLevel}
          disabled={isAtPrecisionLimit}
          aria-label="Zoom in one level"
          title="Zoom in one level (+ / = / ])"
          className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
        >
          <Icon name="zoomIn" size={15} />
        </button>
      )}

      <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

      <div
        data-testid="scale-readout"
        className={`fd-vernier-readout flex flex-col items-center justify-center text-center transition-opacity ${scaleReadoutOpacityCls}`}
      >
        <span className="fd-scale-value text-[8.5px] sm:text-[10px] tracking-tighter sm:tracking-normal font-medium fd-ink whitespace-nowrap">
          {scaleReadout.exponent !== undefined ? (
            <>
              {scaleReadout.mantissa}×10<sup>{scaleReadout.exponent}</sup>
            </>
          ) : (
            scaleReadout.zoomLabel
          )}
        </span>
        {isAtPrecisionLimit && (
          <span
            data-testid="precision-limit-badge"
            title="Precision limit reached — zoom out to explore wider detail"
            className="fd-badge-max mt-0.5"
          >
            Max
          </span>
        )}
      </div>

      <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

      {navMode === 'fly' ? (
        <button
          type="button"
          data-testid="fly-back-btn"
          onPointerDown={onFlyPointerDown(-1)}
          onClick={onFlyClick(-1)}
          aria-label="Fly backward"
          aria-pressed={flyHoldDir === -1}
          title="Tap to step back · Hold to fly backward (S / ↓)"
          className={`fd-focus fd-rail-btn touch-none select-none ${
            flyHoldDir === -1 ? 'fd-accent-pill opacity-100 pointer-events-auto' : fadeOnCanvasDrag
          }`}
        >
          <Icon name="flyBack" size={14} />
          <span className="fd-rail-lbl">Back</span>
        </button>
      ) : (
        <button
          type="button"
          data-testid="surface-one-btn"
          onClick={onSurfaceOneLevelClick}
          disabled={!canSurface}
          aria-label="Zoom out one level"
          title="Zoom out one level (- / [ / 2-Finger Tap)"
          className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
        >
          <Icon name="zoomOut" size={15} />
        </button>
      )}

      <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

      <button
        type="button"
        data-testid="surface-overview-btn"
        onClick={onSurfaceToOverview}
        disabled={!canOverview}
        aria-label="Fit view"
        title="Fit view (F / 0)"
        className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
      >
        <Icon name="fit" size={14} />
        <span className="fd-rail-lbl">Fit</span>
      </button>

      <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

      <button
        type="button"
        data-testid="fly-mode-btn"
        onClick={onToggleNavMode}
        aria-label={navMode === 'fly' ? 'Exit fly mode' : 'Enter fly mode'}
        aria-pressed={navMode === 'fly'}
        title={
          navMode === 'fly'
            ? 'Return to Inspect mode: Orbit & Zoom (M / Esc)'
            : 'Enter Fly mode: 360° look & forward/back thrusters (M)'
        }
        className={`fd-focus fd-rail-btn ${navMode === 'fly' ? 'fd-rail-cta' : ''} ${fadeOnCanvasDrag}`}
      >
        <Icon name="flyMode" size={14} />
        <span className="fd-rail-lbl">Fly</span>
      </button>
      </div>
    </aside>
  );
});
