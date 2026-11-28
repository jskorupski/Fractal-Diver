/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RENDER_CONFIG,
  RENDER_CONFIG_BOUNDS,
  clampRenderConfig,
  diffRenderConfig,
  isDefaultRenderConfig,
  renderConfigEquals,
} from './types';

describe('RenderConfig Schema & Helpers', () => {
  it('has zero framework or runtime imports (three, react, components, shaders, hooks)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'types.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\b/m);
  });

  it('matches fractalEngine.ts baseline shader defaults exactly', () => {
    const len = Math.hypot(...DEFAULT_RENDER_CONFIG.lighting.keyDir);
    expect(len).toBeCloseTo(1.0, 7);
    const expectedNorm = Math.hypot(0.8, 1.2, -0.8);
    expect(DEFAULT_RENDER_CONFIG.lighting.keyDir[0]).toBeCloseTo(0.8 / expectedNorm, 7);
    expect(DEFAULT_RENDER_CONFIG.lighting.keyDir[1]).toBeCloseTo(1.2 / expectedNorm, 7);
    expect(DEFAULT_RENDER_CONFIG.lighting.keyDir[2]).toBeCloseTo(-0.8 / expectedNorm, 7);

    expect(DEFAULT_RENDER_CONFIG.lighting.keyIntensity).toBe(0.65);
    expect(DEFAULT_RENDER_CONFIG.lighting.fillIntensity).toBe(0.22);
    expect(DEFAULT_RENDER_CONFIG.lighting.ambient).toBe(0.13);
    expect(DEFAULT_RENDER_CONFIG.lighting.specPower).toBe(32);
    expect(DEFAULT_RENDER_CONFIG.lighting.specStrength).toBe(0.12);
    expect(DEFAULT_RENDER_CONFIG.lighting.rimStrength).toBe(0.15);

    expect(DEFAULT_RENDER_CONFIG.material).toEqual({
      exposure: 1.35,
      trapBias: 0.0,
      variationMix: 0.06,
      paletteMode: 0,
    });

    expect(DEFAULT_RENDER_CONFIG.atmosphere).toEqual({
      fogDensity: 0.25,
      fogStart: 5.5,
      fogScaleExp: 0.88,
      aoStrength: 1.0,
      fogColor: '#000000',
      skyColor: '#000000',
    });

    expect(DEFAULT_RENDER_CONFIG.flags).toEqual({
      aoEnabled: true,
      fogEnabled: true,
      slicerInvert: false,
    });

    expect(isDefaultRenderConfig(DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(diffRenderConfig(DEFAULT_RENDER_CONFIG)).toEqual({});
  });

  it('clamps out-of-range, non-finite, invalid colors, and normalizes keyDir cleanly', () => {
    const clamped = clampRenderConfig({
      lighting: {
        keyDir: [0, 3, 4],
        keyIntensity: 99,
        fillIntensity: -5,
        ambient: NaN,
        specPower: 999,
        specStrength: -1,
        rimStrength: 10,
      },
      material: {
        exposure: 0,
        trapBias: -9,
        variationMix: 4,
        paletteMode: 2.7,
      },
      atmosphere: {
        fogDensity: -2,
        fogStart: 100,
        fogScaleExp: 9,
        aoStrength: Infinity,
        fogColor: ' #AABBCC ',
        skyColor: 'bad-color',
      },
      flags: {
        aoEnabled: false,
        fogEnabled: 'yes' as unknown as boolean,
        slicerInvert: true,
      },
    });

    expect(clamped.lighting.keyDir[0]).toBeCloseTo(0, 7);
    expect(clamped.lighting.keyDir[1]).toBeCloseTo(0.6, 7);
    expect(clamped.lighting.keyDir[2]).toBeCloseTo(0.8, 7);
    expect(clamped.lighting.keyIntensity).toBe(RENDER_CONFIG_BOUNDS.lighting.keyIntensity[1]);
    expect(clamped.lighting.fillIntensity).toBe(RENDER_CONFIG_BOUNDS.lighting.fillIntensity[0]);
    expect(clamped.lighting.ambient).toBe(DEFAULT_RENDER_CONFIG.lighting.ambient);
    expect(clamped.lighting.specPower).toBe(RENDER_CONFIG_BOUNDS.lighting.specPower[1]);
    expect(clamped.lighting.specStrength).toBe(RENDER_CONFIG_BOUNDS.lighting.specStrength[0]);
    expect(clamped.lighting.rimStrength).toBe(RENDER_CONFIG_BOUNDS.lighting.rimStrength[1]);

    expect(clamped.material.exposure).toBe(RENDER_CONFIG_BOUNDS.material.exposure[0]);
    expect(clamped.material.trapBias).toBe(RENDER_CONFIG_BOUNDS.material.trapBias[0]);
    expect(clamped.material.variationMix).toBe(RENDER_CONFIG_BOUNDS.material.variationMix[1]);
    expect(clamped.material.paletteMode).toBe(3);

    expect(clamped.atmosphere.fogDensity).toBe(RENDER_CONFIG_BOUNDS.atmosphere.fogDensity[0]);
    expect(clamped.atmosphere.fogStart).toBe(RENDER_CONFIG_BOUNDS.atmosphere.fogStart[1]);
    expect(clamped.atmosphere.fogScaleExp).toBe(RENDER_CONFIG_BOUNDS.atmosphere.fogScaleExp[1]);
    expect(clamped.atmosphere.aoStrength).toBe(DEFAULT_RENDER_CONFIG.atmosphere.aoStrength);
    expect(clamped.atmosphere.fogColor).toBe('#aabbcc');
    expect(clamped.atmosphere.skyColor).toBe('#000000');

    expect(clamped.flags).toEqual({
      aoEnabled: false,
      fogEnabled: true,
      slicerInvert: true,
    });

    // Zero-length keyDir falls back safely
    const zeroDir = clampRenderConfig({ lighting: { keyDir: [0, 0, 0] } });
    expect(renderConfigEquals(zeroDir, DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(isDefaultRenderConfig(zeroDir)).toBe(true);
  });

  it('produces sparse diffs containing only non-default nested keys and checks equality', () => {
    const custom = clampRenderConfig({
      lighting: { keyIntensity: 0.9 },
      atmosphere: { fogColor: '#112233' },
      flags: { slicerInvert: true },
    });

    expect(isDefaultRenderConfig(custom)).toBe(false);
    expect(diffRenderConfig(custom)).toEqual({
      lighting: { keyIntensity: 0.9 },
      atmosphere: { fogColor: '#112233' },
      flags: { slicerInvert: true },
    });

    const reconstructed = clampRenderConfig(diffRenderConfig(custom));
    expect(renderConfigEquals(custom, reconstructed)).toBe(true);

    // Unnormalized equivalent keyDir matches default cleanly
    const equivKeyDir = clampRenderConfig({ lighting: { keyDir: [0.8, 1.2, -0.8] } });
    expect(isDefaultRenderConfig(equivKeyDir)).toBe(true);
    expect(diffRenderConfig(equivKeyDir)).toEqual({});
  });
});
