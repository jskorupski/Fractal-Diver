/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import { getFractalDefinition } from '../fractals/catalog';
import { calculateTargetDpr, getDprBounds } from '../utils/dpr';
import { getGpuTierConfig } from '../utils/gpuTier';
import {
  MAX_F32_FALLBACK_ZOOM,
  PerformanceController,
  applySettledLagDegradation,
  createDefaultAdaptationState,
  selectSettledTargetOnce,
} from './performanceController';

describe('PerformanceController (pure engine)', () => {
  it('initializes from catalog perfProfile and delegates settled selection without React', () => {
    const def2 = getFractalDefinition(2); // Julia (heavyF32PreSplit = true)
    const ctrl = new PerformanceController(2, false, {
      tierId: 'mobile-high',
      maxTileCount: 16,
      sliceBudgetMs: 24,
      interactiveTargetMs: 1000 / 30,
    });

    expect(ctrl.syncContext(2, false, {
      tierId: 'mobile-high',
      maxTileCount: 16,
      sliceBudgetMs: 24,
      interactiveTargetMs: 1000 / 30,
    })).toBe(true);

    const snap = ctrl.getSnapshot();
    const expectedMidIter = Math.min(
      def2.perfProfile.quality.maxSettledIterations,
      Math.round(
        (def2.perfProfile.quality.defaultSettledIterations +
          def2.perfProfile.quality.maxSettledIterations) *
          0.5,
      ),
    );
    expect(snap.settledIterations).toBe(expectedMidIter);
    expect(snap.settledEpsilon).toBe(def2.perfProfile.quality.minSettledEpsilon);
    // Julia has heavyF32PreSplit=true -> pre-splits Sample 0 to K=8 on mobile-high and cold-seeds interactiveResolutionScale=0.5
    expect(snap.settledTileCount).toBe(8);
    expect(snap.interactiveResolutionScale).toBeCloseTo(1 / 1.5, 6);
  });

  it('cold-seeds heavy mobile fractals without penalizing Mandelbulb/desktop-high, ignores synthetic first frames, and drops after 2 consecutive slow frames', () => {
    const optsMobile = {
      minInteractiveScale: 0.5,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 16,
    };
    const bulbCtrl = new PerformanceController(0, false, optsMobile);
    bulbCtrl.syncContext(0, false, optsMobile);
    expect(bulbCtrl.getSnapshot().interactiveResolutionScale).toBe(1.0);
    expect(bulbCtrl.getSnapshot().settledTileCount).toBe(1);

    // Switching to Sierpinski on mobile-high cold-seeds 0.5 interactive scale & K=8 Sample 0 pre-split
    bulbCtrl.syncContext(3, true, optsMobile);
    expect(bulbCtrl.getSnapshot(3).interactiveResolutionScale).toBe(0.5);

    const desktopCtrl = new PerformanceController(3, false, {
      minInteractiveScale: 0.5,
      tierId: 'desktop-high',
      interactiveTargetMs: 1000 / 45,
      sliceBudgetMs: 28,
      maxTileCount: 16,
    });
    desktopCtrl.syncContext(3, false, {
      minInteractiveScale: 0.5,
      tierId: 'desktop-high',
      interactiveTargetMs: 1000 / 45,
      sliceBudgetMs: 28,
      maxTileCount: 16,
    });
    expect(desktopCtrl.getSnapshot().interactiveResolutionScale).toBe(1.0);

    // Synthetic Frame-1 1/60 delta must not poison EMA or block 2-frame heavy-lag fast drop
    const fastDropCtrl = new PerformanceController(0, true, optsMobile);
    fastDropCtrl.syncContext(0, true, optsMobile);
    expect(
      fastDropCtrl.onFrameTime(1 / 60, 1000, {
        mode: 'interactive',
        isMoving: true,
        isSyntheticFirstFrame: true,
      }),
    ).toBe('waiting');
    expect(fastDropCtrl.getSnapshot().interactiveResolutionScale).toBe(1.0);

    // Two real consecutive slow frames (> 2x interactive target) drop DPR immediately without waiting for frame 3
    expect(fastDropCtrl.onFrameTime(0.085, 1100, { mode: 'interactive', isMoving: true })).toBe(
      'waiting',
    );
    expect(fastDropCtrl.onFrameTime(0.085, 1200, { mode: 'interactive', isMoving: true })).toBe(
      true,
    );
    expect(fastDropCtrl.getSnapshot().interactiveResolutionScale).toBeLessThan(1.0);
  });

  it('uses catalog perfProfile.heavyF32PreSplit and deepZoomSettledStepCap across all fractals', () => {
    for (const id of [0, 1, 2, 3, 4, 5]) {
      const def = getFractalDefinition(id);
      const state = createDefaultAdaptationState(def.perfProfile.quality);
      const preSplit = selectSettledTargetOnce(state, def.perfProfile, 'mobile-high');
      expect(preSplit).toBe(def.perfProfile.heavyF32PreSplit);

      // Deep-zoom settled lag degradation respects catalog deepZoomSettledStepCap
      state.settledSteps = def.perfProfile.quality.settledSteps;
      const changed = applySettledLagDegradation(
        state,
        def.perfProfile,
        3.0,
        1.0,
        true,
        false,
      );
      expect(changed).toBe(true);
      expect(state.settledSteps).toBeLessThan(def.perfProfile.deepZoomSettledStepCap.base);
      expect(state.settledSteps).toBeGreaterThanOrEqual(
        Math.min(def.perfProfile.deepZoomSettledStepCap.floor, def.perfProfile.quality.interactiveSteps),
      );
    }
  });

  it('executes 4-tier interactive cascade, sticky forceInteractiveF32, and settled-slice K splitting purely in JS', () => {
    const def0 = getFractalDefinition(0);
    const opts = {
      minInteractiveScale: 0.5,
      minSettledScale: 0.5,
      tierId: 'mobile-low' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 22,
      maxTileCount: 8,
      defaultSettledSamples: 6,
      allowInteractiveF32Fallback: true,
      isDeepZoom: true,
      zoom: 2_800,
    };
    const ctrl = new PerformanceController(0, true, opts);
    ctrl.syncContext(0, true, opts);

    let now = 1000;
    for (let i = 0; i < 45; i++) {
      now += 100;
      ctrl.onFrameTime(0.25, now, { mode: 'interactive', isMoving: true });
    }
    const degraded = ctrl.getSnapshot();
    expect(degraded.interactiveResolutionScale).toBeCloseTo(0.5, 6);
    expect(degraded.interactiveSteps).toBe(def0.perfProfile.quality.minInteractiveSteps);
    expect(degraded.interactiveEpsilon).toBeCloseTo(def0.perfProfile.quality.maxInteractiveEpsilon, 9);
    expect(degraded.interactiveIterations).toBe(def0.perfProfile.quality.minInteractiveIterations);
    expect(degraded.forceInteractiveF32).toBe(true);
    expect(ctrl.consumeDirty()).toBe(true);

    // Crossing >= MAX_F32_FALLBACK_ZOOM disables forceInteractiveF32 immediately
    ctrl.syncContext(0, true, { ...opts, zoom: MAX_F32_FALLBACK_ZOOM });
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(false);

    // Finish smoothing tail and transition to settled -> pre-splits K=4, then splits to K=8 on 40ms slice
    ctrl.syncContext(0, false, opts);
    now += 16;
    ctrl.onFrameTime(0.016, now, { mode: 'interactive', isMoving: false });
    expect(ctrl.getSnapshot().settledTileCount).toBe(4);
    now += 40;
    expect(ctrl.onFrameTime(0.04, now, { mode: 'settled-slice' })).toBe(true);
    expect(ctrl.getSnapshot().settledTileCount).toBe(8);
  });

  it('resets knobs, restores factory defaults, and clears manualSettledOverride', () => {
    const def0 = getFractalDefinition(0);
    const ctrl = new PerformanceController(0, false, { tierId: 'desktop-high', maxTileCount: 8 });
    ctrl.syncContext(0, false, { tierId: 'desktop-high', maxTileCount: 8 });

    expect(ctrl.overrideKnobs({ settledSteps: 111, settledIterations: 12 })).toBe(true);
    expect(ctrl.getSnapshot().settledSteps).toBe(111);

    // Manual override blocks settled lag degradation
    ctrl.onFrameTime(0.5, 2000, { mode: 'settled-slice', tileCount: 8 });
    expect(ctrl.getSnapshot().settledSteps).toBe(111);

    expect(ctrl.resetKnobs()).toBe(true);
    expect(ctrl.getSnapshot().settledSteps).toBe(def0.perfProfile.quality.settledSteps);
    expect(ctrl.getSnapshot().settledIterations).toBe(def0.perfProfile.quality.maxSettledIterations);
  });

  it('steps through the 0.375x deep-zoom DPR rung on mobile without skipping directly to 0.25x', () => {
    const def2 = getFractalDefinition(2);
    const opts = {
      minInteractiveScale: 0.25,
      minSettledScale: 0.8,
      maxInteractiveDpr: 1.0,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
      isDeepZoom: true,
      zoom: 250_000,
    };
    const ctrl = new PerformanceController(2, true, opts);
    ctrl.syncContext(2, true, opts);
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.5, 6);

    let now = 2_000;
    // Moderate lag (~42ms vs 33.3ms target) drops cleanly from 0.50 -> 0.375 without jumping to 0.25 or shedding steps
    for (let i = 0; i < 3; i++) {
      now += 100;
      ctrl.onFrameTime(0.042, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.375, 6);
    expect(ctrl.getSnapshot().interactiveSteps).toBe(def2.perfProfile.quality.interactiveSteps);

    // At 0.375x DPR pixel cost scales by (0.375/0.50)^2 = 0.5625x (~23.6ms) -> stays steady at 0.375x inside deadband
    for (let i = 0; i < 4; i++) {
      now += 100;
      ctrl.onFrameTime(0.0236, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.375, 6);

    // Another sustained lag burst drops from 0.375 -> 0.25 cleanly (needs multiple frames after EMA reset on DPR shed)
    for (let i = 0; i < 6; i++) {
      now += 100;
      ctrl.onFrameTime(0.055, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.25, 6);

    // Sustained fast frames past exponential holdoff recover upward smoothly
    now += 4_500;
    for (let i = 0; i < 35; i++) {
      now += 100;
      ctrl.onFrameTime(0.012, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeGreaterThan(0.375);
  });

  it('steps down from 0.50x to the 0.375x interactive DPR floor on mobile-high f32 and mobile-low f32 under frame-time pressure', () => {
    const def2 = getFractalDefinition(2);
    const mobileHighOpts = {
      minInteractiveScale: 0.375 / 1.5, // 0.25
      minSettledScale: 1 / 2.25,
      maxInteractiveDpr: 1.5,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
    };
    const ctrl = new PerformanceController(2, true, mobileHighOpts);
    ctrl.syncContext(2, true, mobileHighOpts);
    // Cold seed remains 0.5 (0.75x DPR) so 0.375x is entered only under frame-time pressure
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.5, 6);

    let now = 2_000;
    // Moderate lag (~45ms vs 33.3ms target) steps cleanly 0.75x (0.5) -> 0.625x (5/12) -> 0.50x (1/3) -> 0.375x (0.25)
    for (let i = 0; i < 3; i++) {
      now += 100;
      ctrl.onFrameTime(0.045, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.625 / 1.5, 6);
    expect(ctrl.getSnapshot().interactiveSteps).toBe(def2.perfProfile.quality.interactiveSteps);

    for (let i = 0; i < 6; i++) {
      now += 100;
      ctrl.onFrameTime(0.045, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(1 / 3, 6);
    expect(ctrl.getSnapshot().interactiveSteps).toBe(def2.perfProfile.quality.interactiveSteps);

    // Sustained ~42ms lag at 0.50x steps cleanly from 0.50x (1/3) -> 0.375x (0.25) without spilling into Tier 2 steps
    for (let i = 0; i < 6; i++) {
      now += 100;
      ctrl.onFrameTime(0.042, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.25, 6);
    expect(ctrl.getSnapshot().interactiveSteps).toBe(def2.perfProfile.quality.interactiveSteps);

    // At 0.375x DPR pixel cost scales by (0.375/0.50)^2 = 0.5625x (~23.6ms) -> stays steady at 0.25 inside deadband
    for (let i = 0; i < 4; i++) {
      now += 100;
      ctrl.onFrameTime(0.0236, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.25, 6);

    // mobile-low (maxInteractiveDpr = 1.25, minInteractiveScale = 0.375 / 1.25 = 0.3) also reaches 0.3 cleanly even if maxInteractiveDpr is omitted
    const mobileLowOpts = {
      minInteractiveScale: 0.375 / 1.25,
      minSettledScale: 1 / 1.75,
      tierId: 'mobile-low' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 22,
      maxTileCount: 32,
    };
    const lowCtrl = new PerformanceController(2, true, mobileLowOpts);
    lowCtrl.syncContext(2, true, mobileLowOpts);
    expect(lowCtrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.5, 6);
    // Step down 0.625x (0.5) -> 0.50x (0.4) -> 0.375x (0.3) across sustained lag past 2-frame drain guards
    for (let i = 0; i < 8; i++) {
      now += 100;
      lowCtrl.onFrameTime(0.06, now, { mode: 'interactive', isMoving: true });
    }
    expect(lowCtrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.3, 6);
  });

  it('ignores alternating gpuProbePending interactive slices without diluting smoothedDelta or resetting stall counters', () => {
    const perfOpts = {
      minInteractiveScale: 0.25,
      minSettledScale: 0.5,
      maxInteractiveDpr: 2,
      tierId: 'desktop-high' as const,
      interactiveTargetMs: 1000 / 45,
      sliceBudgetMs: 28,
      maxTileCount: 8,
    };
    const ctrl = new PerformanceController(0, true, perfOpts);
    ctrl.syncContext(0, true, perfOpts);

    let now = 5_000;
    // Two slow frames degrade interactiveResolutionScale, interleaved with unprobed fast tick
    ctrl.onFrameTime(0.04, now += 70, {
      mode: 'interactive',
      isMoving: true,
      gpuProbePending: false,
    });
    // Alternating unprobed rawDelta while GPU timestamp probe is still resolving
    const resPending = ctrl.onFrameTime(0.004, now += 16, {
      mode: 'interactive',
      isMoving: true,
      gpuProbePending: true,
    });
    expect(resPending).toBe('waiting');

    // Next measured slow frame sees non-diluted EMA + intact consecutiveSlowCount and degrades immediately
    const resSlow2 = ctrl.onFrameTime(0.055, now += 70, {
      mode: 'interactive',
      isMoving: true,
      gpuProbePending: false,
    });
    expect(resSlow2).toBe(true);
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeLessThan(1.0);
  });

  it('decays lastSettledTileCount smoothly on fast Sample 0/1 slices and camera jumps', () => {
    let cameraJumpId = 0;
    const settledOpts = {
      minInteractiveScale: 0.25,
      minSettledScale: 0.5,
      tierId: 'desktop-high' as const,
      interactiveTargetMs: 1000 / 45,
      sliceBudgetMs: 28,
      maxTileCount: 8,
      cameraJumpId,
    };
    const ctrl = new PerformanceController(0, false, settledOpts);
    ctrl.syncContext(0, false, settledOpts);

    let now = 8_000;
    // Push settledTileCount up to 8 via slow slice
    ctrl.onFrameTime(0.24, now += 250, {
      mode: 'settled-slice',
      tileCount: 2,
      sampleIndex: 0,
      tileIndex: 0,
    });
    const peakTiles = ctrl.getSnapshot().settledTileCount;
    expect(peakTiles).toBeGreaterThanOrEqual(4);

    // Fast Sample 0/1 completion slices pull EMA down and decay remembered tile count by 4x on settled re-entry
    for (let i = 0; i < 6; i++) {
      ctrl.onFrameTime(0.002, now += 16, {
        mode: 'settled-slice',
        tileCount: peakTiles,
        sampleIndex: 0,
        tileIndex: peakTiles - 1,
      });
    }
    ctrl.syncContext(0, true, settledOpts);
    ctrl.syncContext(0, false, settledOpts);
    expect(ctrl.getSnapshot().settledTileCount).toBeLessThan(peakTiles);

    // Camera jump resets lastSettledTileCount cleanly across transitions
    cameraJumpId += 1;
    ctrl.syncContext(0, false, { ...settledOpts, cameraJumpId });
    expect(ctrl.getSnapshot().settledTileCount).toBeLessThanOrEqual(peakTiles);
  });

  it('enforces 0.50x waypoint guard and clears UPWARD_DPR_HYSTERESIS when recovering from 0.375x across all fractals and viewports', () => {
    const mobileTier = getGpuTierConfig('mobile-high');
    const scenarios = [
      { label: 'mobile-high phone', w: 412, h: 915, dpr: 3.5 },
      { label: 'mobile-high 1x desktop', w: 1440, h: 900, dpr: 1.0 },
    ] as const;

    for (const { w, h, dpr } of scenarios) {
      const bounds = getDprBounds(w, h, dpr, false, mobileTier.dprBudget);
      expect(bounds.minDpr).toBe(0.375);

      for (const fid of [0, 1, 2, 3, 4, 5]) {
        const opts = {
          minInteractiveScale: bounds.minDpr / bounds.maxDpr,
          minSettledScale: 1 / 2.25,
          maxInteractiveDpr: bounds.maxDpr,
          tierId: mobileTier.id,
          interactiveTargetMs: mobileTier.interactiveTargetMs,
          sliceBudgetMs: mobileTier.sliceBudgetMs,
          maxTileCount: mobileTier.maxTileCount,
        };
        const ctrl = new PerformanceController(fid, true, opts);
        ctrl.syncContext(fid, true, opts);

        const computeDpr = (prevDpr?: number) =>
          calculateTargetDpr(
            w,
            h,
            dpr,
            false,
            ctrl.getSnapshot().interactiveResolutionScale,
            mobileTier.dprBudget,
            prevDpr,
          );

        let curDpr = computeDpr();
        expect(curDpr).toBeGreaterThanOrEqual(0.5);

        // Severe drag-start spike (250ms, where 0.75 / sqrt(6) < 0.50) must stop at 0.50x waypoint first, never jumping straight into 0.375x
        let now = 1_000;
        for (let step = 0; step < 3 && curDpr > 0.75; step++) {
          ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
        }
        expect(curDpr).toBeGreaterThanOrEqual(0.5);
        for (let step = 0; step < 4 && curDpr > 0.5; step++) {
          ctrl.onFrameTime(0.25, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
        }
        expect(curDpr).toBe(0.5);

        // Only if 0.50x sustains lag does it step down to the 0.375x emergency rung (past 2-frame GPU queue drain)
        for (let i = 0; i < 6; i++) {
          ctrl.onFrameTime(0.055, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
        }
        expect(curDpr).toBe(0.375);

        // ~23.6ms stays steady at 0.375x (above 21.6ms 0.65 ceiling -> no premature oscillation)
        for (let i = 0; i < 4; i++) {
          ctrl.onFrameTime(0.0236, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
        }
        expect(curDpr).toBe(0.375);

        // After 1s emergency holdoff, 50 FPS (20ms) & 60 FPS (16.7ms) restore Tiers 4->2 + clear UPWARD_DPR_HYSTERESIS -> reaches 0.50x
        now += 1_100;
        const recoveryMs = fid === 0 ? 0.02 : 0.0167;
        for (let i = 0; i < 18 && curDpr < 0.5; i++) {
          ctrl.onFrameTime(recoveryMs, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
        }
        expect(curDpr).toBeGreaterThanOrEqual(0.5);

        // Continued 60 FPS (16.7ms) past subsequent 2s holdoffs recovers all the way to bounds.maxDpr
        for (let step = 0; step < 6 && curDpr < bounds.maxDpr; step++) {
          now += 2_200;
          for (let i = 0; i < 8; i++) {
            ctrl.onFrameTime(0.0167, (now += 100), { mode: 'interactive', isMoving: true });
            curDpr = computeDpr(curDpr);
          }
        }
        expect(curDpr).toBe(bounds.maxDpr);
      }
    }
  });

  it('does not cascade to 0.375x after a transient drag-start spike when subsequent frames hit 50-60 FPS', () => {
    const mobileTier = getGpuTierConfig('mobile-high');
    const bounds = getDprBounds(412, 915, 3.5, false, mobileTier.dprBudget);
    expect(bounds.minDpr).toBe(0.375);

    for (const frameIntervalSec of [0.0167, 0.02]) {
      for (const fid of [0, 1, 2, 3, 4, 5]) {
        const opts = {
          minInteractiveScale: bounds.minDpr / bounds.maxDpr,
          minSettledScale: 1 / 2.25,
          maxInteractiveDpr: bounds.maxDpr,
          tierId: mobileTier.id,
          interactiveTargetMs: mobileTier.interactiveTargetMs,
          sliceBudgetMs: mobileTier.sliceBudgetMs,
          maxTileCount: mobileTier.maxTileCount,
        };
        const ctrl = new PerformanceController(fid, true, opts);
        ctrl.syncContext(fid, true, opts);

        const computeDpr = (prevDpr?: number) =>
          calculateTargetDpr(
            412,
            915,
            3.5,
            false,
            ctrl.getSnapshot().interactiveResolutionScale,
            mobileTier.dprBudget,
            prevDpr,
          );

        let now = 1_000;
        let curDpr = computeDpr();
        let minSeenDpr = curDpr;

        // Simulate a 2-frame ~85ms transient spike (e.g. settled-to-interactive transition / pipeline burst)
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(curDpr);
        minSeenDpr = Math.min(minSeenDpr, curDpr);
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(curDpr);
        minSeenDpr = Math.min(minSeenDpr, curDpr);

        // Immediately followed by fast 50-60 FPS interactive frames
        for (let i = 0; i < 20; i++) {
          ctrl.onFrameTime(frameIntervalSec, (now += 100), { mode: 'interactive', isMoving: true });
          curDpr = computeDpr(curDpr);
          minSeenDpr = Math.min(minSeenDpr, curDpr);
        }

        // Must never cascade down into the 0.375x emergency rung during fast frames
        expect(minSeenDpr).toBeGreaterThanOrEqual(0.5);
        if (fid === 0) {
          expect(minSeenDpr).toBeGreaterThanOrEqual(0.75);
        }

        // Past holdoff, 60 FPS (16.7ms < 18.5ms headroom) recovers all the way back to maxDpr, while 50 FPS (20ms) holds stably at >= 0.50x (0.75x for fid 0)
        for (let step = 0; step < 6 && curDpr < bounds.maxDpr; step++) {
          now += 2_200;
          for (let i = 0; i < 10; i++) {
            ctrl.onFrameTime(frameIntervalSec, (now += 100), { mode: 'interactive', isMoving: true });
            curDpr = computeDpr(curDpr);
          }
        }
        if (frameIntervalSec <= 0.017) {
          expect(curDpr).toBe(bounds.maxDpr);
        } else {
          expect(curDpr).toBeGreaterThanOrEqual(fid === 0 ? 0.75 : 0.5);
        }
      }
    }
  });

  it('drains stale in-flight frames after DPR sheds, steps up 1 rung at a time, and keeps sub-0.50x holdoff independent', () => {
    const mobileTier = getGpuTierConfig('mobile-high');
    const bounds = getDprBounds(412, 915, 3.5, false, mobileTier.dprBudget);
    const makeOpts = () => ({
      minInteractiveScale: bounds.minDpr / bounds.maxDpr,
      minSettledScale: 1 / 2.25,
      maxInteractiveDpr: bounds.maxDpr,
      tierId: mobileTier.id,
      interactiveTargetMs: mobileTier.interactiveTargetMs,
      sliceBudgetMs: mobileTier.sliceBudgetMs,
      maxTileCount: mobileTier.maxTileCount,
    });
    const computeDpr = (scale: number, prevDpr?: number) =>
      calculateTargetDpr(412, 915, 3.5, false, scale, mobileTier.dprBudget, prevDpr);

    // 1. GPU-queue drain guard: dropping 0.75x -> 0.50x followed by 2 stale 70ms frames + 16.7ms frames never hits 0.375x
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(4, true, opts);
      ctrl.syncContext(4, true, opts);
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      expect(curDpr).toBe(0.75);

      let now = 1_000;
      for (let i = 0; i < 4 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);

      // 2 stale in-flight slow frames queued before the resize
      ctrl.onFrameTime(0.07, (now += 70), { mode: 'interactive', isMoving: true });
      curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      ctrl.onFrameTime(0.07, (now += 70), { mode: 'interactive', isMoving: true });
      curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      expect(curDpr).toBe(0.5);

      for (let i = 0; i < 12; i++) {
        ctrl.onFrameTime(0.0167, (now += 68), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);
    }

    // 2. 1-rung upward recovery (0.375 -> 0.50, never jumping to 0.75) + 400ms settle cooldown + steady 24ms hold at 0.50
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(4, true, opts);
      ctrl.syncContext(4, true, opts);
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      let now = 2_000;

      for (let i = 0; i < 8 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      for (let i = 0; i < 8 && curDpr > 0.375; i++) {
        ctrl.onFrameTime(0.055, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.375);

      // Past 1s holdoff at 60 FPS -> steps strictly 0.375x -> 0.50x (never straight to 0.75x)
      now += 1_100;
      for (let i = 0; i < 10 && curDpr === 0.375; i++) {
        ctrl.onFrameTime(0.0167, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);

      // Within 400ms cooldown, even fast 10ms frames do not immediately leap 0.50x -> 0.75x
      for (let i = 0; i < 3; i++) {
        ctrl.onFrameTime(0.01, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);
    }

    // 2b. Sustained 24ms (~42 FPS) after 0.375x -> 0.50x stays stably at 0.50x across and past the 400ms cooldown
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(4, true, opts);
      ctrl.syncContext(4, true, opts);
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      let now = 3_500;

      for (let i = 0; i < 8 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      for (let i = 0; i < 8 && curDpr > 0.375; i++) {
        ctrl.onFrameTime(0.055, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.375);

      now += 1_100;
      for (let i = 0; i < 10 && curDpr === 0.375; i++) {
        ctrl.onFrameTime(0.0167, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);

      for (let i = 0; i < 6; i++) {
        ctrl.onFrameTime(0.024, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
        expect(curDpr).toBe(0.5);
      }
      now += 500;
      for (let i = 0; i < 12; i++) {
        ctrl.onFrameTime(0.024, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
        expect(curDpr).toBe(0.5);
      }
    }

    // 3. Stepping up 0.50->0.75 then dropping 0.75->0.50 (streak=1) does NOT inflate later sub-0.50x 1s holdoff to 2s
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(4, true, opts);
      ctrl.syncContext(4, true, opts);
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      let now = 5_000;

      // Drop 0.75 -> 0.50, then step back up 0.50 -> 0.75
      for (let i = 0; i < 8 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      now += 2_100;
      for (let i = 0; i < 12 && curDpr < 0.75; i++) {
        ctrl.onFrameTime(0.012, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.75);

      // Immediately drop 0.75 -> 0.50 within 4s (sets dprStepUpStreak = 1), then sustain lag into 0.375
      for (let i = 0; i < 8 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.085, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      for (let i = 0; i < 8 && curDpr > 0.375; i++) {
        ctrl.onFrameTime(0.055, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.375);

      // 1100ms (< 2000ms!) past 0.375 drop is already enough to recover 0.375 -> 0.50
      now += 1_100;
      for (let i = 0; i < 12 && curDpr < 0.5; i++) {
        ctrl.onFrameTime(0.0167, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);
    }
  });

  it('uses sub-vsync gpuDeltaSec to find the DPR sweet spot without ping-pong oscillation and clears backoff on scene changes', () => {
    const mobileTier = getGpuTierConfig('mobile-high');
    const bounds = getDprBounds(412, 915, 3.5, false, mobileTier.dprBudget);
    const makeOpts = (extra?: Partial<{ cameraJumpId: number; isDeepZoom: boolean; zoom: number }>) => ({
      minInteractiveScale: bounds.minDpr / bounds.maxDpr,
      minSettledScale: 1 / 2.25,
      maxInteractiveDpr: bounds.maxDpr,
      tierId: mobileTier.id,
      interactiveTargetMs: mobileTier.interactiveTargetMs, // 33.33ms
      sliceBudgetMs: mobileTier.sliceBudgetMs,
      maxTileCount: mobileTier.maxTileCount,
      ...extra,
    });
    const computeDpr = (scale: number, prevDpr?: number) =>
      calculateTargetDpr(412, 915, 3.5, false, scale, mobileTier.dprBudget, prevDpr);

    // 1. Mobile 60Hz display (delta = 16.7ms): starting at 0.50x with 8ms GPU work climbs
    //    0.50 -> 0.625 (~12.5ms) -> 0.75 (~18ms), then holds steadily at 0.75x because 18 * 1.778 = 32ms > 27.3ms (0.82 * 33.3ms).
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(0, true, opts);
      ctrl.syncContext(0, true, opts);
      ctrl.overrideKnobs({ interactiveResolutionScale: 0.5 / bounds.maxDpr });
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      expect(curDpr).toBe(0.5);

      let now = 1_000;
      const seenDprs: number[] = [];
      for (let i = 0; i < 45; i++) {
        now += 100;
        const simulatedGpuSec = 0.008 * (curDpr / 0.5) ** 2;
        ctrl.onFrameTime(Math.max(0.0167, simulatedGpuSec), now, {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: simulatedGpuSec,
        });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
        seenDprs.push(curDpr);
      }
      expect(seenDprs).toContain(0.625);
      expect(curDpr).toBe(0.75);
      expect(Math.max(...seenDprs)).toBe(0.75); // never over-stepped to 1.00 and bounced back
    }

    // 2. Desktop-high 60Hz (target = 22.2ms): 13ms GPU at 0.75x holds cleanly without ping-ponging to 1.00x; 8ms steps to 1.00x
    {
      const deskTier = getGpuTierConfig('desktop-high');
      const dBounds = getDprBounds(1440, 900, 2.0, false, deskTier.dprBudget);
      const dOpts = {
        minInteractiveScale: dBounds.minDpr / dBounds.maxDpr,
        minSettledScale: 1 / 2.25,
        maxInteractiveDpr: dBounds.maxDpr,
        tierId: deskTier.id,
        interactiveTargetMs: deskTier.interactiveTargetMs, // 22.22ms
        sliceBudgetMs: deskTier.sliceBudgetMs,
        maxTileCount: deskTier.maxTileCount,
      };
      const ctrl = new PerformanceController(0, true, dOpts);
      ctrl.syncContext(0, true, dOpts);
      ctrl.overrideKnobs({ interactiveResolutionScale: 0.75 / dBounds.maxDpr });

      let now = 2_000;
      for (let i = 0; i < 20; i++) {
        ctrl.onFrameTime(0.0167, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.013, // 13ms * 1.778 = 23.1ms > 18.2ms ceiling
        });
      }
      expect(ctrl.getSnapshot().interactiveResolutionScale * dBounds.maxDpr).toBeCloseTo(0.75, 4);

      for (let i = 0; i < 12; i++) {
        ctrl.onFrameTime(0.0167, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.008, // 8ms * 1.778 = 14.2ms <= 18.2ms ceiling
        });
      }
      expect(ctrl.getSnapshot().interactiveResolutionScale * dBounds.maxDpr).toBeCloseTo(1.0, 4);
    }

    // 3. EMA dead-zone fix: after shedding 0.75x -> 0.50x (smoothedDelta ~ 31.6ms), 60Hz frames recover promptly without stalling above 18.5ms
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(4, true, opts);
      ctrl.syncContext(4, true, opts);
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      let now = 3_000;
      for (let i = 0; i < 6 && curDpr > 0.625; i++) {
        ctrl.onFrameTime(0.06, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.625);

      now += 2_100;
      for (let i = 0; i < 10 && curDpr < 0.75; i++) {
        ctrl.onFrameTime(0.0167, (now += 80), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.75);
    }

    // 4. Scene changes (cameraJumpId, >=4x zoom-out, exiting isDeepZoom) clear long step-up backoff immediately
    {
      const opts = makeOpts({ cameraJumpId: 1, isDeepZoom: true, zoom: 5000 });
      const ctrl = new PerformanceController(0, true, opts);
      ctrl.syncContext(0, true, opts);
      let now = 5_000;
      // Trigger step-up backoff
      ctrl.overrideKnobs({ interactiveResolutionScale: 0.5 / bounds.maxDpr });
      let curDpr = 0.5;
      for (let i = 0; i < 4; i++) {
        ctrl.onFrameTime(0.055, (now += 100), { mode: 'interactive', isMoving: true });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBeLessThan(0.5);

      // Without waiting 1-8s holdoff, cameraJumpId clears holdoff so 60 FPS immediately begins recovery
      ctrl.syncContext(0, true, makeOpts({ cameraJumpId: 2, isDeepZoom: false, zoom: 1.5 }));
      const dprAtJump = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      for (let i = 0; i < 10; i++) {
        ctrl.onFrameTime(0.0167, (now += 80), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.005,
        });
      }
      expect(computeDpr(ctrl.getSnapshot().interactiveResolutionScale, dprAtJump)).toBeGreaterThan(
        dprAtJump,
      );
    }

    // 5. Post-bounce tightened 0.72 predictive margin when dprStepUpStreak >= 1
    {
      const opts = makeOpts();
      const ctrl = new PerformanceController(0, true, opts);
      ctrl.syncContext(0, true, opts);
      ctrl.overrideKnobs({ interactiveResolutionScale: 0.5 / bounds.maxDpr });
      let curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale);
      let now = 7_000;

      // Step up 0.50 -> 0.625 with 5ms GPU work, then immediately fail at 0.625 -> drops back to 0.50 (sets dprStepUpStreak = 1)
      for (let i = 0; i < 6 && curDpr < 0.625; i++) {
        ctrl.onFrameTime(0.0167, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.005,
        });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.625);

      for (let i = 0; i < 4 && curDpr > 0.5; i++) {
        ctrl.onFrameTime(0.05, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.05,
        });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);

      // Past 4s streak-1 holdoff, 16.5ms GPU * (0.625/0.5)^2 (1.5625) = 25.8ms: passes 0.82*33.3=27.3ms, but BLOCKED by tightened 0.72*33.3=24.0ms!
      now += 4_100;
      for (let i = 0; i < 8; i++) {
        ctrl.onFrameTime(0.0167, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.0165,
        });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.5);

      // With plenty of headroom (12ms * 1.5625 = 18.75ms <= 24.0ms), it recovers smoothly to 0.625
      // and holds at 0.625 (18.75ms * 1.44 = 27.0ms > 24.0ms) without over-stepping to 0.75
      for (let i = 0; i < 8; i++) {
        ctrl.onFrameTime(0.0167, (now += 100), {
          mode: 'interactive',
          isMoving: true,
          gpuDeltaSec: 0.012 * (curDpr / 0.5) ** 2,
        });
        curDpr = computeDpr(ctrl.getSnapshot().interactiveResolutionScale, curDpr);
      }
      expect(curDpr).toBe(0.625);
    }
  });

  it('cold-seeds deep-zoom Mandelbulb on mobile tiers while preserving crisp macro f32 start', () => {
    const baseOpts = {
      minInteractiveScale: 0.25,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 16,
    };

    // 1. Fresh mount directly into deep-zoom Mandelbulb (id=0, heavyF32PreSplit=false) cold-seeds <= 0.5
    const deepMount = new PerformanceController(0, false, { ...baseOpts, isDeepZoom: true, zoom: 72_252 });
    deepMount.syncContext(0, false, { ...baseOpts, isDeepZoom: true, zoom: 72_252 });
    expect(deepMount.getSnapshot().interactiveResolutionScale).toBeLessThanOrEqual(0.5);
    expect(deepMount.getSnapshot().interactiveResolutionScale).toBe(0.5);

    // 2. Macro f32 Mandelbulb stays at 1.0, then cold-seeds 0.5 the moment zoom enters DF64
    const zoomIn = new PerformanceController(0, true, { ...baseOpts, isDeepZoom: false, zoom: 1.2 });
    zoomIn.syncContext(0, true, { ...baseOpts, isDeepZoom: false, zoom: 1.2 });
    expect(zoomIn.getSnapshot().interactiveResolutionScale).toBe(1.0);
    zoomIn.syncContext(0, true, { ...baseOpts, isDeepZoom: true, zoom: 3_000 });
    expect(zoomIn.getSnapshot().interactiveResolutionScale).toBe(0.5);

    // 3. Desktop-high stays at 1.0 even in deep zoom
    const desktop = new PerformanceController(0, false, {
      ...baseOpts,
      tierId: 'desktop-high',
      isDeepZoom: true,
      zoom: 72_252,
    });
    desktop.syncContext(0, false, {
      ...baseOpts,
      tierId: 'desktop-high',
      isDeepZoom: true,
      zoom: 72_252,
    });
    expect(desktop.getSnapshot().interactiveResolutionScale).toBe(1.0);
  });

  it('scales SPLIT minInteractiveSteps by 0.75x (>=36), reaches 0.1875x DPR, and enforces pixel-safe F32 valve (Box 31k & Bulb 72k trip; Julia 34k blocked)', () => {
    const driveLag = (ctrl: PerformanceController, startNow: number, count = 40, dt = 0.25) => {
      let now = startNow;
      for (let i = 0; i < count; i++) {
        now += 100;
        ctrl.onFrameTime(dt, now, { mode: 'interactive' });
      }
      return now;
    };

    // View 1: Mandelbox (id=4, precisionDemand=31_164) on mobile-high SPLIT (maxDpr=0.75, minDpr=0.1875 -> minScale=0.25)
    const boxOpts = {
      minInteractiveScale: 0.1875 / 0.75,
      maxInteractiveDpr: 0.75,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 16,
      allowInteractiveF32Fallback: true,
      isDeepZoom: true,
      df64Kernel: 'split' as const,
      zoom: 6_120.53,
      precisionDemand: 31_164,
    };
    const box = new PerformanceController(4, true, boxOpts);
    box.syncContext(4, true, boxOpts);
    driveLag(box, 1000);
    const boxSnap = box.getSnapshot();
    expect(boxSnap.interactiveResolutionScale).toBeCloseTo(0.25, 6);
    expect(boxSnap.interactiveSteps).toBe(42); // floor(56 * 0.75) = 42
    expect(boxSnap.forceInteractiveF32).toBe(true);
    // Restores to full DF64 immediately on release
    box.syncContext(4, false, boxOpts);
    expect(box.getSnapshot().forceInteractiveF32).toBe(false);

    // View 2: Mandelbulb (id=0, precisionDemand=72_252) on mobile-high SPLIT
    const bulbOpts = {
      ...boxOpts,
      zoom: 72_252,
      precisionDemand: 72_252,
    };
    const bulb = new PerformanceController(0, true, bulbOpts);
    bulb.syncContext(0, true, bulbOpts);
    driveLag(bulb, 2000);
    const bulbSnap = bulb.getSnapshot();
    expect(bulbSnap.interactiveResolutionScale).toBeCloseTo(0.25, 6);
    expect(bulbSnap.interactiveSteps).toBe(39); // floor(52 * 0.75) = 39
    expect(bulbSnap.forceInteractiveF32).toBe(true);

    // Blocking check: above 0.375x DPR, SPLIT emergency valve must stay off even on Mandelbulb/Mandelbox
    const highDprBulbOpts = {
      ...bulbOpts,
      minInteractiveScale: 0.5 / 0.75,
    };
    const highDprBulb = new PerformanceController(0, true, highDprBulbOpts);
    highDprBulb.syncContext(0, true, highDprBulbOpts);
    driveLag(highDprBulb, 2500);
    expect(highDprBulb.getSnapshot().forceInteractiveF32).toBe(false);

    // View 3: Julia (id=2, allowDeepInteractiveF32=false) at 34_106x (and even 3_000x!) must NEVER trip F32
    const juliaOpts = {
      ...boxOpts,
      zoom: 34_106,
      precisionDemand: 34_106,
    };
    const julia = new PerformanceController(2, true, juliaOpts);
    julia.syncContext(2, true, juliaOpts);
    driveLag(julia, 3000);
    const juliaSnap = julia.getSnapshot();
    expect(juliaSnap.interactiveSteps).toBe(42); // floor(56 * 0.75) = 42
    expect(juliaSnap.forceInteractiveF32).toBe(false);

    const juliaLowDeepOpts = { ...juliaOpts, zoom: 3_000, precisionDemand: 3_000 };
    const juliaLowDeep = new PerformanceController(2, true, juliaLowDeepOpts);
    juliaLowDeep.syncContext(2, true, juliaLowDeepOpts);
    driveLag(juliaLowDeep, 4000);
    expect(juliaLowDeep.getSnapshot().forceInteractiveF32).toBe(false);

    // Zooming out from deep SPLIT Mandelbulb to macro f32 raises step floor back up to 52
    bulb.syncContext(0, true, { ...bulbOpts, isDeepZoom: false, zoom: 1.2, precisionDemand: 1.2 });
    expect(bulb.getSnapshot().interactiveSteps).toBe(52);
  });

  it('handles odd 1/8 maxInteractiveDpr caps (0.375x/0.625x), skips cold-seed at <=0.5x, and matches calculateTargetDpr on step-up', () => {
    const splitMobileHigh = {
      interactivePixelBudget: 320_000,
      settledPixelBudget: 650_000,
      maxInteractiveDpr: 1.5,
      maxSettledDpr: 1.25,
      largeViewportPixelThreshold: 1,
      minLargeViewportInteractiveDpr: 0.1875,
      allowSubOneMaxDpr: true,
    };

    // 768x1024 mobile-high SPLIT -> maxDpr = 0.625, minDpr = 0.1875
    const b625 = getDprBounds(768, 1024, 2, false, splitMobileHigh);
    expect(b625).toEqual({ minDpr: 0.1875, maxDpr: 0.625 });
    const opts625 = {
      minInteractiveScale: b625.minDpr / b625.maxDpr,
      maxInteractiveDpr: b625.maxDpr,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
      isDeepZoom: true,
      df64Kernel: 'split' as const,
      zoom: 5000,
      precisionDemand: 5000,
    };
    const ctrl625 = new PerformanceController(0, true, opts625);
    ctrl625.syncContext(0, true, opts625);
    // Start at full 0.625x (reset from cold-seed), shed moderately -> must hit 0.50x waypoint
    ctrl625.overrideKnobs({ interactiveResolutionScale: 1.0 });
    let now = 1000;
    for (let i = 0; i < 3; i++) {
      now += 100;
      ctrl625.onFrameTime(0.055, now, { mode: 'interactive', isMoving: true });
    }
    expect(
      calculateTargetDpr(768, 1024, 2, false, ctrl625.getSnapshot().interactiveResolutionScale, splitMobileHigh, 0.625),
    ).toBe(0.5);

    // Force down to 0.25x and recover 1 rung -> calculateTargetDpr must actually reach 0.375x (not stay stuck at 0.25x)
    ctrl625.overrideKnobs({ interactiveResolutionScale: 0.25 / 0.625 });
    now += 4000;
    let firstStepUpDpr = 0.25;
    for (let i = 0; i < 20; i++) {
      now += 100;
      ctrl625.onFrameTime(0.012, now, { mode: 'interactive', isMoving: true, gpuDeltaSec: 0.008 });
      const scaleNow = ctrl625.getSnapshot().interactiveResolutionScale;
      if (scaleNow > 0.25 / 0.625 + 1e-6) {
        firstStepUpDpr = calculateTargetDpr(
          768,
          1024,
          2,
          false,
          scaleNow,
          splitMobileHigh,
          0.25,
        );
        break;
      }
    }
    expect(firstStepUpDpr).toBe(0.375);

    // 1440x900 mobile-high SPLIT -> maxDpr = 0.375: cold-seed must NOT drop 0.375x straight to 0.1875x
    const b375 = getDprBounds(1440, 900, 1, false, splitMobileHigh);
    expect(b375).toEqual({ minDpr: 0.1875, maxDpr: 0.375 });
    const opts375 = {
      ...opts625,
      minInteractiveScale: b375.minDpr / b375.maxDpr,
      maxInteractiveDpr: b375.maxDpr,
      allowInteractiveF32Fallback: true,
      zoom: 50_000,
      precisionDemand: 50_000,
    };
    const ctrl375 = new PerformanceController(0, true, opts375);
    ctrl375.syncContext(0, true, opts375);
    expect(ctrl375.getSnapshot().interactiveResolutionScale).toBe(1.0);
  });

  it('caps mobile SPLIT emergency F32 recovery at 0.375x in (10k, 80k] to prevent F32<->DF64 oscillation', () => {
    const opts = {
      minInteractiveScale: 0.1875 / 0.75,
      maxInteractiveDpr: 0.75,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
      allowInteractiveF32Fallback: true,
      isDeepZoom: true,
      df64Kernel: 'split' as const,
      zoom: 50_000,
      precisionDemand: 50_000,
    };
    const ctrl = new PerformanceController(0, true, opts);
    ctrl.syncContext(0, true, opts);

    // Exhaust tiers to trip emergency F32 valve at <= 0.375x
    let now = 1000;
    for (let i = 0; i < 60; i++) {
      now += 100;
      ctrl.onFrameTime(0.12, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(true);
    expect(ctrl.getSnapshot().interactiveResolutionScale * 0.75).toBeLessThanOrEqual(0.375 + 1e-6);

    // Fast F32 frames may recover up to 0.375x but MUST stop before 0.50x so F32 doesn't oscillate with DF64 SPLIT
    for (let i = 0; i < 120; i++) {
      now += 100;
      ctrl.onFrameTime(0.01, now, { mode: 'interactive', isMoving: true, gpuDeltaSec: 0.004 });
    }
    const afterRecovery = ctrl.getSnapshot();
    expect(afterRecovery.forceInteractiveF32).toBe(true);
    expect(afterRecovery.interactiveResolutionScale * 0.75).toBeLessThanOrEqual(0.375 + 0.06);
  });

  it('resets EMA/GPU probes on live macro<->deep transition, ignores no-op overrideKnobs, and resets all fractals on resetKnobs', () => {
    const opts = {
      minInteractiveScale: 0.25,
      maxInteractiveDpr: 1.0,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
      isDeepZoom: false,
      zoom: 10,
      precisionDemand: 10,
    };
    const ctrl = new PerformanceController(0, true, opts);
    ctrl.syncContext(0, true, opts);

    // Warm macro f32 EMA + GPU probe samples
    let now = 1000;
    for (let i = 0; i < 5; i++) {
      now += 100;
      ctrl.onFrameTime(0.016, now, { mode: 'interactive', isMoving: true, gpuDeltaSec: 0.008 });
    }
    // Live macro -> deep transition cold-seeds Mandelbulb to 0.5x and drains the stale transition frame
    ctrl.syncContext(0, true, { ...opts, isDeepZoom: true, zoom: 3000, precisionDemand: 3000 });
    expect(ctrl.getSnapshot().interactiveResolutionScale).toBeCloseTo(0.5, 6);
    expect(
      ctrl.onFrameTime(0.016, now + 50, { mode: 'interactive', isMoving: true, gpuDeltaSec: 0.008 }),
    ).toBe('waiting');

    // No-op overrideKnobs must return false and avoid setting manualSettledOverride
    const cur = ctrl.getSnapshot();
    expect(
      ctrl.overrideKnobs({
        settledIterations: cur.settledIterations,
        settledEpsilon: cur.settledEpsilon,
        settledSteps: cur.settledSteps,
      }),
    ).toBe(false);

    // Manual override on fractal 0 must be wiped when resetKnobs() runs while viewing fractal 1
    expect(ctrl.overrideKnobs({ interactiveEpsilon: 0.002, interactiveIterations: 10 })).toBe(true);
    ctrl.syncContext(1, false, opts);
    expect(ctrl.resetKnobs()).toBe(true);
    const bulbDefault = getFractalDefinition(0).perfProfile.quality;
    expect(ctrl.getSnapshot(0).interactiveEpsilon).toBe(bulbDefault.defaultInteractiveEpsilon);
    expect(ctrl.getSnapshot(0).interactiveIterations).toBe(bulbDefault.defaultInteractiveIterations);
  });

  it('handles smoothing-tail effectiveInteracting re-entry, missing-extra resetSettledTiles, and mid-drag F32 disallow', () => {
    const fresh = new PerformanceController(0, false);
    expect(fresh.resetSettledTiles()).toBe(false);

    const opts = {
      minInteractiveScale: 0.25,
      maxInteractiveDpr: 0.375,
      tierId: 'mobile-high' as const,
      interactiveTargetMs: 1000 / 30,
      sliceBudgetMs: 24,
      maxTileCount: 32,
      allowInteractiveF32Fallback: true,
      isDeepZoom: true,
      df64Kernel: 'split' as const,
      zoom: 5000,
      precisionDemand: 5000,
    };
    const ctrl = new PerformanceController(0, true, opts);
    ctrl.syncContext(0, true, opts);
    let now = 1000;
    // Trip forceInteractiveF32 and set f32StickyUntil (+15s)
    for (let i = 0; i < 45; i++) {
      now += 150;
      ctrl.onFrameTime(0.4, now, { mode: 'interactive', isMoving: true });
    }
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(true);

    // Release to settled, finish smoothing tail, then apply a manual settled override
    ctrl.syncContext(0, false, opts);
    now += 100;
    ctrl.onFrameTime(0.016, now, { mode: 'interactive', isMoving: false });
    expect(ctrl.overrideKnobs({ settledSteps: 222 })).toBe(true);
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(false);

    // Smoothing-tail re-entry while isInteracting stays false clears manualSettledOverride
    // and pre-engages sticky forceInteractiveF32 using exact maxInteractiveDpr (0.375x).
    now += 1000;
    ctrl.onFrameTime(0.016, now, { mode: 'interactive', isMoving: true });
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(true);
    expect((ctrl as any).extras[0].manualSettledOverride).toBe(false);

    // Crossing >= 100k disallows F32 valve mid-drag and clears trip/cooldown state
    now += 100;
    ctrl.syncContext(0, true, { ...opts, zoom: 120_000, precisionDemand: 120_000 });
    expect(ctrl.getSnapshot().forceInteractiveF32).toBe(false);
  });
});
