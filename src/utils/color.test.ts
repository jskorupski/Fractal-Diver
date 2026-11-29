/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import {
  HEX_COLOR_RE,
  hexToHsv,
  hsvHueToHex,
  hsvToHex,
  isLightHex,
  normalizeHexInput,
  safeHexColor,
} from './color';

describe('color utilities', () => {
  it('validates and sanitizes hex colors via safeHexColor', () => {
    expect(HEX_COLOR_RE.test('#6699ff')).toBe(true);
    expect(HEX_COLOR_RE.test('#69f')).toBe(false);
    expect(safeHexColor('#CBA17C', '#000000')).toBe('#cba17c');
    expect(safeHexColor('not-hex', '#3366CC')).toBe('#3366cc');
    expect(safeHexColor(undefined, '#123456')).toBe('#123456');
    expect(safeHexColor('bad', 'also-bad')).toBe('#000000');
  });

  it('normalizes full and shorthand hex strings with or without #', () => {
    expect(normalizeHexInput('  #AbCdEf ')).toBe('#abcdef');
    expect(normalizeHexInput('6699FF')).toBe('#6699ff');
    expect(normalizeHexInput('#f80')).toBe('#ff8800');
    expect(normalizeHexInput('36c')).toBe('#3366cc');
    expect(normalizeHexInput('#f80', false)).toBeNull();
    expect(normalizeHexInput('#12345')).toBeNull();
    expect(normalizeHexInput('#gggggg')).toBeNull();
  });

  it('converts across all six HSV hue sectors and round-trips accurately', () => {
    const samples = [
      '#ff0000', // 0° red
      '#ffaa00', // 40° amber
      '#80ff00', // 90° chartreuse
      '#00ff80', // 150° spring green
      '#00aaff', // 200° cyan-blue
      '#4000ff', // 255° indigo
      '#ff00aa', // 320° magenta
      '#d4a373', // copper
      '#5aa6a0', // verdigris
    ];
    for (const hex of samples) {
      const hsv = hexToHsv(hex, 0);
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(hex);
    }

    expect(hsvToHex(0, 1, 1)).toBe('#ff0000');
    expect(hsvToHex(60, 1, 1)).toBe('#ffff00');
    expect(hsvToHex(120, 1, 1)).toBe('#00ff00');
    expect(hsvToHex(180, 1, 1)).toBe('#00ffff');
    expect(hsvToHex(240, 1, 1)).toBe('#0000ff');
    expect(hsvToHex(300, 1, 1)).toBe('#ff00ff');
    expect(hsvToHex(360, 1, 1)).toBe('#ff0000');
    expect(hsvHueToHex(180)).toBe('#00ffff');
  });

  it('preserves fallbackHue when converting black, white, or gray', () => {
    expect(hexToHsv('#000000', 214)).toEqual({ h: 214, s: 0, v: 0 });
    expect(hexToHsv('#ffffff', 142)).toEqual({ h: 142, s: 0, v: 1 });
    expect(hexToHsv('#808080', 480)).toEqual({
      h: 120,
      s: 0,
      v: expect.closeTo(128 / 255, 5),
    });
    expect(hexToHsv('#000000', Number.NaN).h).toBe(0);
  });

  it('clamps non-finite and out-of-range HSV inputs safely', () => {
    expect(hsvToHex(-60, 1.5, 2)).toBe('#ff00ff');
    expect(hsvToHex(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN)).toBe('#000000');
    expect(hsvToHex(120, -0.5, 0.5)).toBe('#808080');
  });

  it('identifies light vs dark hex tones for high-contrast checkmarks', () => {
    expect(isLightHex('#e8dfd5')).toBe(true);
    expect(isLightHex('#ffffff')).toBe(true);
    expect(isLightHex('#000000')).toBe(false);
    expect(isLightHex('#0b1020')).toBe(false);
    expect(isLightHex('#3366cc')).toBe(false);
  });
});
