/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MAX_F32_FALLBACK_ZOOM, usePerformanceAdaptation } from './usePerformanceAdaptation';
import { FRACTAL_CONFIGS } from '../constants/fractals';

describe('usePerformanceAdaptation Hook', () => {
  const fractalType = 0; // Mandelbulb

  beforeEach(() => {
    vi.useFakeTimers();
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

    // Re-trigger via immediate >350ms TDR fast-path and verify release clears forceInteractiveF32
    now += 100;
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

  it('supports K up to 32 with pre-seeded sliceMeta.tileCount sync and disallows forceInteractiveF32 at zoom >= MAX_F32_FALLBACK_ZOOM (3600x)', () => {
    expect(MAX_F32_FALLBACK_ZOOM).toBe(3_600);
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
    expect(result.current.settledIterations).toBe(config.minSettledIterations);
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

    // TDR fast-path trips forceInteractiveF32 and holds cooldown across immediate fast frames (< 3s)
    now += 100;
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
});
