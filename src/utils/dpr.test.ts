import { describe, it, expect } from 'vitest';
import {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  LARGE_VIEWPORT_PIXEL_THRESHOLD,
  MIN_LARGE_VIEWPORT_INTERACTIVE_DPR,
  getDprBounds,
  quantizeDprValue,
  stepDownDprValue,
  stepUpDprValue,
  calculateTargetDpr,
  getDeepZoomDprBudget,
  isSplitDf64Kernel,
} from './dpr';
import { getGpuTierConfig } from './gpuTier';

describe('dpr helpers', () => {
  it('exposes calibrated pixel-budget and DPR constants', () => {
    expect(INTERACTIVE_PIXEL_BUDGET).toBe(1_100_000);
    expect(SETTLED_PIXEL_BUDGET).toBe(2_200_000);
    expect(MAX_INTERACTIVE_DPR).toBe(1.5);
    expect(MAX_SETTLED_DPR).toBe(2.25);
    expect(LARGE_VIEWPORT_PIXEL_THRESHOLD).toBe(750_000);
    expect(MIN_LARGE_VIEWPORT_INTERACTIVE_DPR).toBe(0.75);
  });

  describe('getDprBounds', () => {
    it('computes mobile, tablet, desktop, and 1x DPR bounds across interactive and settled regimes', () => {
      // High-DPI phones (412x915 @ 3.5x -> 4.62M physical px, 390x844 @ 2.0x -> 1.32M physical px >= 750k)
      // qualify for sub-1.0 interactive DRS floor while keeping settled >= 1.0x
      expect(getDprBounds(412, 915, 3.5, false)).toEqual({ minDpr: 0.75, maxDpr: 1.5 });
      expect(getDprBounds(412, 915, 3.5, true)).toEqual({ minDpr: 1, maxDpr: 2.25 });
      expect(getDprBounds(390, 844, 2.0, false)).toEqual({ minDpr: 0.75, maxDpr: 1.5 });
      expect(getDprBounds(390, 844, 2.0, true)).toEqual({ minDpr: 1, maxDpr: 2.0 });

      // Small 1x window (640x480 @ 1.0x -> 307k physical px < 750k) stays floored at 1.0x interactively
      expect(getDprBounds(640, 480, 1.0, false)).toEqual({ minDpr: 1, maxDpr: 1 });

      // Tablet portrait (820x1180 CSS px @ 2.0x -> >= 750k threshold gets 0.75x interactive DRS floor)
      expect(getDprBounds(820, 1180, 2.0, false)).toEqual({ minDpr: 0.75, maxDpr: 1 });
      expect(getDprBounds(820, 1180, 2.0, true)).toEqual({ minDpr: 1, maxDpr: 1.5 });

      // Large Retina laptop (1728x1117 @ 2.0x) and 1080p standard monitor (1920x1080 @ 1.0x)
      expect(getDprBounds(1728, 1117, 2.0, false)).toEqual({ minDpr: 0.75, maxDpr: 1 });
      expect(getDprBounds(1728, 1117, 2.0, true)).toEqual({ minDpr: 1, maxDpr: 1 });
      expect(getDprBounds(1920, 1080, 1.0, false)).toEqual({ minDpr: 0.75, maxDpr: 1 });
      expect(getDprBounds(1920, 1080, 1.0, true)).toEqual({ minDpr: 1, maxDpr: 1 });
    });

    it('guards non-finite, zero, and negative viewport dimensions and DPR values', () => {
      expect(getDprBounds(Number.NaN, 915, 3.5, false)).toEqual({ minDpr: 1, maxDpr: 1.5 });
      expect(getDprBounds(412, Number.POSITIVE_INFINITY, 3.5, true)).toEqual({ minDpr: 1, maxDpr: 2.25 });
      expect(getDprBounds(0, 0, 2.0, false)).toEqual({ minDpr: 1, maxDpr: 1.5 });
      expect(getDprBounds(412, 915, 0, true)).toEqual({ minDpr: 1, maxDpr: 1 });
      expect(getDprBounds(412, 915, -2, false)).toEqual({ minDpr: 1, maxDpr: 1 });
      expect(getDprBounds(412, 915, Number.NaN, true)).toEqual({ minDpr: 1, maxDpr: 1 });
    });
  });

  describe('calculateTargetDpr', () => {
    it('quantizes resolutionScale in 0.25x steps and enforces interactive and settled floors', () => {
      // High-DPI phone (412x915 @ 3.5x): steps 1.5 -> 1.25 -> 1.0 -> 0.75 interactively
      expect(calculateTargetDpr(412, 915, 3.5, false, 1)).toBe(1.5);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.85)).toBe(1.25);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.67)).toBe(1);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.5)).toBe(0.75);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.2)).toBe(0.75);

      // Settled phone supports 2.25 -> 1.0 floor
      expect(calculateTargetDpr(412, 915, 3.5, true, 1)).toBe(2.25);
      expect(calculateTargetDpr(412, 915, 3.5, true, 0.5)).toBe(1);

      // Large Retina desktop (1728x1117 @ 2.0x): drops to 0.75x interactively, stays >= 1.0x when settled
      expect(calculateTargetDpr(1728, 1117, 2.0, false, 1)).toBe(1);
      expect(calculateTargetDpr(1728, 1117, 2.0, false, 0.9)).toBe(0.75);
      expect(calculateTargetDpr(1728, 1117, 2.0, false, 0.1)).toBe(0.75);
      expect(calculateTargetDpr(1728, 1117, 2.0, true, 0.5)).toBe(1);
    });

    it('handles non-finite and out-of-range resolutionScale safely', () => {
      expect(calculateTargetDpr(412, 915, 3.5, false, Number.NaN)).toBe(1.5);
      expect(calculateTargetDpr(412, 915, 3.5, false, -0.5)).toBe(0.75);
      expect(calculateTargetDpr(412, 915, 3.5, false, 2.5)).toBe(1.5);
      expect(calculateTargetDpr(1728, 1117, 2.0, false, -1)).toBe(0.75);
    });

    it('honors optional tierBudget overrides while preserving defaults for invalid fields', () => {
      const mobileLowBudget = {
        interactivePixelBudget: 650_000,
        settledPixelBudget: 1_400_000,
        maxInteractiveDpr: 1.25,
        maxSettledDpr: 1.75,
        minLargeViewportInteractiveDpr: 0.5,
      };
      expect(getDprBounds(412, 915, 3.5, false, mobileLowBudget)).toEqual({ minDpr: 0.5, maxDpr: 1.25 });
      expect(getDprBounds(390, 844, 2.0, false, mobileLowBudget)).toEqual({ minDpr: 0.5, maxDpr: 1.25 });
      expect(getDprBounds(412, 915, 3.5, true, mobileLowBudget)).toEqual({ minDpr: 1, maxDpr: 1.75 });
      expect(calculateTargetDpr(412, 915, 3.5, false, 1.0, mobileLowBudget)).toBe(1.25);
      expect(calculateTargetDpr(390, 844, 2.0, false, 0.4, mobileLowBudget)).toBe(0.5);
      expect(calculateTargetDpr(412, 915, 3.5, true, 1.0, mobileLowBudget)).toBe(1.75);

      const desktopHighBudget = getGpuTierConfig('desktop-high').dprBudget;
      expect(desktopHighBudget.minLargeViewportInteractiveDpr).toBe(0.5);
      expect(getDprBounds(1440, 900, 2.0, false, desktopHighBudget)).toEqual({ minDpr: 0.5, maxDpr: 1 });
      expect(calculateTargetDpr(1440, 900, 2.0, false, 0.35, desktopHighBudget)).toBe(0.5);
      expect(getDprBounds(1440, 900, 2.0, true, desktopHighBudget)).toEqual({ minDpr: 1, maxDpr: 1.25 });
      expect(getDprBounds(820, 1180, 2.0, true, desktopHighBudget)).toEqual({ minDpr: 1, maxDpr: 1.5 });
      expect(
        getDprBounds(412, 915, 3.5, false, { interactivePixelBudget: Number.NaN, maxInteractiveDpr: -1 })
      ).toEqual({ minDpr: 0.75, maxDpr: 1.5 });
    });

    it('caps deep-zoom interactive and Retina settled DPR budgets while preserving 1.0x desktop settled floor', () => {
      const mobileHighBase = {
        interactivePixelBudget: INTERACTIVE_PIXEL_BUDGET,
        settledPixelBudget: SETTLED_PIXEL_BUDGET,
        maxInteractiveDpr: MAX_INTERACTIVE_DPR,
        maxSettledDpr: MAX_SETTLED_DPR,
      };
      const deepMobileHigh = getDeepZoomDprBudget('mobile-high', mobileHighBase);
      expect(deepMobileHigh.interactivePixelBudget).toBe(420_000);
      expect(deepMobileHigh.settledPixelBudget).toBe(650_000);
      expect(deepMobileHigh.maxSettledDpr).toBe(1.25);
      expect(getDprBounds(1440, 900, 1.0, false, deepMobileHigh)).toEqual({
        minDpr: 0.25,
        maxDpr: 0.5,
      });
      expect(getDprBounds(1440, 900, 1.0, true, deepMobileHigh)).toEqual({
        minDpr: 1,
        maxDpr: 1,
      });
      expect(getDprBounds(390, 844, 3.0, true, deepMobileHigh)).toEqual({
        minDpr: 1,
        maxDpr: 1.25,
      });
      expect(getDprBounds(412, 915, 3.5, true, deepMobileHigh)).toEqual({
        minDpr: 1,
        maxDpr: 1.25,
      });
      expect(calculateTargetDpr(390, 844, 2.0, false, 0.25, deepMobileHigh)).toBe(0.25);

      const deepDesktopHigh = getDeepZoomDprBudget('desktop-high', {
        ...mobileHighBase,
        interactivePixelBudget: 1_400_000,
        settledPixelBudget: 2_500_000,
        maxSettledDpr: 2.0,
      });
      expect(deepDesktopHigh.interactivePixelBudget).toBe(750_000);
      expect(deepDesktopHigh.settledPixelBudget).toBe(1_500_000);
      expect(deepDesktopHigh.maxSettledDpr).toBe(1.5);
      expect(getDprBounds(1440, 900, 1.0, false, deepDesktopHigh)).toEqual({
        minDpr: 0.375,
        maxDpr: 0.75,
      });
      // Interactive 1/8 rungs preserve 0.625x instead of dropping to 0.50x under deep-zoom pixel budgets
      expect(getDprBounds(1280, 720, 2.0, false, deepMobileHigh)).toEqual({
        minDpr: 0.25,
        maxDpr: 0.625,
      });
      expect(getDprBounds(1680, 1050, 2.0, false, deepDesktopHigh)).toEqual({
        minDpr: 0.375,
        maxDpr: 0.625,
      });
      expect(getDprBounds(1440, 900, 2.0, true, deepDesktopHigh)).toEqual({
        minDpr: 1,
        maxDpr: 1,
      });

      const deepMobileLow = getDeepZoomDprBudget('mobile-low', mobileHighBase);
      expect(deepMobileLow.interactivePixelBudget).toBe(320_000);
      expect(deepMobileLow.settledPixelBudget).toBe(600_000);
      expect(deepMobileLow.maxSettledDpr).toBe(1.25);
      expect(getDprBounds(390, 844, 2.0, false, deepMobileLow)).toEqual({
        minDpr: 0.25,
        maxDpr: 0.75,
      });
      expect(getDprBounds(390, 844, 3.0, true, deepMobileLow)).toEqual({
        minDpr: 1,
        maxDpr: 1.25,
      });

      // Browser zoom-out (0 < devicePixelRatio < 1) preserves sub-1 maxDpr and minDpr <= maxDpr
      const zoomedOutBounds = getDprBounds(1280, 720, 0.5, false, mobileHighBase);
      expect(zoomedOutBounds.maxDpr).toBeCloseTo(0.5, 6);
      expect(zoomedOutBounds.minDpr).toBeLessThanOrEqual(zoomedOutBounds.maxDpr);
    });

    it('applies directional upward hysteresis on interactive 0.25x DPR boundaries without delaying downward shedding', () => {
      // High-DPI phone (412x915 @ 3.5x): interactive bounds are [1.0, 1.5]
      // Downward drop from 1.25 -> 1.0 happens immediately without hysteresis
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.82, undefined, 1.25)).toBe(1.0);

      // Upward recovery from 1.0: right on 1.25 boundary (1.5 * 0.84 = 1.26) stays at 1.0
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.84, undefined, 1.0)).toBe(1.0);

      // Once clear of UPWARD_DPR_HYSTERESIS (1.5 * 0.87 = 1.305 >= 1.30), steps up to 1.25
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.87, undefined, 1.0)).toBe(1.25);

      // Full scale (1.0) always reaches maxDpr cleanly, and settled mode ignores interactive hysteresis
      expect(calculateTargetDpr(412, 915, 3.5, false, 1.0, undefined, 1.25)).toBe(1.5);
      expect(calculateTargetDpr(412, 915, 3.5, true, 0.84, undefined, 1.0)).toBe(1.75);
    });

    it('supports the intermediate 0.375x and 0.625x interactive DPR rungs with asymmetric hysteresis while keeping settled 0.25x-quantized', () => {
      expect(quantizeDprValue(0.74, false)).toBe(0.625);
      expect(quantizeDprValue(0.624, false)).toBe(0.5);
      expect(quantizeDprValue(0.49, false)).toBe(0.375);
      expect(quantizeDprValue(0.374, false)).toBe(0.25);
      expect(quantizeDprValue(0.74, true)).toBe(0.5);
      expect(quantizeDprValue(0.49, true)).toBe(0.25);
      expect(stepDownDprValue(1.0)).toBe(0.75);
      expect(stepDownDprValue(0.75)).toBe(0.625);
      expect(stepDownDprValue(0.625)).toBe(0.5);
      expect(stepDownDprValue(0.5)).toBe(0.375);
      expect(stepDownDprValue(0.375)).toBe(0.25);
      expect(stepUpDprValue(0.25)).toBe(0.375);
      expect(stepUpDprValue(0.375)).toBe(0.5);
      expect(stepUpDprValue(0.5)).toBe(0.625);
      expect(stepUpDprValue(0.625)).toBe(0.75);
      expect(stepUpDprValue(0.75)).toBe(1.0);
      expect(stepUpDprValue(1.0)).toBe(1.25);
      expect(stepUpDprValue(1.25)).toBe(1.5);

      const deepMobileHigh = getDeepZoomDprBudget('mobile-high', {
        interactivePixelBudget: INTERACTIVE_PIXEL_BUDGET,
        settledPixelBudget: SETTLED_PIXEL_BUDGET,
        maxInteractiveDpr: MAX_INTERACTIVE_DPR,
        maxSettledDpr: MAX_SETTLED_DPR,
      });
      // 412x915 @ 3.5x in deep-zoom: maxDpr = 1.0, minDpr = 0.25 -> rungs 1.0 -> 0.75 -> 0.625 -> 0.50 -> 0.375 -> 0.25
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.7, deepMobileHigh)).toBe(0.625);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.45, deepMobileHigh)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.375, deepMobileHigh)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.35, deepMobileHigh)).toBe(0.25);

      // Immediate downward steps 0.75 -> 0.625 -> 0.50 -> 0.375
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.72, deepMobileHigh, 0.75)).toBe(0.625);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.60, deepMobileHigh, 0.625)).toBe(0.5);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.48, deepMobileHigh, 0.5)).toBe(0.375);

      // Upward hysteresis holds 0.25 until rawDpr - 0.05 >= 0.375, 0.375 until >= 0.50, 0.50 until >= 0.625, 0.625 until >= 0.75
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.4, deepMobileHigh, 0.25)).toBe(0.25);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.43, deepMobileHigh, 0.25)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.52, deepMobileHigh, 0.375)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.56, deepMobileHigh, 0.375)).toBe(0.5);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.66, deepMobileHigh, 0.5)).toBe(0.5);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.68, deepMobileHigh, 0.5)).toBe(0.625);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.78, deepMobileHigh, 0.625)).toBe(0.625);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.81, deepMobileHigh, 0.625)).toBe(0.75);
    });

    it('reaches the 0.375x emergency interactive DPR rung on mobile-high and mobile-low f32 budgets with upward hysteresis while keeping settled minDpr === 1', () => {
      const mobileHighBudget = getGpuTierConfig('mobile-high').dprBudget;
      const mobileLowBudget = getGpuTierConfig('mobile-low').dprBudget;

      // High-DPI phone (412x915 @ 3.5x): maxDpr = 1.5 (mobile-high) / 1.25 (mobile-low), interactive minDpr = 0.375, settled minDpr = 1
      expect(getDprBounds(412, 915, 3.5, false, mobileHighBudget)).toEqual({ minDpr: 0.375, maxDpr: 1.5 });
      expect(getDprBounds(412, 915, 3.5, true, mobileHighBudget)).toEqual({ minDpr: 1, maxDpr: 2.25 });
      expect(getDprBounds(412, 915, 3.5, false, mobileLowBudget)).toEqual({ minDpr: 0.375, maxDpr: 1.25 });
      expect(getDprBounds(412, 915, 3.5, true, mobileLowBudget)).toEqual({ minDpr: 1, maxDpr: 1.75 });

      // Immediate downward step 0.50 -> 0.375 on both mobile tiers
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.25, mobileHighBudget, 0.5)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.3, mobileLowBudget, 0.5)).toBe(0.375);

      // Upward hysteresis holds 0.375 until rawDpr - 0.05 >= 0.50 (rawDpr >= 0.55)
      // mobile-high (maxDpr = 1.5): scale 0.36 -> rawDpr 0.54 (< 0.55) holds 0.375; scale 0.37 -> rawDpr 0.555 (>= 0.55) steps to 0.50
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.36, mobileHighBudget, 0.375)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.37, mobileHighBudget, 0.375)).toBe(0.5);

      // mobile-low (maxDpr = 1.25): scale 0.43 -> rawDpr 0.5375 (< 0.55) holds 0.375; scale 0.445 -> rawDpr 0.55625 (>= 0.55) steps to 0.50
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.43, mobileLowBudget, 0.375)).toBe(0.375);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.445, mobileLowBudget, 0.375)).toBe(0.5);
    });

    it('unlocks 0.1875x emergency rung and tighter mobile pixel budgets strictly under SPLIT deep zoom while keeping settled and >=0.25x unchanged', () => {
      // Quantization and stepping strictly below 0.25x when interactive (!isSettled)
      expect(quantizeDprValue(0.24, false)).toBe(0.1875);
      expect(quantizeDprValue(0.1875, false)).toBe(0.1875);
      expect(quantizeDprValue(0.18, false)).toBe(0.125);
      expect(quantizeDprValue(0.25, false)).toBe(0.25);
      expect(quantizeDprValue(0.24, true)).toBe(0.0);
      expect(quantizeDprValue(0.49, true)).toBe(0.25);
      expect(stepDownDprValue(0.375)).toBe(0.25);
      expect(stepDownDprValue(0.25)).toBe(0.1875);
      expect(stepDownDprValue(0.1875)).toBe(0.125);
      expect(stepUpDprValue(0.125)).toBe(0.1875);
      expect(stepUpDprValue(0.1875)).toBe(0.25);
      expect(stepUpDprValue(0.25)).toBe(0.375);

      const mobileHighBase = getGpuTierConfig('mobile-high').dprBudget;
      const mobileLowBase = getGpuTierConfig('mobile-low').dprBudget;
      const desktopBase = getGpuTierConfig('desktop-high').dprBudget;

      // Default/FMA budgets remain unchanged
      const fmaMobileHigh = getDeepZoomDprBudget('mobile-high', mobileHighBase, false);
      expect(fmaMobileHigh.interactivePixelBudget).toBe(420_000);
      expect(fmaMobileHigh.minLargeViewportInteractiveDpr).toBe(0.25);
      const fmaMobileLow = getDeepZoomDprBudget('mobile-low', mobileLowBase, false);
      expect(fmaMobileLow.interactivePixelBudget).toBe(320_000);
      expect(fmaMobileLow.minLargeViewportInteractiveDpr).toBe(0.25);

      // SPLIT mobile budgets tighten interactive px and unlock 0.1875x floor; settled unchanged
      const splitMobileHigh = getDeepZoomDprBudget('mobile-high', mobileHighBase, true);
      expect(splitMobileHigh.interactivePixelBudget).toBe(320_000);
      expect(splitMobileHigh.minLargeViewportInteractiveDpr).toBe(0.1875);
      expect(splitMobileHigh.settledPixelBudget).toBe(650_000);
      expect(getDprBounds(412, 915, 3.5, false, splitMobileHigh)).toEqual({
        minDpr: 0.1875,
        maxDpr: 0.75,
      });
      expect(getDprBounds(412, 915, 3.5, true, splitMobileHigh)).toEqual({
        minDpr: 1,
        maxDpr: 1.25,
      });

      const splitMobileLow = getDeepZoomDprBudget('mobile-low', mobileLowBase, true);
      expect(splitMobileLow.interactivePixelBudget).toBe(240_000);
      expect(splitMobileLow.minLargeViewportInteractiveDpr).toBe(0.1875);
      expect(getDprBounds(412, 915, 3.5, false, splitMobileLow)).toEqual({
        minDpr: 0.1875,
        maxDpr: 0.75,
      });

      // Desktop-high is unaffected by isSplitKernel
      const splitDesktop = getDeepZoomDprBudget('desktop-high', desktopBase, true);
      expect(splitDesktop.interactivePixelBudget).toBe(750_000);
      expect(splitDesktop.minLargeViewportInteractiveDpr).toBe(0.375);

      // Downward step 0.25 -> 0.1875 immediately; upward hysteresis holds 0.1875 until rawDpr - 0.05 >= 0.25 (0.30)
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.25, splitMobileHigh, 0.25)).toBe(0.1875);
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.39, splitMobileHigh, 0.1875)).toBe(0.1875); // 0.2925 < 0.30
      expect(calculateTargetDpr(412, 915, 3.5, false, 0.41, splitMobileHigh, 0.1875)).toBe(0.25); // 0.3075 >= 0.30

      // Pending kernel (null) defaults to SPLIT safely while omitted undefined stays false
      expect(isSplitDf64Kernel(null)).toBe(true);
      expect(isSplitDf64Kernel('split')).toBe(true);
      expect(isSplitDf64Kernel('fma')).toBe(false);
      expect(isSplitDf64Kernel(undefined)).toBe(false);

      // Browser zoom-out (safeDpr < 1) preserves 0.1875x floor on SPLIT mobile when budget demands it
      expect(getDprBounds(3840, 2160, 0.5, false, splitMobileHigh).maxDpr).toBe(0.1875);
    });
  });
});
