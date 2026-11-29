/**
 * @license
 * SPDX-License-Identifier: MIT
 */

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_SHORT_BODY_RE = /^[0-9a-fA-F]{3}$/;
const HEX_FULL_BODY_RE = /^[0-9a-fA-F]{6}$/;

export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function normalizeHue(h: number): number {
  if (!Number.isFinite(h)) return 0;
  const wrapped = ((h % 360) + 360) % 360;
  return wrapped >= 360 ? 0 : wrapped;
}

/**
 * Returns `val` normalized to lowercase `#rrggbb` when valid, otherwise `fallback`.
 */
export function safeHexColor(val: string | undefined, fallback: string): string {
  if (typeof val === 'string' && HEX_COLOR_RE.test(val)) {
    return val.toLowerCase();
  }
  return HEX_COLOR_RE.test(fallback) ? fallback.toLowerCase() : '#000000';
}

/**
 * Parses a typed hex color (with or without `#`), expanding `#rgb` shorthand when `allowShort` is true.
 */
export function normalizeHexInput(raw: string, allowShort = true): string | null {
  const trimmed = raw.trim();
  const body = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (HEX_FULL_BODY_RE.test(body)) {
    return `#${body.toLowerCase()}`;
  }
  if (allowShort && HEX_SHORT_BODY_RE.test(body)) {
    const [r, g, b] = body.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function parseRgb01(hex: string): [number, number, number] {
  const safe = safeHexColor(hex, '#000000');
  return [
    parseInt(safe.slice(1, 3), 16) / 255,
    parseInt(safe.slice(3, 5), 16) / 255,
    parseInt(safe.slice(5, 7), 16) / 255,
  ];
}

/**
 * Converts `#rrggbb` to HSV (`h ∈ [0, 360)`, `s, v ∈ [0, 1]`), preserving `fallbackHue` on grays/black/white.
 */
export function hexToHsv(hex: string, fallbackHue = 0): HsvColor {
  const [r, g, b] = parseRgb01(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  const v = max;
  const s = max <= 1e-6 ? 0 : d / max;

  let h: number;
  if (d < 1e-6) {
    h = normalizeHue(fallbackHue);
  } else {
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    } else if (max === g) {
      h = ((b - r) / d + 2) * 60;
    } else {
      h = ((r - g) / d + 4) * 60;
    }
    h = normalizeHue(h);
  }

  return { h, s, v };
}

/**
 * Converts HSV (`h` degrees, `s, v ∈ [0, 1]`) to lowercase `#rrggbb`.
 */
export function hsvToHex(h: number, s: number, v: number): string {
  const nh = normalizeHue(h);
  const ns = clamp01(s);
  const nv = clamp01(v);

  const c = nv * ns;
  const sector = nh / 60;
  const x = c * (1 - Math.abs((sector % 2) - 1));
  const m = nv - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (sector < 1) [r1, g1, b1] = [c, x, 0];
  else if (sector < 2) [r1, g1, b1] = [x, c, 0];
  else if (sector < 3) [r1, g1, b1] = [0, c, x];
  else if (sector < 4) [r1, g1, b1] = [0, x, c];
  else if (sector < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  const toByteHex = (ch: number) =>
    Math.round(Math.max(0, Math.min(255, (ch + m) * 255)))
      .toString(16)
      .padStart(2, '0');

  return `#${toByteHex(r1)}${toByteHex(g1)}${toByteHex(b1)}`;
}

/**
 * Returns the pure-hue `#rrggbb` color at full saturation and brightness (`s = 1, v = 1`).
 */
export function hsvHueToHex(h: number): string {
  return hsvToHex(h, 1, 1);
}

/**
 * Computes relative sRGB luma to pick high-contrast foreground glyphs over a swatch.
 */
export function isLightHex(hex: string): boolean {
  const [r, g, b] = parseRgb01(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.62;
}
