/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MAX_F32_FALLBACK_ZOOM, usePerformanceAdaptation } from './usePerformanceAdaptation';
import { FRACTAL_CONFIGS } from '../constants/fractals';

describe('usePerformanceAdaptation Hook', () => {
  const fractalType = 0; // Mandelbulb

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('initializes all 8 adaptation parameters with default values from config', () => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    const { result } = renderHook(() => usePerformanceAdaptation(fractalType, false));

    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.settledResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.settledSteps).toBe(config.settledSteps);
    expect(result.current.interactiveIterations).toBe(config.defaultInteractiveIterations);
    expect(result.current.settledIterations).toBe(config.defaultSettledIterations);
    expect(result.current.interactiveEpsilon).toBe(config.defaultInteractiveEpsilon);
    expect(result.current.settledEpsilon).toBe(config.defaultSettledEpsilon);
  });

  it('adjusts quality down when frame time is high (lagging)', () => {
    const { result } = renderHook(() => usePerformanceAdaptation(fractalType, true));
    const initialEpsilon = result.current.interactiveEpsilon;
    const initialIterations = result.current.interactiveIterations;

    // Simulate multiple slow frames to overcome smoothing and deadband
    // Target is 30fps (~33ms). 100ms is well above.
    act(() => {
      const now = performance.now();
      for (let i = 0; i < 10; i++) {
        result.current.onFrameTime(0.1, now + i * 100);
      }
    });

    expect(result.current.interactiveResolutionScale).toBeLessThan(1.0);
    expect(result.current.interactiveSteps).toBeLessThan(120);
    expect(result.current.interactiveEpsilon).toBeGreaterThan(initialEpsilon);
    expect(result.current.interactiveIterations).toBeLessThanOrEqual(initialIterations);
  });

  it('degrades across all 4 interactive tiers in strict priority order', () => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    const minInteractiveScale = 1.0 / 1.5;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(fractalType, true, {
        minInteractiveScale,
        minSettledScale: 1.0 / 2.25,
      })
    );

    let sawTier1Only = false;
    let sawTier2 = false;
    let sawTier3 = false;
    let sawTier4 = false;

    const frameDeltas = [
      ...Array(10).fill(0.055),
      ...Array(12).fill(0.085),
      ...Array(12).fill(0.14),
      ...Array(16).fill(0.28),
    ];

    let now = performance.now();
    for (const delta of frameDeltas) {
      now += 100;
      act(() => {
        result.current.onFrameTime(delta, now);
      });

      const s = result.current;
      if (s.interactiveResolutionScale < 1.0 && s.interactiveResolutionScale > minInteractiveScale + 1e-6) {
        sawTier1Only = true;
        expect(s.interactiveSteps).toBe(config.interactiveSteps);
        expect(s.interactiveEpsilon).toBe(config.defaultInteractiveEpsilon);
        expect(s.interactiveIterations).toBe(config.defaultInteractiveIterations);
      }
      if (s.interactiveSteps < config.interactiveSteps) {
        sawTier2 = true;
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
        if (s.interactiveSteps > config.minInteractiveSteps) {
          expect(s.interactiveEpsilon).toBe(config.defaultInteractiveEpsilon);
          expect(s.interactiveIterations).toBe(config.defaultInteractiveIterations);
        }
      }
      if (s.interactiveEpsilon > config.defaultInteractiveEpsilon) {
        sawTier3 = true;
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
        expect(s.interactiveSteps).toBe(config.minInteractiveSteps);
        if (s.interactiveEpsilon < config.maxInteractiveEpsilon - 1e-9) {
          expect(s.interactiveIterations).toBe(config.defaultInteractiveIterations);
        }
      }
      if (s.interactiveIterations < config.defaultInteractiveIterations) {
        sawTier4 = true;
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
        expect(s.interactiveSteps).toBe(config.minInteractiveSteps);
        expect(s.interactiveEpsilon).toBeCloseTo(config.maxInteractiveEpsilon, 9);
      }
    }

    expect(sawTier1Only).toBe(true);
    expect(sawTier2).toBe(true);
    expect(sawTier3).toBe(true);
    expect(sawTier4).toBe(true);
    expect(result.current.interactiveIterations).toBe(config.minInteractiveIterations);
  });

  it('recovers in strict reverse order and never pushes interactiveIterations above default', () => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    const minInteractiveScale = 1.0 / 1.5;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(fractalType, true, {
        minInteractiveScale,
        minSettledScale: 1.0 / 2.25,
      })
    );

    act(() => {
      result.current.overrideKnobs({
        interactiveResolutionScale: minInteractiveScale,
        interactiveSteps: config.minInteractiveSteps,
        interactiveEpsilon: config.maxInteractiveEpsilon,
        interactiveIterations: config.minInteractiveIterations,
      });
    });

    let sawIterRecovery = false;
    let sawStepsRecovery = false;
    let sawScaleRecovery = false;

    let now = performance.now();
    for (let i = 0; i < 50; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.005, now);
      });

      const s = result.current;
      // Iterations must never automatically exceed defaultInteractiveIterations
      expect(s.interactiveIterations).toBeLessThanOrEqual(config.defaultInteractiveIterations);

      if (s.interactiveIterations < config.defaultInteractiveIterations) {
        sawIterRecovery = true;
        expect(s.interactiveSteps).toBe(config.minInteractiveSteps);
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
      }
      if (s.interactiveEpsilon > config.defaultInteractiveEpsilon + 1e-9) {
        expect(s.interactiveSteps).toBe(config.minInteractiveSteps);
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
      }
      if (s.interactiveSteps > config.minInteractiveSteps && s.interactiveSteps < config.interactiveSteps) {
        sawStepsRecovery = true;
        expect(s.interactiveIterations).toBe(config.defaultInteractiveIterations);
        expect(s.interactiveEpsilon).toBeCloseTo(config.defaultInteractiveEpsilon, 9);
        expect(s.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
      }
      if (s.interactiveResolutionScale > minInteractiveScale + 1e-6 && s.interactiveResolutionScale < 1.0 - 1e-6) {
        sawScaleRecovery = true;
        expect(s.interactiveIterations).toBe(config.defaultInteractiveIterations);
        expect(s.interactiveSteps).toBe(config.interactiveSteps);
        expect(s.interactiveEpsilon).toBeGreaterThanOrEqual(config.defaultInteractiveEpsilon - 1e-9);
      }
    }

    expect(sawIterRecovery).toBe(true);
    expect(sawStepsRecovery).toBe(true);
    expect(sawScaleRecovery).toBe(true);

    // Final recovered state: resolution & steps at 100%, iterations capped at default (not max),
    // and sub-pixel bonus polish active down to minInteractiveEpsilon.
    expect(result.current.interactiveIterations).toBe(config.defaultInteractiveIterations);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveEpsilon).toBe(config.minInteractiveEpsilon);
  });

  it('adjusts quality up when frame time is low (fast)', () => {
    const { result } = renderHook(() => usePerformanceAdaptation(fractalType, true));

    // First, make it laggy to move away from min limits
    act(() => {
      const now = performance.now();
      for (let i = 0; i < 20; i++) {
        result.current.onFrameTime(0.1, now + i * 100);
      }
    });

    const laggyEpsilon = result.current.interactiveEpsilon;
    expect(laggyEpsilon).toBeGreaterThan(0.0005);

    // Now simulate fast frames (5ms < 33ms target) so EMA recovers through Tier 4 -> Tier 3
    act(() => {
      const now = performance.now() + 5000;
      for (let i = 0; i < 60; i++) {
        result.current.onFrameTime(0.005, now + i * 100);
      }
    });

    expect(result.current.interactiveEpsilon).toBeLessThan(laggyEpsilon);
  });

  it('supports overriding all 8 performance knobs and preserves state across fractal switches', () => {
    const { result, rerender } = renderHook(
      ({ fractal, isInteracting }) => usePerformanceAdaptation(fractal, isInteracting),
      { initialProps: { fractal: 0, isInteracting: false } }
    );

    act(() => {
      result.current.overrideKnobs({
        interactiveResolutionScale: 0.75,
        settledResolutionScale: 0.8,
        interactiveSteps: 96,
        settledSteps: 640,
        interactiveIterations: 9,
        settledIterations: 13,
        interactiveEpsilon: 0.0012,
        settledEpsilon: 0.00025
      });
    });

    expect(result.current.interactiveResolutionScale).toBe(0.75);
    expect(result.current.settledResolutionScale).toBe(0.8);
    expect(result.current.interactiveSteps).toBe(96);
    expect(result.current.settledSteps).toBe(640);
    expect(result.current.interactiveIterations).toBe(9);
    expect(result.current.settledIterations).toBe(13);
    expect(result.current.interactiveEpsilon).toBe(0.0012);
    expect(result.current.settledEpsilon).toBe(0.00025);

    // Switch to Menger Sponge (fractal 1)
    rerender({ fractal: 1, isInteracting: false });
    expect(result.current.settledIterations).toBe(FRACTAL_CONFIGS["1"].defaultSettledIterations);
    expect(result.current.interactiveSteps).toBe(FRACTAL_CONFIGS["1"].interactiveSteps);

    // Switch back to Mandelbulb (fractal 0) - learned/overridden state should still be preserved
    rerender({ fractal: 0, isInteracting: false });
    expect(result.current.interactiveResolutionScale).toBe(0.75);
    expect(result.current.settledResolutionScale).toBe(0.8);
    expect(result.current.interactiveSteps).toBe(96);
    expect(result.current.settledSteps).toBe(640);
    expect(result.current.interactiveIterations).toBe(9);
    expect(result.current.settledIterations).toBe(13);
    expect(result.current.interactiveEpsilon).toBe(0.0012);
    expect(result.current.settledEpsilon).toBe(0.00025);
  });

  it('decreases settled resolution scale first under severe lag and respects interactive floors', () => {
    const minSettledScale = 1.0 / 2.25;
    const { result, rerender } = renderHook(
      ({ fractal, isInteracting }) =>
        usePerformanceAdaptation(fractal, isInteracting, {
          minInteractiveScale: 1.0 / 1.5,
          minSettledScale,
        }),
      { initialProps: { fractal: fractalType, isInteracting: true } }
    );

    // Manually set interactive levels (including degraded resolution scale)
    act(() => {
      result.current.overrideKnobs({
        interactiveResolutionScale: 0.75,
        interactiveEpsilon: 0.0005,
        interactiveIterations: 8
      });
    });

    // Switch to settled mode: inherits interactive baseline and resets settledResolutionScale to 1.0
    rerender({ fractal: fractalType, isInteracting: false });

    act(() => {
      result.current.onFrameTime(0.016, performance.now());
    });

    expect(result.current.settledEpsilon).toBe(0.0005);
    expect(result.current.settledIterations).toBe(8);
    expect(result.current.settledResolutionScale).toBe(1.0);

    // Make it fast in settled mode to improve quality beyond interactive
    act(() => {
      const now = performance.now();
      for (let i = 0; i < 20; i++) {
        result.current.onFrameTime(0.01, now + i * 10);
      }
    });

    const highQualityEpsilon = result.current.settledEpsilon;
    expect(highQualityEpsilon).toBeLessThan(0.0005);
    expect(result.current.settledIterations).toBeGreaterThan(8);

    // Simulate severe lag in settled mode (2000ms > 2.5x the 200ms settled target)
    let sawSettledScaleShedFirst = false;
    let now = performance.now();
    for (let i = 0; i < 60; i++) {
      now += 2000;
      act(() => {
        result.current.onFrameTime(2.0, now);
      });
      if (result.current.settledResolutionScale < 1.0 && result.current.settledResolutionScale > minSettledScale + 1e-6) {
        sawSettledScaleShedFirst = true;
        expect(result.current.settledEpsilon).toBe(highQualityEpsilon);
      }
    }

    expect(sawSettledScaleShedFirst).toBe(true);
    expect(result.current.settledResolutionScale).toBeCloseTo(minSettledScale, 6);
    // Should decrease quality but STOP at the interactive floor
    expect(result.current.settledEpsilon).toBe(0.0005);
    expect(result.current.settledIterations).toBe(8);

    // Fast frames recover settledResolutionScale back to 1.0
    act(() => {
      for (let i = 0; i < 60; i++) {
        now += 100;
        result.current.onFrameTime(0.01, now);
      }
    });
    expect(result.current.settledResolutionScale).toBe(1.0);
  });

  it('increases quality in settled mode when fast', () => {
    const { result } = renderHook(() => usePerformanceAdaptation(fractalType, false));

    const initialEpsilon = result.current.settledEpsilon;

    // Simulate fast frames in settled mode
    act(() => {
      const now = performance.now();
      for (let i = 0; i < 10; i++) {
        result.current.onFrameTime(0.02, now + i * 20);
      }
    });

    expect(result.current.settledEpsilon).toBeLessThan(initialEpsilon);
  });

  it('selects settled target once, splits tiles before degrading quality, and protects manual overrides in settled-slice mode', () => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    let now = 1000;
    const { result, rerender } = renderHook(
      ({ isInteracting }) =>
        usePerformanceAdaptation(fractalType, isInteracting, {
          minInteractiveScale: 1.0 / 1.5,
          minSettledScale: 1.0 / 2.25,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 8,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: false,
        }),
      { initialProps: { isInteracting: true } }
    );

    // Transition to settled mode: target is picked ONCE (zero step-by-step iteration ramp)
    rerender({ isInteracting: false });
    const expectedMidIter = Math.min(
      config.maxSettledIterations,
      Math.round((config.defaultSettledIterations + config.maxSettledIterations) * 0.5)
    );
    expect(result.current.settledIterations).toBe(expectedMidIter);
    expect(result.current.settledEpsilon).toBe(config.minSettledEpsilon);
    expect(result.current.settledTileCount).toBe(1);

    // Fast settled slices never bump settledIterations mid-accumulation
    for (let i = 0; i < 6; i++) {
      now += 20;
      act(() => {
        result.current.onFrameTime(0.01, now, { mode: 'settled-slice' });
      });
    }
    expect(result.current.settledIterations).toBe(expectedMidIter);
    expect(result.current.settledTileCount).toBe(1);

    // Slow slice (> 1.25 * 24ms = 30ms) splits K: 1 -> 2 -> 4 -> 8 BEFORE shedding quality
    now += 40;
    act(() => {
      result.current.onFrameTime(0.04, now, { mode: 'settled-slice' });
    });
    expect(result.current.settledTileCount).toBe(2);
    expect(result.current.settledResolutionScale).toBe(1.0);
    expect(result.current.settledEpsilon).toBe(config.minSettledEpsilon);

    now += 40;
    act(() => {
      result.current.onFrameTime(0.04, now, { mode: 'settled-slice' });
    });
    expect(result.current.settledTileCount).toBe(4);

    now += 40;
    act(() => {
      result.current.onFrameTime(0.04, now, { mode: 'settled-slice' });
    });
    expect(result.current.settledTileCount).toBe(8);
    expect(result.current.settledResolutionScale).toBe(1.0);

    // Only once at maxTileCount (8) and severe lag (multiplier > 2.5) does quality shed
    for (let i = 0; i < 12; i++) {
      now += 200;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice' });
      });
    }
    expect(result.current.settledResolutionScale).toBeLessThan(1.0);
    const degradedScale = result.current.settledResolutionScale;

    // Monotonic ratchet-only in settled-slice mode: fast frames never upscale settledResolutionScale mid-accumulation
    for (let i = 0; i < 10; i++) {
      now += 200;
      act(() => {
        result.current.onFrameTime(0.008, now, { mode: 'settled-slice' });
      });
    }
    expect(result.current.settledResolutionScale).toBe(degradedScale);

    // Manual override stays protected during settled frames until next interaction
    act(() => {
      result.current.overrideKnobs({
        settledIterations: 21,
        settledEpsilon: 0.00015,
        settledSteps: 640,
      });
    });
    for (let i = 0; i < 10; i++) {
      now += 200;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice' });
      });
    }
    expect(result.current.settledIterations).toBe(21);
    expect(result.current.settledEpsilon).toBe(0.00015);
    expect(result.current.settledSteps).toBe(640);

    // Next interaction clears manual override protection and resets settledResolutionScale on release
    rerender({ isInteracting: true });
    rerender({ isInteracting: false });
    expect(result.current.settledIterations).toBe(expectedMidIter);
    expect(result.current.settledResolutionScale).toBe(1.0);
  });

  it('activates forceInteractiveF32 only when deep zoom Tiers 1-4 are exhausted > 45ms and resets on release or full recovery', () => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    const minInteractiveScale = 1.0 / 1.5;
    let now = 2000;
    const { result, rerender } = renderHook(
      ({ isInteracting, isDeepZoom }) =>
        usePerformanceAdaptation(fractalType, isInteracting, {
          minInteractiveScale,
          minSettledScale: 1.0 / 2.25,
          tierId: 'mobile-low',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 22,
          maxTileCount: 8,
          defaultSettledSamples: 6,
          allowInteractiveF32Fallback: true,
          isDeepZoom,
        }),
      { initialProps: { isInteracting: true, isDeepZoom: true } }
    );

    expect(result.current.forceInteractiveF32).toBe(false);

    // Exhaust Tiers 1-4 with severe lag (> 45ms)
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeCloseTo(minInteractiveScale, 6);
    expect(result.current.interactiveSteps).toBe(config.minInteractiveSteps);
    expect(result.current.interactiveEpsilon).toBeCloseTo(config.maxInteractiveEpsilon, 9);
    expect(result.current.interactiveIterations).toBe(config.minInteractiveIterations);
    expect(result.current.forceInteractiveF32).toBe(true);

    // Full recovery clears forceInteractiveF32 (EMA window is 30 during recovery from 250ms)
    for (let i = 0; i < 120; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.005, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.interactiveIterations).toBe(config.defaultInteractiveIterations);
    expect(result.current.forceInteractiveF32).toBe(false);

    // Re-trigger via 2 consecutive slow frames (>350ms TDR fast-path) and verify release clears forceInteractiveF32
    // Single isolated >350ms frame must NOT prematurely trip forceInteractiveF32
    now += 100;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(false);
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(true);
    rerender({ isInteracting: false, isDeepZoom: true });
    expect(result.current.forceInteractiveF32).toBe(false);
  });

  it('re-runs selectSettledTargetOnce when switching fractalType while settled with an active tierId', () => {
    const { result, rerender } = renderHook(
      ({ fractal, isInteracting }) =>
        usePerformanceAdaptation(fractal, isInteracting, {
          minInteractiveScale: 1.0 / 1.5,
          minSettledScale: 1.0 / 2.25,
          tierId: 'desktop-high',
          interactiveTargetMs: 1000 / 45,
          sliceBudgetMs: 28,
          maxTileCount: 4,
          defaultSettledSamples: 16,
          allowInteractiveF32Fallback: false,
          isDeepZoom: false,
        }),
      { initialProps: { fractal: 0, isInteracting: false } }
    );

    const cfg0 = FRACTAL_CONFIGS['0'];
    expect(result.current.settledIterations).toBe(cfg0.maxSettledIterations);
    expect(result.current.settledEpsilon).toBe(cfg0.minSettledEpsilon);

    // Switch directly to fractal 4 (Mandelbox) while settled
    rerender({ fractal: 4, isInteracting: false });
    const cfg4 = FRACTAL_CONFIGS['4'];
    expect(result.current.settledIterations).toBe(cfg4.maxSettledIterations);
    expect(result.current.settledEpsilon).toBe(cfg4.minSettledEpsilon);
    expect(result.current.settledTileCount).toBe(1);

    // Manual override on fractal 4 must remain protected when switching back and forth
    act(() => {
      result.current.overrideKnobs({ settledIterations: 55 });
    });
    rerender({ fractal: 0, isInteracting: false });
    rerender({ fractal: 4, isInteracting: false });
    expect(result.current.settledIterations).toBe(55);
  });

  it('supports K up to 32 with pre-seeded sliceMeta.tileCount sync and disallows forceInteractiveF32 at zoom >= MAX_F32_FALLBACK_ZOOM (10000x)', () => {
    expect(MAX_F32_FALLBACK_ZOOM).toBe(10_000);
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    let now = 3000;
    const { result, rerender } = renderHook(
      ({ isInteracting, zoom }) =>
        usePerformanceAdaptation(fractalType, isInteracting, {
          minInteractiveScale: 0.35,
          minSettledScale: 1.0 / 2.25,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 32,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: true,
          zoom,
        }),
      { initialProps: { isInteracting: true, zoom: 2_800 } }
    );

    // Below 3,600x, exhausting Tiers 1-4 activates forceInteractiveF32; crossing >= 3,600x clears & blocks it
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(true);

    rerender({ isInteracting: true, zoom: MAX_F32_FALLBACK_ZOOM });
    expect(result.current.forceInteractiveF32).toBe(false);
    for (let i = 0; i < 15; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(false);

    // Settled slice pre-seeded at K=8 splits to K=16 and then K=32 when slow
    rerender({ isInteracting: false, zoom: 40_000 });
    now += 40;
    act(() => {
      result.current.onFrameTime(0.04, now, { mode: 'settled-slice', tileCount: 8 });
    });
    expect(result.current.settledTileCount).toBe(16);
    now += 40;
    act(() => {
      result.current.onFrameTime(0.04, now, { mode: 'settled-slice', tileCount: 16 });
    });
    expect(result.current.settledTileCount).toBe(32);
    // Settled target is tier-deterministic (minSettledEpsilon + mobile-high mid-iter) independent of interactive degradation, and pre-seeds K=4
    const expectedMidIter = Math.min(
      config.maxSettledIterations,
      Math.round((config.defaultSettledIterations + config.maxSettledIterations) * 0.5)
    );
    expect(result.current.settledIterations).toBe(expectedMidIter);
    expect(result.current.settledEpsilon).toBe(config.minSettledEpsilon);
  });

  it('prevents Julia Set settled carryover lock after deep degradation, keeps settled fidelity path-independent across all 6 fractals, and clamps lag floors to config bounds', () => {
    const juliaCfg = FRACTAL_CONFIGS['2'];
    expect(juliaCfg.minInteractiveIterations).toBe(96);
    expect(juliaCfg.defaultInteractiveIterations).toBe(152);
    expect(juliaCfg.minSettledIterations).toBe(148);
    expect(juliaCfg.defaultSettledIterations).toBe(152);
    const expectedJuliaMid = Math.min(
      juliaCfg.maxSettledIterations,
      Math.round((juliaCfg.defaultSettledIterations + juliaCfg.maxSettledIterations) * 0.5)
    );

    let now = 5_000;
    const { result, rerender } = renderHook(
      ({ isInteracting, maxTileCount }) =>
        usePerformanceAdaptation(2, isInteracting, {
          minInteractiveScale: 0.5,
          minSettledScale: 0.5,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: false,
        }),
      { initialProps: { isInteracting: true, maxTileCount: 16 } }
    );

    // Exhaust all 4 interactive tiers on Julia down to minInteractiveIterations (96), minInteractiveSteps (56), maxInteractiveEpsilon (0.0011)
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveIterations).toBe(96);
    expect(result.current.interactiveSteps).toBe(56);
    expect(result.current.interactiveEpsilon).toBeCloseTo(0.0011, 9);

    // Release into settled-slice mode: settled fidelity stays tier-deterministic while pre-seeding K=8 on heavy mobile Julia
    rerender({ isInteracting: false, maxTileCount: 16 });
    expect(result.current.settledIterations).toBe(expectedJuliaMid);
    expect(result.current.settledEpsilon).toBe(juliaCfg.minSettledEpsilon);
    expect(result.current.settledTileCount).toBe(8);

    // Pre-seeded tile count respects smaller maxTileCount (e.g. 2) without lowering settled fidelity
    rerender({ isInteracting: true, maxTileCount: 2 });
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    rerender({ isInteracting: false, maxTileCount: 2 });
    expect(result.current.settledIterations).toBe(expectedJuliaMid);
    expect(result.current.settledEpsilon).toBe(juliaCfg.minSettledEpsilon);
    expect(result.current.settledTileCount).toBe(2);

    // Path-independence across all 6 fractals and mobile-high / desktop-high tiers:
    // Explored-after-DRS arrival matches cold-mount settledIterations and settledEpsilon identically
    for (const tierId of ['mobile-high', 'desktop-high'] as const) {
      for (const fType of [0, 1, 2, 3, 4, 5]) {
        const cfg = FRACTAL_CONFIGS[String(fType)];
        const opts = {
          minInteractiveScale: 0.35,
          minSettledScale: 0.5,
          tierId,
          interactiveTargetMs: tierId === 'desktop-high' ? 1000 / 45 : 1000 / 30,
          sliceBudgetMs: tierId === 'desktop-high' ? 28 : 24,
          maxTileCount: 16,
          defaultSettledSamples: tierId === 'desktop-high' ? 16 : 10,
        };
        const cold = renderHook(() => usePerformanceAdaptation(fType, false, opts));
        const explored = renderHook(
          ({ interacting }) => usePerformanceAdaptation(fType, interacting, opts),
          { initialProps: { interacting: true } }
        );
        for (let i = 0; i < 45; i++) {
          now += 100;
          act(() => {
            explored.result.current.onFrameTime(0.25, now, { mode: 'interactive' });
          });
        }
        explored.rerender({ interacting: false });
        expect(explored.result.current.settledIterations).toBe(cold.result.current.settledIterations);
        expect(explored.result.current.settledEpsilon).toBe(cold.result.current.settledEpsilon);
        expect(explored.result.current.settledTileCount).toBeGreaterThanOrEqual(4);
        cold.unmount();
        explored.unmount();
        expect(cfg).toBeDefined();
      }
    }

    // Moderate 120ms early Sample 0 slices (< 160ms severeSliceFloorSec) on minSettledScale=1.0 must NOT degrade settled fidelity,
    // and emergency 250ms degradation floors at config.minSettledIterations (148), never state.interactiveIterations (144)
    const minScaleHook = renderHook(
      ({ interacting }) =>
        usePerformanceAdaptation(2, interacting, {
          minInteractiveScale: 0.35,
          minSettledScale: 1.0,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 32,
          defaultSettledSamples: 2,
          isDeepZoom: true,
        }),
      { initialProps: { interacting: true } }
    );
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        minScaleHook.result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(minScaleHook.result.current.interactiveIterations).toBe(96);
    minScaleHook.rerender({ interacting: false });
    for (let i = 0; i < 2; i++) {
      now += 120;
      act(() => {
        minScaleHook.result.current.onFrameTime(0.12, now, {
          mode: 'settled-slice',
          tileCount: 32,
          sampleIndex: 0,
          tileIndex: i,
        });
      });
    }
    expect(minScaleHook.result.current.settledIterations).toBe(expectedJuliaMid);
    expect(minScaleHook.result.current.settledEpsilon).toBe(juliaCfg.minSettledEpsilon);

    for (let i = 0; i < 12; i++) {
      now += 250;
      act(() => {
        minScaleHook.result.current.onFrameTime(0.25, now, {
          mode: 'settled-slice',
          tileCount: 32,
          sampleIndex: 0,
          tileIndex: i % 4,
        });
      });
    }
    expect(minScaleHook.result.current.settledIterations).toBeGreaterThanOrEqual(juliaCfg.minSettledIterations);
    minScaleHook.unmount();
  });

  it('clamps overrideKnobs, sheds bonus epsilon before DPR, resets tiles, and enforces f32 cooldown anti-sawtooth', () => {
    const config = FRACTAL_CONFIGS['0'];
    let now = 1000;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(0, true, {
        minInteractiveScale: 0.5,
        minSettledScale: 0.5,
        tierId: 'mobile-high',
        allowInteractiveF32Fallback: true,
        isDeepZoom: true,
        zoom: 2_800,
      })
    );

    // Clamps overrideKnobs and ignores non-finite values
    act(() => {
      result.current.overrideKnobs({
        settledSteps: 9999,
        settledIterations: NaN,
        interactiveResolutionScale: 0.1,
        interactiveEpsilon: config.minInteractiveEpsilon,
      });
    });
    expect(result.current.settledSteps).toBe(800);
    expect(result.current.interactiveResolutionScale).toBe(0.5);

    // Tier 0 releases sub-pixel bonus epsilon back toward default first on moderate lag
    act(() => {
      result.current.overrideKnobs({
        interactiveResolutionScale: 1.0,
        interactiveEpsilon: config.minInteractiveEpsilon,
      });
    });
    for (let i = 0; i < 6; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.055, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveEpsilon).toBeGreaterThan(config.minInteractiveEpsilon);
    expect(result.current.interactiveResolutionScale).toBe(1.0);

    // Single >350ms frame after mild 55ms frames must NOT prematurely trip forceInteractiveF32;
    // a second consecutive >350ms frame trips TDR fast-path and holds cooldown (< 3s)
    now += 100;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(false);
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(true);
    for (let i = 0; i < 12; i++) {
      now += 100; // < 3000ms total elapsed since trip
      act(() => {
        result.current.onFrameTime(0.005, now, { mode: 'interactive' });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(true);

    // resetSettledTiles restores K = 1
    act(() => {
      result.current.resetSettledTiles();
    });
    expect(result.current.settledTileCount).toBe(1);
  });

  it('ignores isolated >500ms OS stalls, prevents 0.25x DPR limit-cycle thrashing, releases f32 inside deadband, clears f32 on fractal switch, and degrades settledSteps on 1x lag', () => {
    const config = FRACTAL_CONFIGS['0'];
    let now = 5000;
    const { result, rerender } = renderHook(
      ({ fractal, isInteracting }) =>
        usePerformanceAdaptation(fractal, isInteracting, {
          minInteractiveScale: 0.5,
          minSettledScale: 1.0,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 8,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: true,
          zoom: 2_800,
        }),
      { initialProps: { fractal: 0, isInteracting: true } }
    );

    // Warm up with healthy 60fps frames, then inject a single isolated 1.0s wall-clock stall
    for (let i = 0; i < 15; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(1 / 60, now, { mode: 'interactive' });
      });
    }
    now += 1000;
    act(() => {
      result.current.onFrameTime(1.0, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(false);
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);

    // Non-finite `now` is ignored safely without poisoning lastUpdateRef
    act(() => {
      expect(result.current.onFrameTime(0.05, Number.NaN, { mode: 'interactive' })).toBe('waiting');
    });

    // Limit-cycle test: GPU takes 42ms @ 1.0x DPR and 23.6ms @ 0.75x DPR (between deadband bounds)
    let scaleDrops = 0;
    let scaleRises = 0;
    let prevScale = result.current.interactiveResolutionScale;
    for (let i = 0; i < 60; i++) {
      now += 100;
      const simulatedDelta = result.current.interactiveResolutionScale >= 0.999 ? 0.042 : 0.0236;
      act(() => {
        result.current.onFrameTime(simulatedDelta, now, { mode: 'interactive' });
      });
      if (result.current.interactiveResolutionScale < prevScale - 1e-6) scaleDrops++;
      if (result.current.interactiveResolutionScale > prevScale + 1e-6) scaleRises++;
      prevScale = result.current.interactiveResolutionScale;
    }
    expect(scaleDrops).toBeGreaterThanOrEqual(1);
    expect(scaleRises).toBe(0);
    expect(result.current.interactiveResolutionScale).toBeLessThan(1.0);

    // Once scene lightens below headroom (12ms) past 2s cooldown, resolution scale recovers cleanly
    now += 2500;
    for (let i = 0; i < 30; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.012, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBe(1.0);

    // Complete >= 4s sustained healthy recovery at 1.0x before the independent deadband release test
    now += 4000;

    // Deadband release test: trip forceInteractiveF32 via 2 consecutive >350ms frames, recover to 100%,
    // then run steady 33ms frames (inside ±15% deadband) past the 3s cooldown -> must release forceInteractiveF32!
    now += 100;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(true);

    // Recover knobs to 100% (across 0.50 -> 0.625 -> 0.75 -> 1.00) past the 2s DPR hold while still inside the 3s f32 cooldown
    for (let i = 0; i < 30; i++) {
      now += 20; // 600ms total: decays EMA fast to ~6ms
      act(() => {
        result.current.onFrameTime(0.005, now, { mode: 'interactive' });
      });
    }
    now += 1410; // t = 2010ms (just past 2s DPR hold, leaving ~990ms inside 3s f32 cooldown)
    for (let i = 0; i < 13; i++) {
      now += 68; // +884ms -> t = 2894ms < 3000ms: clears both 400ms step cooldowns cleanly to 1.0
      act(() => {
        result.current.onFrameTime(0.005, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.forceInteractiveF32).toBe(true);

    // Pull smoothedDelta cleanly INTO the ±15% deadband (33.3ms) BEFORE the 3s f32 cooldown expires (t < 3000ms)
    for (let i = 0; i < 25; i++) {
      now += 4; // +100ms -> t = 2994ms < 3000ms; lagging relative uses window=10 -> EMA reaches ~31.3ms
      act(() => {
        result.current.onFrameTime(1 / 30, now, { mode: 'interactive' });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(true);

    // Now expire the 3s cooldown and send a single exact-target frame strictly inside the ±15% deadband
    now += 200; // t = 3125ms > 3000ms
    act(() => {
      result.current.onFrameTime(1 / 30, now, { mode: 'interactive' });
    });
    expect(Math.abs(result.current.smoothedDelta - 1 / 30)).toBeLessThan((1 / 30) * 0.15);
    expect(result.current.forceInteractiveF32).toBe(false);

    // Re-trip forceInteractiveF32 on fractal 0, switch to fractal 1 while still interacting, then back to 0 -> must be cleared!
    now += 100;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive' });
    });
    expect(result.current.forceInteractiveF32).toBe(true);
    rerender({ fractal: 1, isInteracting: true });
    rerender({ fractal: 0, isInteracting: true });
    expect(result.current.forceInteractiveF32).toBe(false);

    // Settled-slice severe lag on 1x display (minSettledScale = 1.0) degrades settledSteps once at maxTileCount
    rerender({ fractal: 0, isInteracting: false });
    const initialSettledSteps = result.current.settledSteps;
    for (let i = 0; i < 20; i++) {
      now += 200;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 8 });
      });
    }
    expect(result.current.settledSteps).toBeLessThan(initialSettledSteps);
  });

  it('recovers Tier 1 DPR on 60Hz displays (desktop-high & <0.75x) with 2s->4s->8s backoff and sustained-recovery reset', () => {
    let now = 10_000;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(0, true, {
        minInteractiveScale: 0.5,
        minSettledScale: 0.5,
        tierId: 'desktop-high',
        interactiveTargetMs: 1000 / 45,
        sliceBudgetMs: 28,
        maxTileCount: 8,
        defaultSettledSamples: 16,
      })
    );

    const pushDuration = (durationMs: number, delta: number) => {
      const stepMs = delta * 1000;
      const end = now + durationMs;
      while (now < end) {
        now += stepMs;
        act(() => {
          result.current.onFrameTime(delta, now, { mode: 'interactive' });
        });
      }
    };

    const degradeToFloor = () => {
      for (let i = 0; i < 40 && result.current.interactiveResolutionScale > 0.5 + 1e-6; i++) {
        now += 45;
        act(() => {
          result.current.onFrameTime(0.045, now, { mode: 'interactive' });
        });
      }
      expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    };

    // Drop #1 (streak 0 -> exact 2s hold)
    degradeToFloor();
    pushDuration(1800, 0.0168); // +1.8s (< 2s)
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    pushDuration(500, 0.0168); // +2.3s (> 2s)
    expect(result.current.interactiveResolutionScale).toBeGreaterThan(0.5);

    // Immediate Drop #2 within 4s of step-up -> streak 1 -> exact 4s hold
    degradeToFloor();
    pushDuration(3700, 0.0168); // +3.7s (> 2s, < 4s)
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    pushDuration(600, 0.0168); // +4.3s (> 4s)
    expect(result.current.interactiveResolutionScale).toBeGreaterThan(0.5);

    // Immediate Drop #3 within 4s of step-up -> streak 2 -> exact 8s hold
    degradeToFloor();
    pushDuration(7700, 0.0168); // +7.7s (> 4s, < 8s)
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    pushDuration(2500, 0.0168); // +10.2s (> 8s) -> recovers all the way to 1.0 on 60Hz
    expect(result.current.interactiveResolutionScale).toBe(1.0);

    // Sustained 60Hz recovery (>= 4s at 1.0) resets backoff streak back to 2s
    pushDuration(4500, 0.0168);
    degradeToFloor();
    pushDuration(1800, 0.0168); // +1.8s (< 2s)
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    pushDuration(500, 0.0168); // +2.3s (> 2s, < 4s) -> back to 2s hold!
    expect(result.current.interactiveResolutionScale).toBeGreaterThan(0.5);
  });

  it('recovers from <0.75x scale and releases forceInteractiveF32 at 60Hz (delta = 0.0168)', () => {
    const config = FRACTAL_CONFIGS['0'];
    let now = 20_000;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(0, true, {
        minInteractiveScale: 0.35,
        minSettledScale: 0.5,
        tierId: 'mobile-high',
        interactiveTargetMs: 1000 / 30,
        sliceBudgetMs: 24,
        maxTileCount: 16,
        defaultSettledSamples: 10,
        allowInteractiveF32Fallback: true,
        isDeepZoom: true,
        zoom: 2_800,
      })
    );

    // Exhaust Tiers 1-4 down to 0.35 (< 0.75) and trip forceInteractiveF32
    for (let i = 0; i < 50; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.35, 6);
    expect(result.current.forceInteractiveF32).toBe(true);

    // Steady 60Hz (16.8ms) frames must cross the 0.75 boundary, reach 1.0, and release forceInteractiveF32
    for (let i = 0; i < 80; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.0168, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.interactiveIterations).toBe(config.defaultInteractiveIterations);
    expect(result.current.forceInteractiveF32).toBe(false);
  });

  it('resetKnobs restores defaults, clears manualSettledOverride and f32 fallback, re-runs settled selection, and resumes auto-adaptation', () => {
    const config = FRACTAL_CONFIGS['0'];
    let now = 30_000;
    const { result, rerender } = renderHook(
      ({ isInteracting }) =>
        usePerformanceAdaptation(0, isInteracting, {
          minInteractiveScale: 0.5,
          minSettledScale: 0.5,
          tierId: 'desktop-high',
          interactiveTargetMs: 1000 / 45,
          sliceBudgetMs: 28,
          maxTileCount: 4,
          defaultSettledSamples: 16,
          allowInteractiveF32Fallback: true,
          isDeepZoom: true,
          zoom: 2_800,
        }),
      { initialProps: { isInteracting: false } }
    );

    // Manual override locks settled knobs against automatic lag degradation
    act(() => {
      result.current.overrideKnobs({
        settledSteps: 42,
        settledIterations: 15,
        settledResolutionScale: 0.6,
        interactiveResolutionScale: 0.5,
      });
    });
    expect(result.current.settledSteps).toBe(42);
    expect(result.current.settledResolutionScale).toBe(0.6);

    for (let i = 0; i < 10; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 4 });
      });
    }
    expect(result.current.settledSteps).toBe(42);
    expect(result.current.settledResolutionScale).toBe(0.6);
    expect(result.current.settledTileCount).toBe(4);

    // resetKnobs clears manualSettledOverride, resets tiles/defaults, and re-runs selectSettledTargetOnce
    act(() => {
      result.current.resetKnobs();
    });
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.interactiveEpsilon).toBe(config.defaultInteractiveEpsilon);
    expect(result.current.interactiveIterations).toBe(config.defaultInteractiveIterations);
    expect(result.current.settledResolutionScale).toBe(1.0);
    expect(result.current.settledSteps).toBe(config.settledSteps);
    expect(result.current.settledIterations).toBe(config.maxSettledIterations);
    expect(result.current.settledEpsilon).toBe(config.minSettledEpsilon);
    expect(result.current.settledTileCount).toBe(1);
    expect(result.current.forceInteractiveF32).toBe(false);

    // Auto-adaptation resumes immediately in settled mode without requiring an interaction toggle
    for (let i = 0; i < 12; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 4 });
      });
    }
    expect(result.current.settledResolutionScale).toBeLessThan(1.0);

    // While interacting, resetKnobs clears forceInteractiveF32 and restores factory FRACTAL_CONFIGS defaults
    rerender({ isInteracting: true });
    for (let i = 0; i < 45; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(true);
    expect(result.current.interactiveResolutionScale).toBeLessThan(1.0);

    act(() => {
      result.current.resetKnobs();
    });
    expect(result.current.forceInteractiveF32).toBe(false);
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    expect(result.current.interactiveSteps).toBe(config.interactiveSteps);
    expect(result.current.settledIterations).toBe(config.defaultSettledIterations);
    expect(result.current.settledEpsilon).toBe(config.defaultSettledEpsilon);
  });

  it('ignores moderate <100ms early lag and 250ms mid-sample lag at maxTileCount, while degrading on early Sample 0 lag or catastrophic >600ms lag and resetting EMA', () => {
    const config = FRACTAL_CONFIGS['2'];
    let now = 5_000;
    const { result } = renderHook(() =>
      usePerformanceAdaptation(2, false, {
        minInteractiveScale: 0.35,
        minSettledScale: 0.5,
        tierId: 'mobile-high',
        interactiveTargetMs: 1000 / 30,
        sliceBudgetMs: 24,
        maxTileCount: 32,
        defaultSettledSamples: 10,
      })
    );

    const initialScale = result.current.settledResolutionScale;
    const initialEps = result.current.settledEpsilon;
    const initialIter = result.current.settledIterations;
    const initialSteps = result.current.settledSteps;

    // 1. Moderate ~85ms slices (< 100ms floor) at maxTileCount=32 must NOT degrade quality or restart accumulation
    for (let i = 0; i < 12; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.085, now, { mode: 'settled-slice', tileCount: 32, sampleIndex: 0, tileIndex: 0 });
      });
    }
    expect(result.current.settledResolutionScale).toBe(initialScale);
    expect(result.current.settledEpsilon).toBe(initialEps);
    expect(result.current.settledIterations).toBe(initialIter);
    expect(result.current.settledSteps).toBe(initialSteps);

    // 2. Mid-sample (tileIndex >= 4) 250ms slices (< 600ms catastrophic floor) must NOT restart partial accumulation
    for (let i = 0; i < 4; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 32, sampleIndex: 0, tileIndex: 12 });
      });
    }
    expect(result.current.settledResolutionScale).toBe(initialScale);
    expect(result.current.settledEpsilon).toBe(initialEps);
    expect(result.current.settledIterations).toBe(initialIter);
    expect(result.current.settledSteps).toBe(initialSteps);

    // 3. Early Sample 0 (< 4) 250ms lag triggers degradation once AND resets smoothedDelta back to sliceBudgetMs / 1000 (0.024)
    now += 100;
    act(() => {
      result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 32, sampleIndex: 0, tileIndex: 0 });
    });
    const afterEarlyScale = result.current.settledResolutionScale;
    expect(afterEarlyScale).toBeLessThan(initialScale);
    expect(result.current.smoothedDelta).toBeCloseTo(0.024, 6);
    expect(result.current.settledTileCount).toBe(32);
    expect(result.current.settledSteps).toBe(config.settledSteps);

    // 4. Catastrophic >600ms single-slice stall even at tileIndex >= 4 still triggers TDR-protective degradation
    for (let i = 0; i < 2; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.65, now, { mode: 'settled-slice', tileCount: 32, sampleIndex: 0, tileIndex: 12 });
      });
    }
    expect(result.current.settledResolutionScale).toBeLessThan(afterEarlyScale);
    expect(result.current.smoothedDelta).toBeCloseTo(0.024, 6);
  });

  it('protects drag-start EMA warmup, snaps Tier-0 bonus epsilon & quantized DPR, preserves backoff across short release, retains f32 on smoothing tail, remembers K, and degrades post-maxTile on Sample >= 1', () => {
    const cfg0 = FRACTAL_CONFIGS['0'];
    let now = 50_000;

    // 1. Interaction entry resets rate limiter and requires >= 3 samples before shedding DPR (single 180ms drag-start hitch ignored)
    const { result, rerender } = renderHook(
      ({ fractal, isInteracting, isDeepZoom }) =>
        usePerformanceAdaptation(fractal, isInteracting, {
          minInteractiveScale: 0.5,
          minSettledScale: 0.5,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 16,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom,
          zoom: isDeepZoom ? 2_800 : 1.2,
        }),
      { initialProps: { fractal: 0, isInteracting: false, isDeepZoom: false } }
    );

    rerender({ fractal: 0, isInteracting: true, isDeepZoom: false });
    now += 200;
    act(() => {
      result.current.onFrameTime(0.18, now, { mode: 'interactive', isMoving: true });
    });
    expect(result.current.interactiveResolutionScale).toBe(1.0);
    now += 16;
    act(() => {
      result.current.onFrameTime(0.016, now, { mode: 'interactive', isMoving: true });
    });
    expect(result.current.interactiveResolutionScale).toBe(1.0);

    // 2. Heavy lag (multiplier > 1.35, e.g. 85ms Fly hold) releases Tier-0 bonus epsilon in 1 step and snaps quantized DPR without dead-zone
    act(() => {
      result.current.overrideKnobs({
        interactiveResolutionScale: 1.0,
        interactiveEpsilon: cfg0.minInteractiveEpsilon,
        interactiveSteps: cfg0.interactiveSteps,
      });
    });
    for (let i = 0; i < 4; i++) {
      now += 85;
      act(() => {
        result.current.onFrameTime(0.085, now, { mode: 'interactive', isMoving: true });
      });
    }
    expect(result.current.interactiveEpsilon).toBeGreaterThanOrEqual(cfg0.defaultInteractiveEpsilon);
    expect(result.current.interactiveResolutionScale).toBeLessThanOrEqual(0.75);

    // Next heavy tick snaps cleanly to 0.50 floor and spills into Tier 2 interactiveSteps without stalling in a dead-zone
    for (let i = 0; i < 3; i++) {
      now += 110;
      act(() => {
        result.current.onFrameTime(0.11, now, { mode: 'interactive', isMoving: true });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    expect(result.current.interactiveSteps).toBeLessThan(cfg0.interactiveSteps);

    // 3. Short release gap (< 2s) preserves dprStepUpHoldUntil so multi-stroke drags do not thrash DPR back up
    rerender({ fractal: 0, isInteracting: false, isDeepZoom: false });
    act(() => {
      result.current.onFrameTime(0.016, now + 50, { mode: 'interactive', isMoving: false });
    });
    // Settled entry after mild/deep interactive pressure pre-seeds K >= 4
    expect(result.current.settledTileCount).toBe(4);

    // Re-enter interaction 400ms later with fast 10ms frames -> DPR remains held at 0.5 until 2s hold expires!
    rerender({ fractal: 0, isInteracting: true, isDeepZoom: false });
    for (let i = 0; i < 8; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.01, now, { mode: 'interactive', isMoving: true });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);

    // 4. forceInteractiveF32 stays active across post-release smoothing tail (isMoving: true) and clears when isMoving becomes false
    rerender({ fractal: 0, isInteracting: true, isDeepZoom: true });
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive', isMoving: true });
    });
    now += 400;
    act(() => {
      result.current.onFrameTime(0.4, now, { mode: 'interactive', isMoving: true });
    });
    expect(result.current.forceInteractiveF32).toBe(true);

    // User releases pointer while camera smoothing tail is still active
    rerender({ fractal: 0, isInteracting: false, isDeepZoom: true });
    expect(result.current.forceInteractiveF32).toBe(true);

    // Smoothing-tail interactive frames keep adapting without snapping back to df64
    now += 100;
    act(() => {
      result.current.onFrameTime(0.08, now, { mode: 'interactive', isMoving: true });
    });
    expect(result.current.forceInteractiveF32).toBe(true);

    // Once smoothing finishes (isMoving: false), forceInteractiveF32 clears cleanly
    now += 100;
    act(() => {
      result.current.onFrameTime(0.016, now, { mode: 'interactive', isMoving: false });
    });
    expect(result.current.forceInteractiveF32).toBe(false);

    // 5. Heavy f32 fractal (Mandelbox = 4) pre-seeds K >= 8 on mobile-high, remembers escalated K=16 across settles,
    // and allows applySettledLagDegradation on the first 4 tiles after reaching maxTileCount even at sampleIndex = 1!
    rerender({ fractal: 4, isInteracting: false, isDeepZoom: false });
    expect(result.current.settledTileCount).toBe(8);

    // Escalate K: 4 -> 16 on Sample 1 (sampleIndex = 1)
    now += 100;
    act(() => {
      result.current.onFrameTime(0.09, now, { mode: 'settled-slice', tileCount: 4, sampleIndex: 1, tileIndex: 2 });
    });
    expect(result.current.settledTileCount).toBe(16);

    // Sustained lag within the first 4 tiles after reaching maxTileCount (16) on Sample 1 (tileIndex = 8, 9) MUST trigger settled lag degradation!
    const preLagSettledScale = result.current.settledResolutionScale;
    for (let i = 0; i < 2; i++) {
      now += 250;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'settled-slice', tileCount: 16, sampleIndex: 1, tileIndex: 8 + i });
      });
    }
    expect(result.current.settledResolutionScale).toBeLessThan(preLagSettledScale);

    // Interact briefly and release -> remembered lastSettledTileCount (16) is preserved (no K=1 amnesia!)
    rerender({ fractal: 4, isInteracting: true, isDeepZoom: false });
    rerender({ fractal: 4, isInteracting: false, isDeepZoom: false });
    expect(result.current.settledTileCount).toBe(16);

    // Fast completed settle gently halves remembered K (16 -> 8 on next settle)
    for (let i = 0; i < 4; i++) {
      now += 20;
      act(() => {
        result.current.onFrameTime(0.006, now, {
          mode: 'settled-slice',
          tileCount: 16,
          sampleIndex: 1,
          tileIndex: 12 + i,
          completedAccumulation: i === 3,
        });
      });
    }
    rerender({ fractal: 4, isInteracting: true, isDeepZoom: false });
    rerender({ fractal: 4, isInteracting: false, isDeepZoom: false });
    expect(result.current.settledTileCount).toBe(8);

    // resetSettledTiles resets both active and remembered K back to 1
    act(() => {
      result.current.resetSettledTiles();
    });
    expect(result.current.settledTileCount).toBe(1);
  });

  it('pre-engages sticky forceInteractiveF32 across consecutive deep-zoom drags and degrades df64 settledSteps below WGSL cap', () => {
    let now = 80_000;
    const { result, rerender } = renderHook(
      ({ isInteracting, zoom }) =>
        usePerformanceAdaptation(0, isInteracting, {
          minInteractiveScale: 0.35,
          minSettledScale: 1.0,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 32,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: true,
          zoom,
          precisionDemand: zoom,
        }),
      { initialProps: { isInteracting: true, zoom: 3_500 } }
    );

    // Drag 1: severe 280ms df64 lag cascades rapidly and trips forceInteractiveF32 (also sets 15s f32StickyUntil)
    for (let i = 0; i < 6; i++) {
      now += 280;
      act(() => {
        result.current.onFrameTime(0.28, now, { mode: 'interactive', isMoving: true });
      });
    }
    expect(result.current.forceInteractiveF32).toBe(true);

    // Release -> smoothing finishes -> forceInteractiveF32 clears for settled df64
    rerender({ isInteracting: false, zoom: 3_500 });
    now += 100;
    act(() => {
      result.current.onFrameTime(0.016, now, { mode: 'interactive', isMoving: false });
    });
    expect(result.current.forceInteractiveF32).toBe(false);

    // Settled df64 severe lag on 1x display (minSettledScale=1.0) at maxTileCount=32 degrades
    // settledSteps below the 180 WGSL df64 cap (not wasted shrinking 800 -> 640 above the cap)
    for (let i = 0; i < 4; i++) {
      now += 250;
      act(() => {
        result.current.onFrameTime(0.25, now, {
          mode: 'settled-slice',
          tileCount: 32,
          sampleIndex: 0,
          tileIndex: i,
        });
      });
    }
    expect(result.current.settledSteps).toBeLessThan(180);

    // Drag 2 within 15s sticky window: forceInteractiveF32 pre-engages IMMEDIATELY on drag entry (zero 300ms pause frames!)
    now += 1_000;
    rerender({ isInteracting: true, zoom: 3_500 });
    expect(result.current.forceInteractiveF32).toBe(true);

    // Crossing >= MAX_F32_FALLBACK_ZOOM (10_000x) immediately clears forceInteractiveF32 and sticky memory
    rerender({ isInteracting: true, zoom: MAX_F32_FALLBACK_ZOOM });
    expect(result.current.forceInteractiveF32).toBe(false);
    rerender({ isInteracting: false, zoom: 3_500 });
    rerender({ isInteracting: true, zoom: 3_500 });
    expect(result.current.forceInteractiveF32).toBe(false);
  });

  it('threads df64Kernel through usePerformanceAdaptation to unlock SPLIT step floor and block Julia F32 fallback', () => {
    let now = 30_000;
    const { result, rerender } = renderHook(
      ({ fractalType, df64Kernel, zoom }: { fractalType: number; df64Kernel: 'split' | 'fma'; zoom: number }) =>
        usePerformanceAdaptation(fractalType, true, {
          minInteractiveScale: 0.1875 / 0.75,
          minSettledScale: 1 / 1.25,
          maxInteractiveDpr: 0.75,
          tierId: 'mobile-high',
          interactiveTargetMs: 1000 / 30,
          sliceBudgetMs: 24,
          maxTileCount: 32,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
          isDeepZoom: true,
          df64Kernel,
          zoom,
          precisionDemand: zoom,
        }),
      { initialProps: { fractalType: 4, df64Kernel: 'split', zoom: 31_164 } },
    );

    for (let i = 0; i < 40; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveSteps).toBe(42);
    expect(result.current.forceInteractiveF32).toBe(true);

    // Switching to Julia (id=2) clears forceInteractiveF32 immediately and never re-trips under SPLIT lag
    rerender({ fractalType: 2, df64Kernel: 'split', zoom: 34_106 });
    expect(result.current.forceInteractiveF32).toBe(false);
    for (let i = 0; i < 40; i++) {
      now += 100;
      act(() => {
        result.current.onFrameTime(0.25, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveSteps).toBe(42);
    expect(result.current.forceInteractiveF32).toBe(false);
  });

  it('clears DPR backoff on >=4x zoom-out within the same precision regime and stabilizes snapshot refs', () => {
    let now = 20_000;
    const { result, rerender } = renderHook(
      ({ zoom }) =>
        usePerformanceAdaptation(0, true, {
          minInteractiveScale: 0.5,
          minSettledScale: 0.5,
          maxInteractiveDpr: 1.0,
          tierId: 'desktop-high',
          interactiveTargetMs: 1000 / 45,
          sliceBudgetMs: 28,
          maxTileCount: 8,
          defaultSettledSamples: 16,
          isDeepZoom: false,
          zoom,
          precisionDemand: zoom,
        }),
      { initialProps: { zoom: 400 } },
    );

    // Degrade to 0.5x floor -> arms 2s dprStepUpHoldUntil
    for (let i = 0; i < 40 && result.current.interactiveResolutionScale > 0.5 + 1e-6; i++) {
      now += 45;
      act(() => {
        result.current.onFrameTime(0.045, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeCloseTo(0.5, 6);

    // Zoom out >= 4x within f32 (400 -> 50) without flipping isDeepZoom/isInteracting
    rerender({ zoom: 50 });

    // Backoff hold is cleared immediately, so fast frames recover above 0.5 well before 2s
    for (let i = 0; i < 12; i++) {
      now += 70;
      act(() => {
        result.current.onFrameTime(0.01, now, { mode: 'interactive' });
      });
    }
    expect(result.current.interactiveResolutionScale).toBeGreaterThan(0.5);
  });
});
