/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { forwardRef, memo, useEffect, useImperativeHandle, useRef } from 'react';

export interface AnchorReticleHandle {
  show: (x: number, y: number, kind: 'dive' | 'phase' | 'surface') => void;
}

/**
 * Transient, zero-state, zero-RAF reticle pulse shown on discrete dive, crust phase-through,
 * or surface-out actions, harmonized with the active fractal's adaptive accent token.
 */
export const AnchorReticle = memo(
  forwardRef<AnchorReticleHandle>(function AnchorReticle(_props, ref) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      show(x: number, y: number, kind: 'dive' | 'phase' | 'surface') {
        const el = elRef.current;
        if (!el) return;
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }

        const reducedMotion =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        const baseX = Math.round(x - 18);
        const baseY = Math.round(y - 18);
        const startScale = reducedMotion ? 1 : kind === 'surface' ? 0.9 : 0.75;
        const endScale = reducedMotion ? 1 : kind === 'surface' ? 1.85 : 1.35;

        el.style.transition = 'none';
        el.style.borderStyle = kind === 'phase' ? 'dashed' : 'solid';
        el.style.borderColor =
          kind === 'surface'
            ? 'rgba(245, 243, 239, 0.85)'
            : 'rgba(var(--fd-accent-rgb, 226, 184, 135), 0.9)';
        el.style.transform = `translate3d(${baseX}px, ${baseY}px, 0) scale(${startScale})`;
        el.style.opacity = '0.95';

        // Force layout commit before starting CSS fade/expand transition
        void el.offsetWidth;

        el.style.transition = 'opacity 320ms ease-out, transform 320ms ease-out';
        el.style.transform = `translate3d(${baseX}px, ${baseY}px, 0) scale(${endScale})`;
        el.style.opacity = '0';

        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (elRef.current) {
            elRef.current.style.opacity = '0';
          }
        }, 350);
      },
    }),
    [],
  );

  return (
    <div
      ref={elRef}
      aria-hidden="true"
      data-testid="anchor-reticle"
      className="fixed top-0 left-0 pointer-events-none z-20 rounded-full"
      style={{
        width: '36px',
        height: '36px',
        borderWidth: '2px',
        borderStyle: 'solid',
        borderColor: 'rgba(var(--fd-accent-rgb, 226, 184, 135), 0.9)',
        opacity: 0,
      }}
    />
  );
  }),
);
