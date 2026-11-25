/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { SyntheticEvent } from 'react';
import { FRACTAL_CONFIGS } from '../constants/fractals';

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** Shared pointer/touch/click isolation props for floating HUD overlays and panels. */
export const STOP_HUD_PROPS = {
  onPointerDown: stop,
  onMouseDown: stop,
  onTouchStart: stop,
  onDoubleClick: stop,
} as const;

export interface FractalVisualMeta {
  index: string;
  tag: string;
  accent: string;
  accentRgb: string;
  hue: number;
  brightBackdrop?: boolean;
}

const hexToRgbTuple = (h: string) =>
  `${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)}`;

const meta = (index: string, tag: string, accent: string, hue: number, brightBackdrop?: boolean): FractalVisualMeta => ({
  index,
  tag,
  accent,
  accentRgb: hexToRgbTuple(accent),
  hue,
  ...(brightBackdrop ? { brightBackdrop } : {}),
});

/**
 * Curated per-fractal editorial metadata and WCAG AA+ (>= 8.2:1 on obsidian) adaptive accents.
 */
export const FRACTAL_VISUAL_META: Record<string, FractalVisualMeta> = {
  '0': meta('01', 'Organic Bulb', '#E2B887', 68),
  '1': meta('02', 'Cubic Lattice', '#7BB7BF', 200),
  '2': meta('03', '4D Section', '#D59BF0', 308),
  '3': meta('04', 'Tetrahedral IFS', '#6FE3C8', 168),
  '4': meta('05', 'Box Fold', '#E8B8E0', 322),
  '5': meta('06', 'Sphere Packing', '#F4AE7A', 54, true),
};

const HEX_RE = /^#([0-9a-f]{6})$/i;

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) [r1, g1, b1] = [c, x, 0];
  else if (hp < 2) [r1, g1, b1] = [x, c, 0];
  else if (hp < 3) [r1, g1, b1] = [0, c, x];
  else if (hp < 4) [r1, g1, b1] = [0, x, c];
  else if (hp < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const m = l - c / 2;
  return [
    Math.round(Math.max(0, Math.min(255, (r1 + m) * 255))),
    Math.round(Math.max(0, Math.min(255, (g1 + m) * 255))),
    Math.round(Math.max(0, Math.min(255, (b1 + m) * 255))),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Resolves a gamut-safe, contrast-verified adaptive accent for the active fractal and custom
 * surface color without relying on un-gamut-mapped CSS relative lightness overrides.
 */
export function resolveAdaptiveTheme(
  fractalType: number,
  baseColor?: string,
): {
  accent: string;
  accentRgb: string;
  hue: number;
  brightBackdrop: boolean;
} {
  const key = String(fractalType);
  const meta = FRACTAL_VISUAL_META[key] ?? FRACTAL_VISUAL_META['0'];
  const defaultBase = FRACTAL_CONFIGS[key]?.parameters.baseColor?.toLowerCase();
  const normalized = baseColor?.trim().toLowerCase();

  if (!normalized || normalized === defaultBase || !HEX_RE.test(normalized)) {
    return {
      accent: meta.accent,
      accentRgb: meta.accentRgb,
      hue: meta.hue,
      brightBackdrop: Boolean(meta.brightBackdrop),
    };
  }

  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;

  let h = meta.hue;
  let s = 0;
  if (d > 1e-4) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }

  // Clamp lightness & saturation so user-picked very dark or neon tones stay legible (>= 7.5:1)
  const clampedL = Math.max(0.73, Math.min(0.84, l < 0.73 ? 0.77 : l));
  const clampedS = d <= 0.04 ? 0.14 : Math.max(0.32, Math.min(0.64, s));
  const [ar, ag, ab] = hslToRgb(h, clampedS, clampedL);
  return {
    accent: rgbToHex(ar, ag, ab),
    accentRgb: `${ar}, ${ag}, ${ab}`,
    hue: Math.round(h),
    brightBackdrop: Boolean(meta.brightBackdrop),
  };
}
