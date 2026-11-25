/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { FRACTAL_NAMES } from '../constants/fractals';
import { isFiniteFractal } from '../utils/cpuFractalDE';
import { FRACTAL_VISUAL_META } from '../utils/theme';

interface InteractionInstructionsProps {
  isDragging: boolean;
  isHidden?: boolean;
  fractalType?: number;
  slicerEnabled?: boolean;
  slicerAxis?: number;
  isInside?: boolean;
  flyMode?: boolean;
}

/**
 * Engraved octagram brand lockup (Title Lockup A + Color Direction 1): fixed brushed-brass
 * octagram emblem and two-voice Baskerville wordmark (`Fractal Diver`) over a hairline tick
 * and adaptive world specimen caption.
 */
export const InteractionInstructions: React.FC<InteractionInstructionsProps> = React.memo(
  ({
    isDragging,
    isHidden = false,
    fractalType = 0,
    slicerEnabled = false,
    slicerAxis = 2,
    isInside = false,
    flyMode = false,
  }) => {
    const key = String(fractalType);
    const meta = FRACTAL_VISUAL_META[key] ?? FRACTAL_VISUAL_META['0'];
    const name = FRACTAL_NAMES[key] ?? 'Mandelbulb';
    const fade = isDragging || isHidden ? 'opacity-0' : 'opacity-100';
    const finite = isFiniteFractal(fractalType);
    const modeTag = slicerEnabled
      ? slicerAxis === 3
        ? 'Peel'
        : 'Sliced'
      : !finite
        ? 'Lattice'
        : isInside
          ? 'Inside'
          : null;

    return (
      <>
        <div
          aria-hidden="true"
          className={`fd-brand-scrim fixed top-0 left-0 w-96 h-36 pointer-events-none z-[5] transition-opacity duration-300 ${fade}`}
        />
        <header
          className={`fd-hud-header fixed z-10 flex flex-col items-start gap-1 pointer-events-none transition-opacity duration-200 ${fade}`}
        >
          <div className="flex items-center gap-2 sm:gap-2.5">
            <svg
              aria-hidden="true"
              viewBox="0 0 100 100"
              className="w-6 h-6 sm:w-7 sm:h-7 shrink-0"
              style={{ filter: 'drop-shadow(0 2px 6px rgba(0,0,0,0.75))' }}
              fill="none"
            >
              <defs>
                <linearGradient id="fd-hdr-brass" x1="15%" y1="10%" x2="85%" y2="90%">
                  <stop offset="0%" stopColor="#F7E6CA" />
                  <stop offset="52%" stopColor="#E2B887" />
                  <stop offset="100%" stopColor="#C89359" />
                </linearGradient>
              </defs>
              <rect x="22" y="22" width="56" height="56" rx="3" stroke="url(#fd-hdr-brass)" strokeWidth="5.6" strokeLinejoin="round" />
              <rect x="22" y="22" width="56" height="56" rx="3" transform="rotate(45 50 50)" stroke="url(#fd-hdr-brass)" strokeWidth="5.6" strokeLinejoin="round" opacity="0.88" />
              <rect x="38" y="38" width="24" height="24" rx="2" transform="rotate(45 50 50)" fill="#F7E6CA" fillOpacity="0.14" stroke="url(#fd-hdr-brass)" strokeWidth="4.4" strokeLinejoin="round" />
              <circle cx="50" cy="50" r="4.6" fill="#D4A36A" />
            </svg>
            <h1 className="font-serif text-xl sm:text-2xl font-normal tracking-tight leading-none fd-ink fd-text-shadow">
              Fractal <em className="italic font-normal" style={{ color: '#E8C391' }}>Diver</em>
            </h1>
          </div>
          <p className="flex items-center gap-1.5 text-[11px] font-sans font-medium uppercase tracking-widest fd-ink opacity-85 fd-text-shadow pl-0.5">
            <span aria-hidden="true" className="inline-block w-3 sm:w-3.5 h-px fd-accent-bg opacity-75" />
            <span className="tabular-nums fd-accent-text">{meta.index}</span>
            <span aria-hidden="true" className="opacity-45">·</span>
            <span>{name}</span>
            {modeTag && (
              <>
                <span aria-hidden="true" className="opacity-45">·</span>
                <span className="fd-accent-text">{modeTag}</span>
              </>
            )}
            {flyMode && (
              <>
                <span aria-hidden="true" className="opacity-45">·</span>
                <span className="fd-accent-text">Fly</span>
              </>
            )}
          </p>
        </header>
      </>
    );
  },
);
