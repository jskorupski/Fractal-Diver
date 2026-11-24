/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { formatScaleReadout } from '../utils/viewHistory';

interface InteractionInstructionsProps {
  isDragging: boolean;
  isSliderDragging?: boolean;
  focusDist?: number;
  isInside?: boolean;
  isAtPrecisionLimit?: boolean;
  slicerEnabled?: boolean;
  navNotice?: string | null;
  canSurface?: boolean;
  canOverview?: boolean;
  onStepInside?: () => void;
  onSurfaceOneLevel?: () => void;
  onSurfaceToOverview?: () => void;
}

const stopPropagation = (e: React.SyntheticEvent) => {
  e.stopPropagation();
};

const ZOOM_BTN_CLS =
  'min-w-11 min-h-11 sm:min-w-9 sm:min-h-9 max-[379px]:min-w-9 max-[379px]:min-h-9 flex items-center justify-center rounded-lg text-cyan-200 hover:bg-cyan-500/20 active:bg-cyan-500/30 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed transition-colors focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400';

interface ZoomOutBtnProps {
  testId: string;
  onClick: () => void;
  disabled: boolean;
  label: string;
  hint: string;
  children: React.ReactNode;
}

const ZoomOutBtn: React.FC<ZoomOutBtnProps> = ({
  testId,
  onClick,
  disabled,
  label,
  hint,
  children,
}) => (
  <button
    type="button"
    data-testid={testId}
    onClick={onClick}
    disabled={disabled}
    aria-label={label}
    title={`${label} ${hint}`}
    className={ZOOM_BTN_CLS}
  >
    <svg
      aria-hidden="true"
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 pointer-events-none"
    >
      {children}
    </svg>
  </button>
);

/**
 * InteractionInstructions Component.
 * Displays navigation hints and a compact interactive Powers-of-Ten magnification & Surface capsule.
 */
export const InteractionInstructions: React.FC<InteractionInstructionsProps> = React.memo(
  ({
    isDragging,
    isSliderDragging = false,
    focusDist,
    isInside,
    isAtPrecisionLimit = false,
    slicerEnabled = false,
    navNotice = null,
    canSurface = true,
    canOverview = true,
    onStepInside,
    onSurfaceOneLevel,
    onSurfaceToOverview,
  }) => {
    const readout =
      typeof focusDist === 'number' && Number.isFinite(focusDist)
        ? formatScaleReadout(focusDist)
        : null;

    const readoutFadeClass = isSliderDragging
      ? 'opacity-0 pointer-events-none'
      : isDragging
        ? 'opacity-30 pointer-events-none'
        : 'opacity-100 pointer-events-auto';

    const stepInsideLabel = slicerEnabled
      ? 'Step inside through slicer'
      : isInside
        ? 'Step to next chamber'
        : 'Step inside fractal';
    const stepInsideHint = slicerEnabled
      ? '(I / Shift+Dbl-Click — turns off slicer)'
      : '(I / Shift+Dbl-Click)';

    return (
      <header className="fd-hud-header absolute top-4 left-4 right-4 max-[379px]:top-3 max-[379px]:left-3 max-[379px]:right-3 sm:right-auto sm:top-6 sm:left-8 z-10 flex flex-col gap-2 pointer-events-none">
        <div
          className={`fd-hud-title inline-flex flex-col self-start justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-black/65 backdrop-blur-md border border-cyan-500/30 shadow-md transition-opacity duration-300 ${
            isDragging ? 'opacity-0' : 'opacity-100'
          }`}
        >
          <h1 className="text-cyan-300 font-mono font-bold uppercase tracking-[0.2em] max-[379px]:text-[11px] max-[379px]:tracking-[0.12em] sm:tracking-[0.35em] text-xs sm:text-sm [text-shadow:0_1px_6px_rgba(0,0,0,0.9)]">
            Fractal Diver
          </h1>
          <div className="h-[1px] w-10 bg-cyan-400/60" />
        </div>
        {readout && (
          <div
            data-testid="scale-readout"
            onPointerDown={stopPropagation}
            onMouseDown={stopPropagation}
            onTouchStart={stopPropagation}
            onDoubleClick={stopPropagation}
            className={`inline-flex items-center gap-1.5 max-[379px]:gap-1 sm:gap-2 self-start max-w-[calc(100vw-1.5rem)] sm:max-w-none pl-2.5 max-[379px]:pl-2 pr-1 py-0.5 rounded-xl bg-black/75 backdrop-blur-md border border-cyan-500/35 font-mono text-xs sm:text-[11px] text-cyan-200 shadow-lg transition-opacity duration-300 ${readoutFadeClass}`}
          >
            <span className="font-bold tracking-wider tabular-nums whitespace-nowrap">
              {readout.exponent !== undefined ? (
                <>
                  {readout.mantissa} × 10<sup className="text-[9px]">{readout.exponent}</sup>×
                </>
              ) : (
                readout.zoomLabel
              )}
            </span>
            <span
              aria-hidden="true"
              className="hidden sm:inline-block w-12 h-1 rounded-full bg-cyan-500/15 overflow-hidden"
            >
              <span
                className="block h-full bg-cyan-400"
                style={{ width: `${Math.round(readout.progress * 100)}%` }}
              />
            </span>
            {isInside && (
              <span className="text-[10px] uppercase tracking-wider text-cyan-200 border-l border-cyan-500/25 pl-1.5">
                Inside
              </span>
            )}
            {isAtPrecisionLimit && (
              <span
                data-testid="precision-limit-badge"
                title="Precision limit reached — zoom out to explore wider detail"
                className="text-[10px] font-bold uppercase tracking-wider text-cyan-300 border-l border-cyan-500/25 pl-1.5"
              >
                Max
              </span>
            )}
            {(onStepInside || onSurfaceOneLevel || onSurfaceToOverview) && (
              <span className="inline-flex items-center gap-0.5 sm:gap-1 border-l border-cyan-500/25 pl-1">
                {onStepInside && (
                  <ZoomOutBtn
                    testId="step-inside-btn"
                    onClick={onStepInside}
                    disabled={false}
                    label={stepInsideLabel}
                    hint={stepInsideHint}
                  >
                    <path d="M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5" />
                    <path d="M4 12h11" />
                    <path d="m11 8 4 4-4 4" />
                  </ZoomOutBtn>
                )}
                {onSurfaceOneLevel && (
                  <ZoomOutBtn
                    testId="surface-one-btn"
                    onClick={onSurfaceOneLevel}
                    disabled={!canSurface}
                    label="Zoom out one level"
                    hint="(- / Alt+Dbl-Click / 2-Finger Tap)"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-4.35-4.35M8 11h6" />
                  </ZoomOutBtn>
                )}
                {onSurfaceToOverview && (
                  <ZoomOutBtn
                    testId="surface-overview-btn"
                    onClick={onSurfaceToOverview}
                    disabled={!canOverview}
                    label="Zoom out to overview"
                    hint="(0)"
                  >
                    <path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" />
                    <circle cx="12" cy="12" r="2.5" />
                  </ZoomOutBtn>
                )}
              </span>
            )}
          </div>
        )}
        <span
          role="status"
          data-testid="nav-notice"
          className={`self-start px-2.5 py-1 rounded-lg bg-black/80 backdrop-blur-md border border-cyan-500/40 font-mono text-[10px] uppercase tracking-wider text-cyan-200 shadow-md transition-opacity duration-200 ${
            navNotice ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {navNotice ?? ''}
        </span>
      </header>
    );
  }
);
