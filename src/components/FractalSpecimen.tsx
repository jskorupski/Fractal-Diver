/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useId } from 'react';
import { FRACTAL_CONFIGS } from '../constants/fractals';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const safeHex = (val: string | undefined, fallback: string) =>
  typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fallback;

const c = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;

const BULB =
  'M57.1 32.9Q73.5 40 57.1 47.1Q63.7 63.7 47.1 57.1Q40 73.5 32.9 57.1Q16.3 63.7 22.9 47.1Q6.5 40 22.9 32.9Q16.3 16.3 32.9 22.9Q40 6.5 47.1 22.9Q63.7 16.3 57.1 32.9Z';
const JULIA =
  'M52 24C42 12 20 14 16 29C13 40 21 47 29 45C23 50 22 57 28 56C38 68 60 66 64 51C67 40 59 33 51 35C57 30 58 23 52 24Z';

// Layer: [d, fill(0:none 1:base 2:accent 3:grad 4:core 5:ink), fillOp, stroke(0:none 1:base 2:accent 3:rim), strokeW?, strokeOp?, transform?, plateOnly?]
type Layer = readonly [string, number, number, number, number?, number?, string?, 1?];

const SPECIMENS: readonly (readonly Layer[])[] = [
  // 0: Mandelbulb — 8-fold organic bulbous lotus rosette
  [
    [BULB, 4, 0.84, 1, 1.4],
    [BULB, 0, 1, 3, 0.7, 0.2],
    [BULB, 2, 0.78, 1, 1.8, 1, 'translate(40 40) rotate(22.5) scale(.6) translate(-40 -40)'],
    [c(40, 40, 7.2), 3, 1, 1, 1.25],
    [c(40, 40, 2.7), 5, 1, 1, 1],
  ],
  // 1: Menger Sponge — isometric cube with 3x3 face cutouts
  [
    ['M40 14 62.5 27 40 40 17.5 27Z', 1, 0.82, 3, 0.7, 0.22],
    ['M17.5 27 40 40v26L17.5 53Z', 3, 0.76, 0],
    ['M62.5 27 40 40v26l22.5-13Z', 2, 0.86, 0],
    ['M40 14 62.5 27v26L40 66 17.5 53V27ZM17.5 27 40 40l22.5-13M40 40v26', 0, 1, 1, 1.35],
    ['M40 22.7 47.5 27 40 31.3 32.5 27ZM25 40l7.5 4.3V53L25 48.7ZM47.5 44.3 55 40v8.7L47.5 53Z', 5, 1, 1, 1.1],
    ['M40 27v4.3M28.8 46.5l3.7-2.2M51.2 46.5l-3.7-2.2', 0, 1, 2, 0.9, 0.75, undefined, 1],
  ],
  // 2: Julia Set — point-symmetric 4D quaternion double-vortex
  [
    [JULIA, 4, 0.84, 1, 1.45],
    [JULIA, 0, 1, 3, 0.7, 0.22],
    [JULIA, 2, 0.9, 1, 1.7, 1, 'translate(40 40) scale(.64) translate(-40 -40)'],
    ['M40 40c-5-8-15-12-16-5-1 5 6 6 7 1M40 40c5 8 15 12 16 5 1-5-6-6-7-1', 0, 1, 1, 1.4],
    [`${c(28.5, 35.5, 2.2)}${c(51.5, 44.5, 2.2)}`, 1, 1, 0],
  ],
  // 3: Sierpinski — recursive 3D tetrahedral gasket
  [
    ['M40 14v45H14Z', 1, 0.82, 0],
    ['M40 14 66 59H40Z', 3, 0.86, 0],
    ['M27 36.5h26L40 59Z', 5, 1, 1, 1.2],
    ['M33.5 25.3h13L40 36.5ZM20.5 47.8h13L27 59ZM46.5 47.8h13L53 59Z', 5, 1, 1, 0.95, 0.78],
    ['M40 14 66 59H14Z', 0, 1, 1, 1.45],
    ['M40 14 66 59H14Z', 0, 1, 3, 0.7, 0.22],
  ],
  // 4: Mandelbox — architectural box-fold piers & central sphere-fold aperture
  [
    ['M16 16h48v48H16Z', 3, 0.48, 1, 1.45],
    ['M16 16h12v12H16ZM52 16h12v12H52ZM16 52h12v12H16ZM52 52h12v12H52Z', 1, 0.74, 2, 1],
    ['M23 23h34v34H23Z', 5, 1, 2, 1.15],
    ['M28 28h24v24H28Z', 2, 0.62, 1, 1.25],
    ['M16 16l12 12M64 16 52 28M16 64l12-12M64 64 52 52', 0, 1, 1, 0.9, 0.45],
    [c(40, 40, 7.5), 5, 1, 1, 1.4],
    [c(40, 40, 2.8), 1, 1, 0],
  ],
  // 5: Apollonian — Descartes tangent sphere packing
  [
    [c(40, 40, 25.5), 5, 1, 1, 1.45],
    [c(40, 40, 25.5), 0, 1, 3, 0.7, 0.2],
    [`${c(40, 25.9, 11.4)}${c(52.2, 47.1, 11.4)}${c(27.8, 47.1, 11.4)}`, 4, 0.84, 1, 1.2],
    [`${c(40, 59.6, 5.3)}${c(57, 30.2, 5.3)}${c(23, 30.2, 5.3)}${c(40, 40, 2.5)}`, 2, 0.9, 1, 1.05],
    ['M35.5 20.8a6.8 6.8 0 0 1 6.5-1.2M47.8 42a6.8 6.8 0 0 1 6.5-1.2M23.4 42a6.8 6.8 0 0 1 6.5-1.2', 0, 1, 3, 0.85, 0.24, undefined, 1],
  ],
];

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
    const key = String(fractalType);
    const cfg = FRACTAL_CONFIGS[key] ?? FRACTAL_CONFIGS['0'];
    const base = safeHex(baseColor, cfg.parameters.baseColor ?? '#cba17c');
    const accent = safeHex(accentColor, cfg.parameters.accentColor ?? '#b37229');

    const bgId = `fb-${uid}`;
    const gradId = `fg-${uid}`;
    const coreId = `fc-${uid}`;
    const isPlate = variant === 'plate';
    const fills = ['none', base, accent, `url(#${gradId})`, `url(#${coreId})`, '#0b0a0c'];
    const strokes = ['none', base, accent, '#f6f1e8'];
    const layers = SPECIMENS[fractalType] ?? SPECIMENS[0];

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
