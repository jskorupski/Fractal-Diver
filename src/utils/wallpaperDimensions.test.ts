/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { getWallpaperDimensions } from './wallpaperDimensions';

describe('getWallpaperDimensions', () => {
  const origDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
  const origScreen = Object.getOwnPropertyDescriptor(window, 'screen');
  const origInnerW = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const origInnerH = Object.getOwnPropertyDescriptor(window, 'innerHeight');

  afterEach(() => {
    if (origDpr) Object.defineProperty(window, 'devicePixelRatio', origDpr);
    if (origScreen) Object.defineProperty(window, 'screen', origScreen);
    if (origInnerW) Object.defineProperty(window, 'innerWidth', origInnerW);
    if (origInnerH) Object.defineProperty(window, 'innerHeight', origInnerH);
  });

  const setEnv = (dpr: unknown, screenW: unknown, screenH: unknown, innerW = 1000, innerH = 800) => {
    Object.defineProperty(window, 'devicePixelRatio', { value: dpr, configurable: true });
    Object.defineProperty(window, 'screen', {
      value: { width: screenW, height: screenH },
      configurable: true,
    });
    Object.defineProperty(window, 'innerWidth', { value: innerW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: innerH, configurable: true });
  };

  it('supersamples 2x on 1x DPR displays while keeping final output capped to native', () => {
    setEnv(1, 1440, 900);
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 1440,
      finalHeight: 900,
      renderWidth: 2880,
      renderHeight: 1800,
    });
  });

  it('renders at 1x native scale on >= 2x DPR portrait displays', () => {
    setEnv(2, 390, 844);
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 780,
      finalHeight: 1688,
      renderWidth: 780,
      renderHeight: 1688,
    });
  });

  it('caps the longest edge at 3840px for 5K/6K displays and preserves aspect ratio', () => {
    setEnv(2, 2560, 1440);
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 3840,
      finalHeight: 2160,
      renderWidth: 3840,
      renderHeight: 2160,
    });

    setEnv(1, 2560, 1440);
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 2560,
      finalHeight: 1440,
      renderWidth: 3840,
      renderHeight: 2160,
    });
  });

  it('falls back to innerWidth/innerHeight and 1x DPR when values are invalid or missing', () => {
    setEnv(Number.NaN, 0, -100, 1280, 720);
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 1280,
      finalHeight: 720,
      renderWidth: 2560,
      renderHeight: 1440,
    });

    Object.defineProperty(window, 'screen', { value: undefined, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 0, configurable: true });
    Object.defineProperty(window, 'innerWidth', { value: undefined, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: Number.POSITIVE_INFINITY, configurable: true });
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 1920,
      finalHeight: 1080,
      renderWidth: 3840,
      renderHeight: 2160,
    });
  });
});
