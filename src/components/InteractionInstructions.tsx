/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { formatScaleReadout } from '../utils/viewHistory';

interface InteractionInstructionsProps {
  isDragging: boolean;
  focusDist?: number;
  isInside?: boolean;
}

/**
 * InteractionInstructions Component.
 * Displays navigation hints and a live Powers-of-Ten magnification / scale analogy readout.
 */
export const InteractionInstructions: React.FC<InteractionInstructionsProps> = React.memo(
  ({ isDragging, focusDist, isInside }) => {
    const readout =
      typeof focusDist === 'number' && Number.isFinite(focusDist)
        ? formatScaleReadout(focusDist)
        : null;

    return (
      <header className="absolute top-4 left-4 right-44 sm:right-auto sm:top-8 sm:left-8 z-10 flex flex-col gap-1.5 pointer-events-none">
        <h1 className="text-cyan-400 font-mono font-bold uppercase tracking-[0.4em] text-xs sm:text-base drop-shadow-[0_0_10px_rgba(34,211,238,0.5)]">
          Fractal Diver
        </h1>
        <div
          className={`flex flex-col gap-1.5 transition-opacity duration-500 ${
            isDragging ? 'opacity-20' : 'opacity-100'
          }`}
        >
          <div className="h-[1px] w-12 bg-cyan-500/50" />
          <div className="flex flex-col gap-0.5">
            <div className="text-cyan-300/90 text-[8px] sm:text-[9px] uppercase font-mono tracking-[0.2em]">
              Drag to Rotate • Right-Drag, 2-Finger Drag or Shift+Drag to Pan
            </div>
            <div className="text-cyan-300/90 text-[8px] sm:text-[9px] uppercase font-mono tracking-[0.2em]">
              Scroll or Pinch to Zoom • Double-Click or Double-Tap to Dive
            </div>
          </div>
        </div>
        {readout && (
          <div
            data-testid="scale-readout"
            className="inline-flex items-center gap-2 self-start px-2 py-1 rounded-lg bg-black/60 backdrop-blur-md border border-cyan-500/30 font-mono text-[10px] text-cyan-300 shadow-lg"
          >
            <span className="font-bold tracking-wider">{readout.zoomLabel}</span>
            <span className="text-cyan-500/60 text-[9px] uppercase tracking-wider">
              {readout.scaleLabel}
            </span>
            <span
              aria-hidden="true"
              className="hidden sm:inline-block w-12 h-1 rounded-full bg-cyan-500/10 overflow-hidden"
            >
              <span
                className="block h-full bg-cyan-400"
                style={{ width: `${Math.round(readout.progress * 100)}%` }}
              />
            </span>
            {isInside && (
              <span className="text-[9px] uppercase tracking-wider text-cyan-300 border-l border-cyan-500/20 pl-1.5">
                Inside
              </span>
            )}
          </div>
        )}
      </header>
    );
  }
);
