/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import { getFractalDefinition } from '../fractals/catalog';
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
});
