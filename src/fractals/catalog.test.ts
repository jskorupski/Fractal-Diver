/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FRACTAL_DEFINITIONS,
  FRACTAL_DEF_BY_ID,
  FRACTAL_DEF_BY_KEY,
  FRACTAL_DEF_BY_SLUG,
  FRACTAL_IDS,
  getFractalDefinition,
  isValidFractalId,
} from './catalog';

describe('Fractal Catalog (Single Source of Truth)', () => {
  it('has zero framework or runtime imports (three, react, components, shaders, hooks)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'catalog.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\b/m);
  });

  it('defines ordered unique ids, keys, slugs, and names for all 6 fractals', () => {
    expect(FRACTAL_DEFINITIONS.length).toBe(6);
    expect(FRACTAL_IDS).toEqual([0, 1, 2, 3, 4, 5]);

    const seenSlugs = new Set<string>();
    const seenIndices = new Set<string>();

    FRACTAL_DEFINITIONS.forEach((def, idx) => {
      expect(def.id).toBe(idx);
      expect(def.key).toBe(String(idx));
      expect(def.name.length).toBeGreaterThan(0);
      expect(seenSlugs.has(def.slug)).toBe(false);
      seenSlugs.add(def.slug);
      expect(seenIndices.has(def.visual.index)).toBe(false);
      seenIndices.add(def.visual.index);

      expect(FRACTAL_DEF_BY_ID[def.id]).toBe(def);
      expect(FRACTAL_DEF_BY_KEY[def.key]).toBe(def);
      expect(FRACTAL_DEF_BY_SLUG[def.slug]).toBe(def);
    });

    expect(Object.keys(FRACTAL_DEF_BY_SLUG).sort()).toEqual([
      'apollonian',
      'julia',
      'mandelbox',
      'mandelbulb',
      'menger',
      'sierpinski',
    ]);
  });

  it('resolves lookup by numeric ID, string key, or slug, and falls back to Mandelbulb', () => {
    expect(getFractalDefinition(1).slug).toBe('menger');
    expect(getFractalDefinition('2').slug).toBe('julia');
    expect(getFractalDefinition('sierpinski').id).toBe(3);
    expect(getFractalDefinition('  MANDELBOX ').id).toBe(4);
    expect(getFractalDefinition('apollonian').id).toBe(5);

    expect(getFractalDefinition(-1).id).toBe(0);
    expect(getFractalDefinition(99).id).toBe(0);
    expect(getFractalDefinition('unknown').id).toBe(0);
    expect(getFractalDefinition(null).id).toBe(0);
    expect(getFractalDefinition(undefined).id).toBe(0);
    expect(getFractalDefinition(NaN).id).toBe(0);
    expect(getFractalDefinition(Infinity).id).toBe(0);
    expect(getFractalDefinition(-Infinity).id).toBe(0);
    expect(getFractalDefinition(-0).id).toBe(0);
    // Prototype-key safety
    expect(getFractalDefinition('toString').id).toBe(0);
    expect(getFractalDefinition('constructor').id).toBe(0);
    expect(getFractalDefinition('__proto__').id).toBe(0);
    expect(getFractalDefinition('hasOwnProperty').id).toBe(0);

    expect(isValidFractalId(0)).toBe(true);
    expect(isValidFractalId(5)).toBe(true);
    expect(isValidFractalId(-1)).toBe(false);
    expect(isValidFractalId(6)).toBe(false);
    expect(isValidFractalId(1.5)).toBe(false);
    expect(isValidFractalId(NaN)).toBe(false);
    expect(isValidFractalId(Infinity)).toBe(false);
    expect(isValidFractalId(-Infinity)).toBe(false);
    expect(isValidFractalId('0')).toBe(false);
    expect(isValidFractalId(null)).toBe(false);
  });

  it('encodes exact capabilities, perf profiles, march policies, and specimen layers per fractal', () => {
    const bulb = FRACTAL_DEF_BY_SLUG.mandelbulb;
    const menger = FRACTAL_DEF_BY_SLUG.menger;
    const julia = FRACTAL_DEF_BY_SLUG.julia;
    const sierpinski = FRACTAL_DEF_BY_SLUG.sierpinski;
    const mandelbox = FRACTAL_DEF_BY_SLUG.mandelbox;
    const apollonian = FRACTAL_DEF_BY_SLUG.apollonian;

    // Finite / bound radius
    expect(bulb.capabilities.finite).toBe(true);
    expect(bulb.capabilities.boundRadius).toBe(2.6);
    expect(menger.capabilities.boundRadius).toBe(1.95);
    expect(julia.capabilities.boundRadius).toBe(1.85);
    expect(sierpinski.capabilities.boundRadius).toBe(1.95);
    expect(mandelbox.capabilities.boundRadius).toBe(15.0);
    expect(apollonian.capabilities.finite).toBe(false);
    expect(apollonian.capabilities.boundRadius).toBe(Infinity);

    // Shell types & enclosure / turntable capabilities
    expect(bulb.capabilities.shellType).toBe('hollow-signed');
    expect(julia.capabilities.shellType).toBe('hollow-signed');
    expect(menger.capabilities.shellType).toBe('solid');
    expect(sierpinski.capabilities.shellType).toBe('solid');
    expect(mandelbox.capabilities.shellType).toBe('solid');
    expect(apollonian.capabilities.shellType).toBe('solid');

    expect(menger.capabilities.supportsOctantEnclosure).toBe(true);
    expect(sierpinski.capabilities.supportsOctantEnclosure).toBe(true);
    expect(mandelbox.capabilities.supportsOctantEnclosure).toBe(true);
    expect(bulb.capabilities.supportsOctantEnclosure).toBe(false);
    expect(julia.capabilities.supportsOctantEnclosure).toBe(false);
    expect(apollonian.capabilities.supportsOctantEnclosure).toBe(false);

    expect(apollonian.capabilities.supportsMacroTurntable).toBe(false);
    expect(bulb.capabilities.supportsMacroTurntable).toBe(true);

    // Deep zoom regime & triple-float origin
    expect(menger.capabilities.deepZoomRegime).toBe('TF72');
    expect(menger.capabilities.usesTripleFloatOrigin).toBe(true);
    for (const def of [bulb, julia, sierpinski, mandelbox, apollonian]) {
      expect(def.capabilities.deepZoomRegime).toBe('DF64');
      expect(def.capabilities.usesTripleFloatOrigin).toBe(false);
    }

    // Perf profiles
    expect(bulb.perfProfile.heavyF32PreSplit).toBe(false);
    expect(julia.perfProfile.allowDeepInteractiveF32).toBe(false);
    for (const def of [menger, julia, sierpinski, mandelbox, apollonian]) {
      expect(def.perfProfile.heavyF32PreSplit).toBe(true);
    }
    for (const def of [bulb, menger, sierpinski, mandelbox, apollonian]) {
      expect(def.perfProfile.allowDeepInteractiveF32).toBe(true);
    }

    expect(julia.perfProfile.df64TileFloor).toEqual({
      default: { desktop: 16, mobile: 32 },
      highZoom: { desktop: 16, mobile: 32 },
      highZoomThreshold: 0,
    });
    expect(julia.perfProfile.deepZoomSettledStepCap).toEqual({ base: 180, floor: 96 });
    for (const def of [bulb, menger, sierpinski, mandelbox, apollonian]) {
      expect(def.perfProfile.df64TileFloor).toEqual({
        default: { desktop: 8, mobile: 16 },
        highZoom: { desktop: 16, mobile: 32 },
        highZoomThreshold: 1e5,
      });
      expect(def.perfProfile.deepZoomSettledStepCap).toEqual({ base: 180, floor: 96 });
    }

    // March policies
    expect(bulb.marchPolicy).toEqual({
      df64StepCap: { interactive: 64, settled: 180 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    });
    expect(menger.marchPolicy).toEqual({
      df64StepCap: { interactive: 80, settled: 240 },
      excludeFromDf64MinCone: true,
      stepper: { kind: 'exact', baseOmega: 1.35 },
    });
    expect(julia.marchPolicy).toEqual({
      df64StepCap: { interactive: 72, settled: 192 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    });
    expect(sierpinski.marchPolicy).toEqual({
      df64StepCap: { interactive: 64, settled: 240 },
      excludeFromDf64MinCone: true,
      stepper: { kind: 'exact', baseOmega: 1.5 },
    });
    expect(mandelbox.marchPolicy).toEqual({
      df64StepCap: { interactive: 64, settled: 180 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'conservative', baseOmega: 1.25 },
    });
    expect(apollonian.marchPolicy).toEqual({
      df64StepCap: { interactive: 96, settled: 220 },
      excludeFromDf64MinCone: false,
      stepper: { kind: 'exact', baseOmega: 0.72 },
    });

    // Visual & specimen invariants
    expect(apollonian.visual.brightBackdrop).toBe(true);
    for (const def of [bulb, menger, julia, sierpinski, mandelbox]) {
      expect(def.visual.brightBackdrop).toBeUndefined();
    }
    for (const def of FRACTAL_DEFINITIONS) {
      expect(def.specimenLayers.length).toBeGreaterThanOrEqual(5);
      expect(def.paramSpecs.length).toBe(3);
      expect(def.visual.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
      const hex = def.visual.accent;
      const expectedRgb = `${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}`;
      expect(def.visual.accentRgb).toBe(expectedRgb);
      expect(def.visual.defaultBaseColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(def.visual.defaultAccentColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});
