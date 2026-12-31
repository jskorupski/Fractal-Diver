/**
 * @license
 * SPDX-License-Identifier: MIT
 */

export const INTERACTIVE_PIXEL_BUDGET = 1_100_000;
export const SETTLED_PIXEL_BUDGET = 2_200_000;
export const MAX_INTERACTIVE_DPR = 1.5;
export const MAX_SETTLED_DPR = 2.25;
export const LARGE_VIEWPORT_PIXEL_THRESHOLD = 750_000;
export const MIN_LARGE_VIEWPORT_INTERACTIVE_DPR = 0.75;

/**
 * Optional per-hardware-tier DPR and physical-pixel budget overrides.
 */
export interface TierDprBudget {
  interactivePixelBudget: number;
  settledPixelBudget: number;
  maxInteractiveDpr: number;
  maxSettledDpr: number;
  largeViewportPixelThreshold?: number;
  minLargeViewportInteractiveDpr?: number;
  allowSubOneMaxDpr?: boolean;
}

export function isSplitDf64Kernel(df64Kernel?: string | null): boolean {
  return df64Kernel !== undefined && df64Kernel !== 'fma';
}

/**
 * Returns a deep-zoom (`df64`) DPR budget that caps interactive pixel work per frame
 * (`320k`/`420k`/`750k` px in `FMA`/default, tightening mobile `SPLIT` to `240k`/`320k` px
 * with a `0.1875x` emergency interactive floor; `0.25x` on mobile `FMA` or `0.375x` on desktop)
 * and caps Retina settled `df64` accumulation (`600k`/`650k`/`1.5M` px, `1.25x` on mobile
 * tiers and `1.5x` on desktop).
 */
export function getDeepZoomDprBudget(
  tierId: 'mobile-low' | 'mobile-high' | 'desktop-high',
  baseBudget: TierDprBudget,
  isSplitKernel: boolean = false
): TierDprBudget {
  const isSplitMobile = isSplitKernel && (tierId === 'mobile-low' || tierId === 'mobile-high');
  const deepInteractiveBudget =
    tierId === 'mobile-low'
      ? isSplitMobile
        ? 240_000
        : 320_000
      : tierId === 'mobile-high'
        ? isSplitMobile
          ? 320_000
          : 420_000
        : 750_000;
  const deepSettledBudget =
    tierId === 'mobile-low' ? 600_000 : tierId === 'mobile-high' ? 650_000 : 1_500_000;
  const deepMaxSettledDpr = tierId === 'desktop-high' ? 1.5 : 1.25;
  const deepMinInteractiveDpr =
    tierId === 'desktop-high' ? 0.375 : isSplitMobile ? 0.1875 : 0.25;
  return {
    ...baseBudget,
    interactivePixelBudget: Math.min(baseBudget.interactivePixelBudget, deepInteractiveBudget),
    settledPixelBudget: Math.min(baseBudget.settledPixelBudget, deepSettledBudget),
    maxSettledDpr: Math.min(baseBudget.maxSettledDpr, deepMaxSettledDpr),
    largeViewportPixelThreshold: 1,
    minLargeViewportInteractiveDpr: deepMinInteractiveDpr,
    allowSubOneMaxDpr: true,
  };
}

function resolvePositive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Computes minimum and maximum allowable DPR bounds for a given CSS viewport, native DPR,
 * and interaction regime. Viewports with >= 750k native physical pixels (including high-DPI
 * phones, tablets, and desktops) may step down to `minLargeInteractive` (0.75x / 0.5x)
 * during interactive dynamic resolution scaling while keeping settled DPR >= 1.0x.
 */
export function getDprBounds(
  width: number,
  height: number,
  devicePixelRatio: number = 1,
  isSettled: boolean = true,
  tierBudget?: Partial<TierDprBudget>
): { minDpr: number; maxDpr: number } {
  const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1;
  const cssPixels = Math.max(1, safeWidth * safeHeight);
  const physicalPixels = cssPixels * safeDpr * safeDpr;

  const interactiveBudget = resolvePositive(tierBudget?.interactivePixelBudget, INTERACTIVE_PIXEL_BUDGET);
  const settledBudget = resolvePositive(tierBudget?.settledPixelBudget, SETTLED_PIXEL_BUDGET);
  const maxInteractive = resolvePositive(tierBudget?.maxInteractiveDpr, MAX_INTERACTIVE_DPR);
  const maxSettled = resolvePositive(tierBudget?.maxSettledDpr, MAX_SETTLED_DPR);
  const largeThreshold = resolvePositive(tierBudget?.largeViewportPixelThreshold, LARGE_VIEWPORT_PIXEL_THRESHOLD);
  const minLargeInteractive = resolvePositive(
    tierBudget?.minLargeViewportInteractiveDpr,
    MIN_LARGE_VIEWPORT_INTERACTIVE_DPR
  );
  const allowSubOne = Boolean(tierBudget?.allowSubOneMaxDpr);

  let maxDpr: number;
  if (safeDpr === 1 && (isSettled || !allowSubOne)) {
    maxDpr = 1;
  } else if (safeDpr < 1) {
    const pixelBudget = isSettled ? settledBudget : interactiveBudget;
    const cap = isSettled ? maxSettled : maxInteractive;
    const budgetDpr = Math.sqrt(pixelBudget / cssPixels);
    const minSubOneFloor = allowSubOne && !isSettled ? minLargeInteractive : 0.25;
    maxDpr = Math.max(minSubOneFloor, quantizeDprValue(Math.min(safeDpr, cap, budgetDpr), isSettled));
  } else {
    const pixelBudget = isSettled ? settledBudget : interactiveBudget;
    const cap = isSettled ? maxSettled : maxInteractive;
    const budgetDpr = Math.sqrt(pixelBudget / cssPixels);
    const minCapFloor = allowSubOne && !isSettled ? minLargeInteractive : Math.min(1, cap);
    maxDpr = Math.max(minCapFloor, quantizeDprValue(Math.min(safeDpr, cap, budgetDpr), isSettled));
  }

  const rawMinDpr = !isSettled && physicalPixels >= largeThreshold ? minLargeInteractive : 1;
  const minDpr = Math.min(maxDpr, rawMinDpr);

  return { minDpr, maxDpr };
}

export const UPWARD_DPR_HYSTERESIS = 0.05;

/**
 * Quantizes a raw DPR target to `0.25×` rungs at `>= 0.75×` (and always when settled),
 * inserting intermediate `0.375×` (`3/8`) and `0.625×` (`5/8`) rungs below `0.75×` and
 * the `0.1875×` (`3/16`) emergency rung below `0.25×` during interactive dragging so
 * phones/laptops avoid steep pixel cliffs (`0.50 → 0.75`, `0.50 → 0.25`, `0.25 → 0.125`).
 */
export function quantizeDprValue(rawDpr: number, isSettled: boolean = true): number {
  if (!isSettled) {
    if (rawDpr < 0.25 - 1e-6) {
      return Math.floor(rawDpr * 16 + 1e-6) / 16;
    }
    if (rawDpr < 0.75 - 1e-6) {
      return Math.floor(rawDpr * 8 + 1e-6) / 8;
    }
  }
  return Math.floor(rawDpr * 4 + 1e-6) / 4;
}

/**
 * Steps an interactive DPR down by one quantized rung (`1/16` below `0.25×`, `1/8` steps
 * in `(0.25×, 0.75×]`, and `0.25×` steps above `0.75×`).
 */
export function stepDownDprValue(dpr: number): number {
  if (dpr > 0.75 + 1e-6) {
    return Math.floor(dpr * 4 - 1e-4) / 4;
  }
  if (dpr > 0.25 + 1e-6) {
    return Math.floor(dpr * 8 - 1e-4) / 8;
  }
  return Math.floor(dpr * 16 - 1e-4) / 16;
}

/**
 * Steps an interactive DPR up by one quantized rung (`1/16` below `0.25×`, `1/8` steps
 * in `[0.25×, 0.75×)`, and `0.25×` steps at `>= 0.75×`).
 */
export function stepUpDprValue(dpr: number): number {
  if (dpr < 0.25 - 1e-6) {
    return Math.ceil((dpr + 1e-4) * 16) / 16;
  }
  if (dpr < 0.75 - 1e-6) {
    return Math.ceil((dpr + 1e-4) * 8) / 8;
  }
  return Math.ceil((dpr + 1e-4) * 4) / 4;
}

/**
 * Computes an adaptive device pixel ratio bounded by a total physical-pixel budget and
 * scaled by the controller's continuous `resolutionScale` (`[0, 1]`), quantized to `0.25`
 * increments at `>= 0.75×` (with `0.375` and `0.625` interactive `1/8` rungs below `0.75×`).
 * When `prevDpr` is supplied during interactive mode, upward step transitions require extra
 * headroom (`UPWARD_DPR_HYSTERESIS`) to prevent swapchain oscillation across rung boundaries.
 */
export function calculateTargetDpr(
  width: number,
  height: number,
  devicePixelRatio: number = 1,
  isSettled: boolean = true,
  resolutionScale: number = 1,
  tierBudget?: Partial<TierDprBudget>,
  prevDpr?: number
): number {
  const { minDpr, maxDpr } = getDprBounds(width, height, devicePixelRatio, isSettled, tierBudget);
  const safeScale = Number.isFinite(resolutionScale) ? Math.max(0, Math.min(1, resolutionScale)) : 1;
  const rawDpr = maxDpr * safeScale;
  const quantized = quantizeDprValue(rawDpr, isSettled);
  let target = Math.max(minDpr, Math.min(maxDpr, quantized));

  if (
    !isSettled &&
    typeof prevDpr === 'number' &&
    Number.isFinite(prevDpr) &&
    prevDpr >= minDpr - 1e-6 &&
    prevDpr < maxDpr - 1e-6 &&
    target > prevDpr + 1e-6 &&
    safeScale < 1 - 1e-6
  ) {
    const held = Math.max(
      minDpr,
      Math.min(maxDpr, quantizeDprValue(rawDpr - UPWARD_DPR_HYSTERESIS, isSettled))
    );
    if (held < target) {
      target = Math.max(prevDpr, held);
    }
  }

  return target;
}
