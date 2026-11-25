/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { FRACTAL_VISUAL_META, resolveAdaptiveTheme } from './theme';

describe('resolveAdaptiveTheme', () => {
  it('returns curated high-contrast accents for default fractal palettes and marks Apollonian as brightBackdrop', () => {
    for (const id of Object.keys(FRACTAL_CONFIGS)) {
      const cfg = FRACTAL_CONFIGS[id]!;
      const resolved = resolveAdaptiveTheme(Number(id), cfg.parameters.baseColor);
      expect(resolved.accent).toBe(FRACTAL_VISUAL_META[id]!.accent);
      expect(resolved.brightBackdrop).toBe(id === '5');
    }
  });

  it('clamps custom dark user colors to a legible high-lightness accent without losing hue', () => {
    const darkGreen = resolveAdaptiveTheme(0, '#01231c');
    expect(darkGreen.accent).toMatch(/^#[0-9a-f]{6}$/);
    const [r, g, b] = darkGreen.accentRgb.split(',').map((s) => Number(s.trim()));
    expect(g).toBeGreaterThan(r);
    expect(Math.max(r, g, b)).toBeGreaterThanOrEqual(195);

    // Invalid hex falls back cleanly to curated accent
    expect(resolveAdaptiveTheme(2, 'not-a-hex').accent).toBe(FRACTAL_VISUAL_META['2']!.accent);
  });
});
