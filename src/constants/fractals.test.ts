import { describe, it, expect } from 'vitest';
import {
  FRACTAL_CONFIGS,
  FRACTAL_NAMES,
  FRACTAL_PARAM_BOUNDS,
  FRACTAL_PARAM_SPECS,
  clampFractalParams,
} from './fractals';

describe('Fractal Constants', () => {
  it('should have names for all defined configurations', () => {
    const configKeys = Object.keys(FRACTAL_CONFIGS);
    const nameKeys = Object.keys(FRACTAL_NAMES);
    
    expect(configKeys.length).toBeGreaterThan(0);
    expect(nameKeys.length).toBe(configKeys.length);
    
    configKeys.forEach(key => {
      expect(FRACTAL_NAMES[key]).toBeDefined();
    });
  });

  it('should have valid initial parameters for each fractal', () => {
    Object.values(FRACTAL_CONFIGS).forEach(config => {
      expect(config.zoom).toBeGreaterThan(0);
      expect(typeof config.parameters.param1).toBe('number');
      expect(typeof config.parameters.param2).toBe('number');
      expect(typeof config.parameters.param3).toBe('number');
      expect(Array.isArray(config.offset)).toBe(true);
      expect(config.offset.length).toBe(3);
      expect(config.rotation).toBeDefined();
      
      // Adaptive iteration bounds
      expect(config.minInteractiveIterations).toBeGreaterThan(0);
      expect(config.defaultInteractiveIterations).toBeGreaterThanOrEqual(config.minInteractiveIterations);
      expect(config.maxInteractiveIterations).toBeGreaterThanOrEqual(config.defaultInteractiveIterations);
      expect(config.minSettledIterations).toBeGreaterThan(0);
      expect(config.minSettledIterations).toBeGreaterThanOrEqual(config.minInteractiveIterations);
      expect(config.defaultSettledIterations).toBeGreaterThanOrEqual(config.minSettledIterations);
      expect(config.maxSettledIterations).toBeGreaterThanOrEqual(config.defaultSettledIterations);
      expect(config.maxSettledIterations).toBeGreaterThanOrEqual(config.maxInteractiveIterations);
      
      // Adaptive step bounds
      expect(config.minInteractiveSteps).toBeGreaterThan(0);
      expect(config.interactiveSteps).toBeGreaterThanOrEqual(config.minInteractiveSteps);
      expect(config.settledSteps).toBeGreaterThanOrEqual(config.interactiveSteps);

      // Epsilon bounds
      expect(config.minInteractiveEpsilon).toBeGreaterThan(0);
      expect(config.defaultInteractiveEpsilon).toBeGreaterThanOrEqual(config.minInteractiveEpsilon);
      expect(config.maxInteractiveEpsilon).toBeGreaterThanOrEqual(config.defaultInteractiveEpsilon);
      expect(config.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0025);
      expect(config.minSettledEpsilon).toBeGreaterThan(0);
      expect(config.defaultSettledEpsilon).toBeGreaterThanOrEqual(config.minSettledEpsilon);
      expect(config.maxSettledEpsilon).toBeGreaterThanOrEqual(config.defaultSettledEpsilon);

      // Interaction sensitivity and palette invariants
      expect(config.panSensitivityMultiplier).toBeGreaterThan(0);
      expect(config.rotSensitivityMultiplier).toBeGreaterThan(0);
      expect(config.parameters.baseColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(config.parameters.accentColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      
      // Slicer config
      expect(config.slicer).toBeDefined();
      expect(typeof config.slicer.enabled).toBe('boolean');
      expect([0, 1, 2]).toContain(config.slicer.axis);
    });
  });

  it('defines 3 valid FRACTAL_PARAM_SPECS per fractal matching bounds and defaults', () => {
    for (const key of Object.keys(FRACTAL_CONFIGS)) {
      const cfg = FRACTAL_CONFIGS[key];
      const specs = FRACTAL_PARAM_SPECS[key];
      const bounds = FRACTAL_PARAM_BOUNDS[key];

      expect(specs).toBeDefined();
      expect(specs.length).toBe(3);
      expect(specs.map((s) => s.key)).toEqual(['param1', 'param2', 'param3']);

      for (const spec of specs) {
        expect(spec.label.length).toBeGreaterThan(0);
        expect(spec.min).toBeLessThan(spec.max);
        expect(spec.step).toBeGreaterThan(0);

        const defVal = cfg.parameters[spec.key];
        expect(defVal).toBeGreaterThanOrEqual(spec.min);
        expect(defVal).toBeLessThanOrEqual(spec.max);
        expect(bounds[spec.key]).toEqual([spec.min, spec.max]);
        // Every default parameter must sit strictly on its slider step grid
        const gridSteps = (defVal - spec.min) / spec.step;
        expect(Math.abs(gridSteps - Math.round(gridSteps))).toBeLessThan(1e-6);
      }

      const clampedLow = clampFractalParams(Number(key), {
        param1: -999,
        param2: -999,
        param3: -999,
      });
      const clampedHigh = clampFractalParams(Number(key), {
        param1: 999,
        param2: 999,
        param3: 999,
      });
      expect(clampedLow).toEqual({
        param1: specs[0].min,
        param2: specs[1].min,
        param3: specs[2].min,
      });
      // Clamped high/low bounds checks
      expect(clampedHigh).toEqual({
        param1: specs[0].max,
        param2: specs[1].max,
        param3: specs[2].max,
      });
      // Non-finite / missing values fall back to default parameters
      const clampedBad = clampFractalParams(Number(key), {
        param1: Number.NaN,
        param2: Infinity,
        param3: undefined,
      });
      expect(clampedBad).toEqual({
        param1: cfg.parameters.param1,
        param2: cfg.parameters.param2,
        param3: cfg.parameters.param3,
      });
    }

    // Non-number strings, null, -Infinity, and invalid fractalType fall back safely to Mandelbulb defaults
    const bulbDefaults = FRACTAL_CONFIGS['0'].parameters;
    expect(
      clampFractalParams(99, {
        param1: '12.0',
        param2: null,
        param3: -Infinity,
      }),
    ).toEqual({
      param1: bulbDefaults.param1,
      param2: bulbDefaults.param2,
      param3: bulbDefaults.param3,
    });
    expect(clampFractalParams(-1, undefined)).toEqual({
      param1: bulbDefaults.param1,
      param2: bulbDefaults.param2,
      param3: bulbDefaults.param3,
    });
  });

  it('defensively copies mutable nested objects from FRACTAL_DEFINITIONS', async () => {
    const { FRACTAL_DEFINITIONS } = await import('../fractals/catalog');
    for (const def of FRACTAL_DEFINITIONS) {
      const cfg = FRACTAL_CONFIGS[def.key];
      expect(cfg.offset).not.toBe(def.defaults.offset);
      expect(cfg.parameters).not.toBe(def.defaults.parameters);
      expect(cfg.slicer).not.toBe(def.defaults.slicer);
    }
  });

  it('enforces tightened interactive quality floors across all 6 fractals', () => {
    const bulb = FRACTAL_CONFIGS['0'];
    expect(bulb.minInteractiveIterations).toBeGreaterThanOrEqual(12);
    expect(bulb.defaultInteractiveIterations).toBeGreaterThanOrEqual(14);
    expect(bulb.minInteractiveSteps).toBeGreaterThanOrEqual(52);
    expect(bulb.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0011);

    const menger = FRACTAL_CONFIGS['1'];
    expect(menger.minInteractiveIterations).toBeGreaterThanOrEqual(8);
    expect(menger.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0009);

    const julia = FRACTAL_CONFIGS['2'];
    expect(julia.minInteractiveIterations).toBeGreaterThanOrEqual(96);
    expect(julia.defaultInteractiveIterations).toBeGreaterThanOrEqual(152);
    expect(julia.minSettledIterations).toBeGreaterThanOrEqual(148);
    expect(julia.defaultSettledIterations).toBeGreaterThanOrEqual(152);
    expect(julia.minInteractiveSteps).toBeGreaterThanOrEqual(56);
    expect(julia.interactiveSteps).toBeGreaterThanOrEqual(96);
    expect(julia.defaultInteractiveEpsilon).toBeLessThanOrEqual(0.00035);
    expect(julia.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0011);

    const sierpinski = FRACTAL_CONFIGS['3'];
    expect(sierpinski.minInteractiveIterations).toBeGreaterThanOrEqual(10);
    expect(sierpinski.defaultInteractiveIterations).toBeGreaterThanOrEqual(14);
    expect(sierpinski.minInteractiveSteps).toBeGreaterThanOrEqual(48);
    expect(sierpinski.interactiveSteps).toBeGreaterThanOrEqual(80);
    expect(sierpinski.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0011);

    const mandelbox = FRACTAL_CONFIGS['4'];
    expect(mandelbox.minInteractiveIterations).toBeGreaterThanOrEqual(18);
    expect(mandelbox.defaultInteractiveIterations).toBeGreaterThanOrEqual(26);
    expect(mandelbox.minInteractiveSteps).toBeGreaterThanOrEqual(56);
    expect(mandelbox.interactiveSteps).toBeGreaterThanOrEqual(100);
    expect(mandelbox.defaultInteractiveEpsilon).toBeLessThanOrEqual(0.00055);
    expect(mandelbox.maxInteractiveEpsilon).toBeLessThanOrEqual(0.0011);

    const apollonian = FRACTAL_CONFIGS['5'];
    expect(apollonian.minInteractiveIterations).toBeGreaterThanOrEqual(8);
    expect(apollonian.minInteractiveSteps).toBeGreaterThanOrEqual(84);
    expect(apollonian.interactiveSteps).toBeGreaterThanOrEqual(128);
    expect(apollonian.defaultInteractiveEpsilon).toBeLessThanOrEqual(0.00045);
    expect(apollonian.maxInteractiveEpsilon).toBeLessThanOrEqual(0.00085);
  });
});
