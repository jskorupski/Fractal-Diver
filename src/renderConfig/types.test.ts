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

    // Non-record inputs, wrong-length / non-numeric / NaN keyDir, non-string / 3-digit hex, non-finite paletteMode
    expect(renderConfigEquals(clampRenderConfig(null), DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(renderConfigEquals(clampRenderConfig(undefined), DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(renderConfigEquals(clampRenderConfig(42), DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(renderConfigEquals(clampRenderConfig([]), DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(renderConfigEquals(clampRenderConfig({ lighting: { keyDir: [1, 0] } }), DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(
      renderConfigEquals(
        clampRenderConfig({ lighting: { keyDir: ['1', 0, 0] as unknown as [number, number, number] } }),
        DEFAULT_RENDER_CONFIG,
      ),
    ).toBe(true);
    expect(
      renderConfigEquals(clampRenderConfig({ lighting: { keyDir: [Number.NaN, 0, 1] } }), DEFAULT_RENDER_CONFIG),
    ).toBe(true);
    expect(
      renderConfigEquals(clampRenderConfig({ lighting: { keyDir: [Infinity, 0, 1] } }), DEFAULT_RENDER_CONFIG),
    ).toBe(true);

    const badMisc = clampRenderConfig({
      lighting: null as unknown as undefined,
      material: { paletteMode: Number.NaN },
      atmosphere: {
        fogColor: 123 as unknown as string,
        skyColor: '#abc',
      },
      flags: [] as unknown as undefined,
    });
    expect(renderConfigEquals(badMisc, DEFAULT_RENDER_CONFIG)).toBe(true);

    // paletteMode clamps negative / >4 integer bounds
    expect(clampRenderConfig({ material: { paletteMode: -3 } }).material.paletteMode).toBe(0);
    expect(clampRenderConfig({ material: { paletteMode: 99 } }).material.paletteMode).toBe(4);
  });

  it('produces sparse diffs containing only non-default nested keys and checks equality', () => {
    const custom = clampRenderConfig({
      lighting: { keyIntensity: 0.9 },
      atmosphere: { fogColor: '#112233' },
      flags: { slicerInvert: true },
    });

    expect(isDefaultRenderConfig(custom)).toBe(false);
    const diff1 = diffRenderConfig(custom);
    expect(diff1).toEqual({
      lighting: { keyIntensity: 0.9 },
      atmosphere: { fogColor: '#112233' },
      flags: { slicerInvert: true },
    });
    // WeakMap cache returns identical deeply frozen diff object for same config ref
    expect(diffRenderConfig(custom)).toBe(diff1);
    expect(Object.isFrozen(diff1)).toBe(true);
    expect(Object.isFrozen(diff1.lighting)).toBe(true);

    const reconstructed = clampRenderConfig(diff1);
    expect(renderConfigEquals(custom, reconstructed)).toBe(true);

    // Unnormalized equivalent keyDir and near-default within VEC3_EPS snap cleanly to default
    const equivKeyDir = clampRenderConfig({ lighting: { keyDir: [0.8, 1.2, -0.8] } });
    expect(isDefaultRenderConfig(equivKeyDir)).toBe(true);
    expect(diffRenderConfig(equivKeyDir)).toEqual({});
    const [dx, dy, dz] = DEFAULT_RENDER_CONFIG.lighting.keyDir;
    const nearDefault = clampRenderConfig({ lighting: { keyDir: [dx + 1e-7, dy - 1e-7, dz] } });
    expect(nearDefault.lighting.keyDir).toEqual(DEFAULT_RENDER_CONFIG.lighting.keyDir);

    // Full non-default diff across every single lighting, material, atmosphere, and flag field
    const allCustom = clampRenderConfig({
      lighting: {
        keyDir: [1, 0, 0],
        keyIntensity: 2.0,
        fillIntensity: 0.5,
        ambient: 0.3,
        specPower: 64,
        specStrength: 0.4,
        rimStrength: 0.6,
      },
      material: {
        exposure: 2.1,
        trapBias: -0.25,
        variationMix: 0.3,
        paletteMode: 2,
      },
      atmosphere: {
        fogDensity: 0.8,
        fogStart: 12,
        fogScaleExp: 0.5,
        aoStrength: 1.4,
        fogColor: '#123456',
        skyColor: '#654321',
      },
      flags: {
        aoEnabled: false,
        fogEnabled: false,
        slicerInvert: true,
      },
    });
    expect(diffRenderConfig(allCustom)).toEqual(allCustom);

    // Case-insensitive hex equality
    const upperHex = clampRenderConfig({
      atmosphere: { fogColor: '#000000', skyColor: '#000000' },
    });
    const upperRaw = {
      ...DEFAULT_RENDER_CONFIG,
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere, fogColor: '#AABBCC', skyColor: '#112233' },
    };
    const lowerRaw = {
      ...DEFAULT_RENDER_CONFIG,
      atmosphere: { ...DEFAULT_RENDER_CONFIG.atmosphere, fogColor: '#aabbcc', skyColor: '#112233' },
    };
    expect(renderConfigEquals(upperHex, DEFAULT_RENDER_CONFIG)).toBe(true);
    expect(renderConfigEquals(upperRaw, lowerRaw)).toBe(true);

    // renderConfigEquals detects inequality in every single field
    const mutations: Array<() => ReturnType<typeof clampRenderConfig>> = [
      () => clampRenderConfig({ lighting: { keyDir: [1, 0, 0] } }),
      () => clampRenderConfig({ lighting: { keyIntensity: 1.0 } }),
      () => clampRenderConfig({ lighting: { fillIntensity: 1.0 } }),
      () => clampRenderConfig({ lighting: { ambient: 0.5 } }),
      () => clampRenderConfig({ lighting: { specPower: 16 } }),
      () => clampRenderConfig({ lighting: { specStrength: 0.5 } }),
      () => clampRenderConfig({ lighting: { rimStrength: 0.5 } }),
      () => clampRenderConfig({ material: { exposure: 2.0 } }),
      () => clampRenderConfig({ material: { trapBias: 0.5 } }),
      () => clampRenderConfig({ material: { variationMix: 0.5 } }),
      () => clampRenderConfig({ material: { paletteMode: 1 } }),
      () => clampRenderConfig({ atmosphere: { fogDensity: 0.5 } }),
      () => clampRenderConfig({ atmosphere: { fogStart: 10 } }),
      () => clampRenderConfig({ atmosphere: { fogScaleExp: 0.5 } }),
      () => clampRenderConfig({ atmosphere: { aoStrength: 0.5 } }),
      () => clampRenderConfig({ atmosphere: { fogColor: '#010203' } }),
      () => clampRenderConfig({ atmosphere: { skyColor: '#030201' } }),
      () => clampRenderConfig({ flags: { aoEnabled: false } }),
      () => clampRenderConfig({ flags: { fogEnabled: false } }),
      () => clampRenderConfig({ flags: { slicerInvert: true } }),
    ];
    for (const mutate of mutations) {
      expect(renderConfigEquals(DEFAULT_RENDER_CONFIG, mutate())).toBe(false);
    }
  });
});
