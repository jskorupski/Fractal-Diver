/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { forwardRef, memo, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';

export interface RefiningStatusChipHandle {
  setProgress: (pct: number | null) => void;
}

interface RefiningStatusChipProps {
  visible: boolean;
  initialProgress: number | null;
}

/**
 * Compact Copperplate Folio status pill displayed during slow settled-quality GPU accumulation.
 * Uses imperative DOM updates (`ref`) and CSS compositor animations so slice progress triggers
 * zero React re-renders and zero main-thread RAF overhead.
 */
export const RefiningStatusChip = memo(
  forwardRef<RefiningStatusChipHandle, RefiningStatusChipProps>(function RefiningStatusChip(
    { visible, initialProgress },
    ref,
  ) {
    const progressRef = useRef<HTMLProgressElement | null>(null);
    const sepRef = useRef<HTMLSpanElement | null>(null);
    const pctRef = useRef<HTMLSpanElement | null>(null);

    const applyProgress = useCallback((pct: number | null) => {
      const progressEl = progressRef.current;
      const sepEl = sepRef.current;
      const pctEl = pctRef.current;
      if (pct === null || !Number.isFinite(pct)) {
        if (progressEl) {
          progressEl.removeAttribute('value');
        }
        sepEl?.classList.add('hidden');
        if (pctEl) {
          pctEl.classList.add('hidden');
          pctEl.textContent = '';
        }
        return;
      }

      const clamped = Math.max(1, Math.min(99, Math.round(pct)));
      if (progressEl) {
        progressEl.value = clamped;
      }
      sepEl?.classList.remove('hidden');
      if (pctEl) {
        pctEl.classList.remove('hidden');
        pctEl.textContent = `${clamped}%`;
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        setProgress: applyProgress,
      }),
      [applyProgress],
    );

    useLayoutEffect(() => {
      if (visible) {
        applyProgress(initialProgress);
      }
    }, [visible, initialProgress, applyProgress]);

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
        <span ref={sepRef} aria-hidden="true" className="fd-refining-sep hidden">
          ·
        </span>
        <span ref={pctRef} aria-hidden="true" className="fd-refining-pct hidden" />
        <progress
          ref={progressRef}
          max={100}
          aria-label="Refining high-resolution fractal"
          className="fd-refining-progress"
        />
      </div>
    );
  }),
);
