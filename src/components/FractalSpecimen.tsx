/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useId } from 'react';
import { getFractalDefinition } from '../fractals/catalog';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const safeHex = (val: string | undefined, fallback: string) =>
  typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fallback;

interface FractalSpecimenProps {
  fractalType: number;
  baseColor?: string;
  accentColor?: string;
  variant?: 'plate' | 'thumb';
  className?: string;
}

/**
 * Dynamically colored Copperplate Folio geometric SVG specimen emblem for each fractal world.
 * Adapts live to each world's active Primary & Accent palette without static raster thumbnails.
 */
export const FractalSpecimen: React.FC<FractalSpecimenProps> = React.memo(
  ({ fractalType, baseColor, accentColor, variant = 'plate', className }) => {
    const uid = useId().replace(/:/g, '');
    const def = getFractalDefinition(fractalType);
    const key = String(fractalType);
    const base = safeHex(baseColor, def.visual.defaultBaseColor);
    const accent = safeHex(accentColor, def.visual.defaultAccentColor);

    const bgId = `fb-${uid}`;
    const gradId = `fg-${uid}`;
    const coreId = `fc-${uid}`;
    const isPlate = variant === 'plate';
    const fills = ['none', base, accent, `url(#${gradId})`, `url(#${coreId})`, '#0b0a0c'];
    const strokes = ['none', base, accent, '#f6f1e8'];
    const layers = def.specimenLayers;

    return (
      <svg
        aria-hidden="true"
        viewBox={isPlate ? '-10 -10 100 100' : '4 4 72 72'}
        data-fractal-specimen={key}
        data-base-color={base}
        data-accent-color={accent}
        className={className}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <defs>
          <radialGradient id={bgId} cx="50%" cy="46%" r="58%">
            <stop offset="0%" stopColor={base} stopOpacity={isPlate ? 0.28 : 0.34} />
            <stop offset="56%" stopColor={accent} stopOpacity={isPlate ? 0.18 : 0.22} />
            <stop offset="100%" stopColor="#0b0a0c" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={gradId} x1="16%" y1="12%" x2="84%" y2="88%">
            <stop offset="0%" stopColor={base} />
            <stop offset="100%" stopColor={accent} />
          </linearGradient>
          <radialGradient id={coreId} cx="36%" cy="32%" r="68%">
            <stop offset="0%" stopColor={base} />
            <stop offset="100%" stopColor={accent} />
          </radialGradient>
        </defs>

        <rect x="-40" y="-20" width="160" height="120" fill="#0b0a0c" />
        <rect x="-40" y="-20" width="160" height="120" fill={`url(#${bgId})`} />

        {isPlate && (
          <g stroke={base} strokeOpacity="0.2" strokeWidth="0.65">
            <circle cx="40" cy="40" r="33.5" strokeDasharray="2 3" />
            <path d="M40 3v4.5M40 72.5V77M3 40h4.5M72.5 40H77" />
          </g>
        )}

        {layers.map(([d, f, fo, s, sw, so, tr, plateOnly], i) =>
          plateOnly && !isPlate ? null : (
            <path
              key={i}
              d={d}
              fill={fills[f]}
              fillOpacity={fo === 1 ? undefined : fo}
              stroke={strokes[s]}
              strokeWidth={sw}
              strokeOpacity={so === 1 ? undefined : so}
              transform={tr}
            />
          ),
        )}
      </svg>
    );
  },
);
