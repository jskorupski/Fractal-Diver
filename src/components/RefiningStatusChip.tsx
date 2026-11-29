/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { memo } from 'react';

interface RefiningStatusChipProps {
  visible: boolean;
}

/**
 * Compact Copperplate Folio status pill displayed during slow settled-quality GPU accumulation.
 * Driven by ground-truth `onSettledRenderActiveChange` with compositor-only CSS animations
 * (zero React slice re-renders, zero main-thread RAF work).
 */
export const RefiningStatusChip: React.FC<RefiningStatusChipProps> = memo(
  ({ visible }) => {
    if (!visible) return null;

    return (
      <div
        data-testid="refining-status-chip"
        className="fd-surface-dock fd-refining-chip animate-in fade-in"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          width="13"
          height="13"
          fill="none"
          className="fd-refining-reticle shrink-0"
        >
          <rect
            x="4.2"
            y="4.2"
            width="11.6"
            height="11.6"
            rx="1"
            transform="rotate(45 10 10)"
            stroke="var(--fd-accent)"
            strokeWidth="1.6"
            fill="rgba(var(--fd-accent-rgb), 0.14)"
          />
          <circle
            cx="10"
            cy="10"
            r="8.6"
            stroke="var(--fd-accent)"
            strokeWidth="1.3"
            strokeDasharray="19 36"
            strokeLinecap="round"
            opacity="0.88"
          />
          <circle cx="10" cy="10" r="1.6" fill="#F7E6CA" />
        </svg>
        <span role="status" className="fd-refining-label">
          Refining
        </span>
        <progress
          aria-label="Refining high-resolution fractal"
          className="fd-refining-progress"
        />
      </div>
    );
  },
);
