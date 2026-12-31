/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import {
  getFractalDefinition,
  type FractalPerfProfile,
  type FractalQualityProfile,
} from '../fractals/catalog';
import {
  UPWARD_DPR_HYSTERESIS,
  isSplitDf64Kernel,
  quantizeDprValue,
  stepDownDprValue,
  stepUpDprValue,
} from '../utils/dpr';
import type { Df64KernelMode, GpuTierId } from '../utils/gpuTier';

/**
 * Pure, framework-free closed-loop adaptive performance controller for real-time WebGPU raymarching.
 *
 * Control Architecture:
 * - **Asymmetric Exponential Moving Average (EMA)**: Smooths frame times while reacting ~3x faster
 *   to frame-time degradation than to improvements, with an instant fast-path (`alpha = 0.9`) for
 *   severe lag spikes (>100ms and >1.5x average).
 * - **Non-Destructive 4-Tier Interactive Cascade (`isInteracting = true`, 30/45 FPS target)**:
 *   Sheds load sequentially with exact budget spillover so 3D fractal structure is preserved:
 *   1. `interactiveResolutionScale` -> `minInteractiveScale` (quadratic pixel cost)
 *   2. `interactiveSteps` -> `quality.minInteractiveSteps`
 *   3. `interactiveEpsilon` -> `quality.maxInteractiveEpsilon`
 *   4. `interactiveIterations` -> `quality.minInteractiveIterations` (emergency survival floor)
 *   plus emergency `forceInteractiveF32` valve at deep zoom when Tiers 1–4 are exhausted (`> 45ms`).
 *   Recovers in strict reverse order (stopping iterations at `defaultInteractiveIterations`,
 *   with sub-pixel epsilon polish only after resolution scale and steps are fully restored).
 * - **Settled Progressive Slice Mode (`tierId` provided) & Legacy Fallback**:
 *   In `'settled-slice'` mode, selects deterministic tier-based settled targets ONCE on settle entry
 *   (path-independent of prior interactive pressure and zero mid-accumulation resets, while
 *   pre-seeding `min(maxTileCount, 4)` tiles when interaction shed load or on heavy mobile worlds),
 *   splits horizontal scissor tiles (`K in {1, 2, 4, 8, 16, 32}`, up to `maxTileCount`) when
 *   `sliceMs > 1.25 * sliceBudgetMs`, and only degrades settled resolution/quality if
 *   `atMaxTileCount && multiplier > 2.5` (while protecting `manualSettledOverride` until the next
 *   user interaction). When `tierId` is omitted, preserves the legacy 5 FPS settled ramp.
 */

export const MAX_F32_FALLBACK_ZOOM = 10_000;
export const MAX_SPLIT_F32_FALLBACK_ZOOM = 80_000;
export const MAX_SPLIT_F32_FALLBACK_DPR = 0.375;

export function resolveEffectiveMinInteractiveSteps(
  quality: FractalQualityProfile,
  isDeepZoom: boolean,
  isSplitKernel: boolean,
): number {
  if (isDeepZoom && isSplitKernel) {
    return Math.max(36, Math.floor(quality.minInteractiveSteps * 0.75));
  }
  return quality.minInteractiveSteps;
}

function canUseInteractiveF32Valve(
  perfProfile: FractalPerfProfile,
  options: PerformanceAdaptationOptions | undefined,
  effectiveDemand: number | undefined,
  interactiveDpr: number,
): boolean {
  if (!options?.allowInteractiveF32Fallback || !options?.isDeepZoom) {
    return false;
  }
  if (!perfProfile.allowDeepInteractiveF32) {
    return false;
  }
  if (effectiveDemand === undefined || effectiveDemand < MAX_F32_FALLBACK_ZOOM) {
    return true;
  }
  const isSplitMobile =
    isSplitDf64Kernel(options.df64Kernel) &&
    (options.tierId === 'mobile-high' || options.tierId === 'mobile-low');
  return (
    isSplitMobile &&
    effectiveDemand <= MAX_SPLIT_F32_FALLBACK_ZOOM &&
    interactiveDpr <= MAX_SPLIT_F32_FALLBACK_DPR + 1e-6
  );
}

export interface AdaptationState {
  interactiveResolutionScale: number;
  settledResolutionScale: number;
  interactiveSteps: number;
  settledSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  interactiveIterations: number;
  settledIterations: number;
}

export interface FrameTimeSliceMeta {
  mode?: 'interactive' | 'settled-slice';
  completedAccumulation?: boolean;
  tileIndex?: number;
  tileCount?: number;
  sampleIndex?: number;
  targetSamples?: number;
  isMoving?: boolean;
  isSyntheticFirstFrame?: boolean;
  gpuProbePending?: boolean;
  gpuDeltaSec?: number;
}

export interface PerformanceAdaptationOptions {
  minInteractiveScale?: number;
  minSettledScale?: number;
  maxInteractiveDpr?: number;
  tierId?: GpuTierId;
  interactiveTargetMs?: number;
  sliceBudgetMs?: number;
  maxTileCount?: number;
  defaultSettledSamples?: number;
  allowInteractiveF32Fallback?: boolean;
  isDeepZoom?: boolean;
  df64Kernel?: Df64KernelMode | null;
  zoom?: number;
  precisionDemand?: number;
  cameraJumpId?: number;
}

export interface ExtraFractalState {
  settledTileCount: number;
  lastSettledTileCount: number;
  tilesAtMaxCount: number;
  manualSettledOverride: boolean;
  forceInteractiveF32: boolean;
  f32TripCount: number;
  f32CooldownUntil: number;
  f32StickyUntil: number;
  dprStepUpHoldUntil: number;
  dprStepUpStreak: number;
  lastDprStepUpAt: number;
  coldInteractiveSeeded: boolean;
}

export interface PerformanceSnapshot extends AdaptationState {
  settledTileCount: number;
  targetSettledSamples: number;
  forceInteractiveF32: boolean;
  smoothedDelta: number;
}

function clampFiniteNum(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function clearDprStepUpBackoff(extra: ExtraFractalState): void {
  extra.dprStepUpHoldUntil = 0;
  extra.dprStepUpStreak = 0;
  extra.lastDprStepUpAt = 0;
}

export function resolveScaleFloors(options?: PerformanceAdaptationOptions): {
  minInteractiveScale: number;
  minSettledScale: number;
} {
  const rawMinInteractive = options?.minInteractiveScale;
  const rawMinSettled = options?.minSettledScale;
  return {
    minInteractiveScale: Math.max(
      0.15,
      Math.min(
        1.0,
        typeof rawMinInteractive === 'number' && Number.isFinite(rawMinInteractive)
          ? rawMinInteractive
          : 1.0 / 1.5,
      ),
    ),
    minSettledScale: Math.max(
      0.25,
      Math.min(
        1.0,
        typeof rawMinSettled === 'number' && Number.isFinite(rawMinSettled)
          ? rawMinSettled
          : 1.0 / 2.25,
      ),
    ),
  };
}

export function inferInteractiveDprSteps(
  minInteractiveScale: number,
  maxInteractiveDpr?: number,
): number {
  if (typeof maxInteractiveDpr === 'number' && Number.isFinite(maxInteractiveDpr) && maxInteractiveDpr > 0) {
    return Math.max(1, Math.round(maxInteractiveDpr * 4));
  }
  if (Math.abs(minInteractiveScale - 0.35 / 0.5) < 0.01) return 2;
  if (Math.abs(minInteractiveScale - 0.35 / 0.75) < 0.01) return 3;
  if (
    Math.abs(minInteractiveScale - 0.35 / 1.25) < 0.01 ||
    Math.abs(minInteractiveScale - 0.375 / 1.25) < 0.01 ||
    (minInteractiveScale < 0.99 &&
      Math.abs(minInteractiveScale * 5 - Math.round(minInteractiveScale * 5)) < 1e-3)
  ) {
    return 5;
  }
  if (
    Math.abs(minInteractiveScale - 0.35 / 1.5) < 0.01 ||
    (Math.abs(minInteractiveScale * 6 - Math.round(minInteractiveScale * 6)) < 1e-3 &&
      Math.abs(minInteractiveScale * 4 - Math.round(minInteractiveScale * 4)) > 1e-3)
  ) {
    return 6;
  }
  return 4;
}

export function resolveEffectiveMaxInteractiveDpr(
  minInteractiveScale: number,
  maxInteractiveDpr?: number,
): number {
  if (
    typeof maxInteractiveDpr === 'number' &&
    Number.isFinite(maxInteractiveDpr) &&
    maxInteractiveDpr > 0
  ) {
    return maxInteractiveDpr;
  }
  return inferInteractiveDprSteps(minInteractiveScale, maxInteractiveDpr) / 4;
}

function quantizeInteractiveScale(scale: number, effMaxDpr: number, minScale: number): number {
  if (scale >= 1.0 - 1e-6) return 1.0;
  const steppedDpr = quantizeDprValue(scale * effMaxDpr, false);
  return Math.max(minScale, Math.min(1.0, steppedDpr / effMaxDpr));
}

export function getTierSettledDefaults(
  q: FractalQualityProfile,
  tierId?: GpuTierId,
): { settledEpsilon: number; settledIterations: number } {
  if (!tierId || tierId === 'mobile-low') {
    return {
      settledEpsilon: q.defaultSettledEpsilon,
      settledIterations: q.defaultSettledIterations,
    };
  }
  return {
    settledEpsilon: q.minSettledEpsilon,
    settledIterations:
      tierId === 'desktop-high'
        ? q.maxSettledIterations
        : Math.min(
            q.maxSettledIterations,
            Math.round((q.defaultSettledIterations + q.maxSettledIterations) * 0.5),
          ),
  };
}

export function createDefaultAdaptationState(quality: FractalQualityProfile): AdaptationState {
  return {
    interactiveResolutionScale: 1.0,
    settledResolutionScale: 1.0,
    interactiveSteps: quality.interactiveSteps,
    settledSteps: quality.settledSteps,
    interactiveEpsilon: quality.defaultInteractiveEpsilon,
    settledEpsilon: quality.defaultSettledEpsilon,
    interactiveIterations: quality.defaultInteractiveIterations,
    settledIterations: quality.defaultSettledIterations,
  };
}

export function createDefaultExtraState(): ExtraFractalState {
  return {
    settledTileCount: 1,
    lastSettledTileCount: 1,
    tilesAtMaxCount: 0,
    manualSettledOverride: false,
    forceInteractiveF32: false,
    f32TripCount: 0,
    f32CooldownUntil: 0,
    f32StickyUntil: 0,
    dprStepUpHoldUntil: 0,
    dprStepUpStreak: 0,
    lastDprStepUpAt: 0,
    coldInteractiveSeeded: false,
  };
}

/**
 * Selects settled target parameters ONCE on transition into settled-slice mode
 * so multi-pass accumulation never invalidates its history buffer mid-convergence.
 * Settled geometric fidelity (`settledIterations`, `settledEpsilon`, `settledSteps`) is
 * strictly deterministic per hardware tier — independent of interactive exploration history —
 * while prior interactive pressure or mobile heavy-fractal load pre-splits Sample 0
 * horizontal scissor tiles (`K >= 4`) to prevent long GPU queue stalls.
 */
export function selectSettledTargetOnce(
  state: AdaptationState,
  perfProfile: FractalPerfProfile,
  tierId: GpuTierId,
): boolean {
  const q = perfProfile.quality;
  const tierDefaults = getTierSettledDefaults(q, tierId);
  state.settledResolutionScale = 1.0;
  state.settledSteps = q.settledSteps;
  state.settledEpsilon = tierDefaults.settledEpsilon;
  state.settledIterations = tierDefaults.settledIterations;

  const hadInteractivePressure =
    state.interactiveIterations < q.defaultInteractiveIterations ||
    state.interactiveEpsilon > q.defaultInteractiveEpsilon ||
    state.interactiveResolutionScale < 1.0 ||
    state.interactiveSteps < q.interactiveSteps;

  return (
    tierId === 'mobile-low' ||
    hadInteractivePressure ||
    (tierId === 'mobile-high' && perfProfile.heavyF32PreSplit)
  );
}

function applySettledSliceEntry(
  state: AdaptationState,
  extra: ExtraFractalState,
  perfProfile: FractalPerfProfile,
  tierId: GpuTierId,
  maxTileCount: number,
): void {
  const shouldPreSplitTiles = selectSettledTargetOnce(state, perfProfile, tierId);
  const isHeavyMobile =
    (tierId === 'mobile-high' || tierId === 'mobile-low') && perfProfile.heavyF32PreSplit;
  const minPreSeedK = isHeavyMobile
    ? Math.min(maxTileCount, 8)
    : shouldPreSplitTiles
      ? Math.min(maxTileCount, 4)
      : 1;
  const rememberedK = Math.min(maxTileCount, Math.max(1, extra.lastSettledTileCount));
  extra.settledTileCount = Math.max(minPreSeedK, rememberedK);
  extra.tilesAtMaxCount = 0;
}

/**
 * Calculates a performance adjustment multiplier based on the current frame time error.
 */
export function calculateAdjustmentMultiplier(
  error: number,
  targetFrameTime: number,
  isInteracting: boolean,
): number {
  const errorRatio = error / targetFrameTime;

  let gain = isInteracting ? 0.5 : 0.8;
  let maxAdjustment = isInteracting ? 0.25 : 0.4;

  if (errorRatio > 2.0) {
    maxAdjustment = Math.min(6.0, errorRatio * 0.75);
    gain = 1.0;
  } else if (isInteracting && errorRatio > 1.0) {
    maxAdjustment = Math.min(2.5, errorRatio * 0.85);
    gain = 0.85;
  }

  const adjustment = Math.max(-maxAdjustment, Math.min(maxAdjustment, errorRatio * gain));
  return 1 + adjustment;
}

/**
 * Interactive 4-tier load-shedding cascade with exact spillover:
 * resolution scale -> raymarch steps -> surface epsilon -> emergency iterations.
 */
export function applyInteractiveDegradation(
  state: AdaptationState,
  quality: FractalQualityProfile,
  multiplier: number,
  minInteractiveScale: number,
  dprSteps: number,
  minInteractiveStepsOverride?: number,
  maxInteractiveDprOverride?: number,
): boolean {
  const minInteractiveSteps = minInteractiveStepsOverride ?? quality.minInteractiveSteps;
  const effMaxDpr =
    typeof maxInteractiveDprOverride === 'number' &&
    Number.isFinite(maxInteractiveDprOverride) &&
    maxInteractiveDprOverride > 0
      ? maxInteractiveDprOverride
      : dprSteps / 4;
  let updated = false;
  let remaining = multiplier;

  // Tier 0: Release sub-pixel bonus polish back toward default before shedding resolution.
  if (remaining > 1.001 && state.interactiveEpsilon < quality.defaultInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    if (multiplier > 1.35) {
      state.interactiveEpsilon = quality.defaultInteractiveEpsilon;
      remaining = Math.max(1.0, remaining / 1.15);
      updated = true;
    } else {
      const nextEps = Math.min(quality.defaultInteractiveEpsilon, prevEps * remaining);
      if (nextEps > prevEps) {
        remaining /= nextEps / prevEps;
        state.interactiveEpsilon = nextEps;
        updated = true;
      }
    }
  }

  // Tier 1: Resolution scale snapped across quantized DPR step boundaries
  if (remaining > 1.001 && state.interactiveResolutionScale > minInteractiveScale + 1e-6) {
    const prevScale = state.interactiveResolutionScale;
    const prevEff = quantizeInteractiveScale(prevScale, effMaxDpr, minInteractiveScale);
    const prevDpr = prevEff * effMaxDpr;
    const desired = Math.max(minInteractiveScale, prevEff / Math.sqrt(remaining));
    let nextScale = quantizeInteractiveScale(desired, effMaxDpr, minInteractiveScale);
    if (nextScale >= prevEff - 1e-6 && prevEff > minInteractiveScale + 1e-6) {
      const oneStepDown = stepDownDprValue(prevDpr) / effMaxDpr;
      nextScale = Math.max(minInteractiveScale, oneStepDown);
    }
    // Always treat 0.50x as a mandatory waypoint before dropping into sub-0.50x emergency rungs.
    const nextDpr = nextScale * effMaxDpr;
    if (prevDpr > 0.5 + 1e-6 && nextDpr < 0.5 - 1e-6) {
      nextScale = Math.max(minInteractiveScale, 0.5 / effMaxDpr);
    }
    if (nextScale < prevScale - 1e-6) {
      const used = prevEff > nextScale + 1e-6 ? (prevEff / nextScale) ** 2 : 1.0;
      state.interactiveResolutionScale = nextScale;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 2: Interactive raymarch steps
  if (remaining > 1.001 && state.interactiveSteps > minInteractiveSteps) {
    const prevSteps = state.interactiveSteps;
    const nextSteps = Math.max(minInteractiveSteps, Math.floor(prevSteps / remaining));
    if (nextSteps < prevSteps) {
      const used = prevSteps / nextSteps;
      state.interactiveSteps = nextSteps;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 3: Interactive epsilon
  if (remaining > 1.001 && state.interactiveEpsilon < quality.maxInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    const nextEps = Math.min(quality.maxInteractiveEpsilon, prevEps * remaining);
    if (nextEps > prevEps) {
      const used = nextEps / prevEps;
      state.interactiveEpsilon = nextEps;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 4: Emergency interactive iteration survival floor
  if (remaining > 1.001 && state.interactiveIterations > quality.minInteractiveIterations) {
    const prevIter = state.interactiveIterations;
    const nextIter = Math.max(
      quality.minInteractiveIterations,
      Math.floor(prevIter / Math.sqrt(remaining)),
    );
    if (nextIter < prevIter) {
      state.interactiveIterations = nextIter;
      updated = true;
    }
  }

  return updated;
}

/**
 * Reverse-order interactive quality recovery:
 * iterations -> epsilon -> steps -> resolution scale -> sub-pixel epsilon polish.
 */
export function applyInteractiveRecovery(
  state: AdaptationState,
  quality: FractalQualityProfile,
  multiplier: number,
  canRecoverResolutionScale: boolean = true,
  minInteractiveScale: number = 1.0 / 1.5,
  dprSteps: number = 4,
  maxInteractiveDprOverride?: number,
): boolean {
  const effMaxDpr =
    typeof maxInteractiveDprOverride === 'number' &&
    Number.isFinite(maxInteractiveDprOverride) &&
    maxInteractiveDprOverride > 0
      ? maxInteractiveDprOverride
      : dprSteps / 4;
  let updated = false;
  let budget = 1 / multiplier;

  if (budget > 1.001 && state.interactiveIterations < quality.defaultInteractiveIterations) {
    const prevIter = state.interactiveIterations;
    const nextIter = Math.min(
      quality.defaultInteractiveIterations,
      Math.ceil(prevIter * Math.sqrt(budget)),
    );
    if (nextIter > prevIter) {
      budget /= nextIter / prevIter;
      state.interactiveIterations = nextIter;
      updated = true;
    }
  }

  if (budget > 1.001 && state.interactiveEpsilon > quality.defaultInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    const nextEps = Math.max(quality.defaultInteractiveEpsilon, prevEps / budget);
    if (nextEps < prevEps) {
      budget /= prevEps / nextEps;
      state.interactiveEpsilon = nextEps;
      updated = true;
    }
  }

  if (budget > 1.001 && state.interactiveSteps < quality.interactiveSteps) {
    const prevSteps = state.interactiveSteps;
    const nextSteps = Math.min(quality.interactiveSteps, Math.ceil(prevSteps * budget));
    if (nextSteps > prevSteps) {
      budget /= nextSteps / prevSteps;
      state.interactiveSteps = nextSteps;
      updated = true;
    }
  }

  if (canRecoverResolutionScale && budget > 1.001 && state.interactiveResolutionScale < 1.0) {
    const prevScale = state.interactiveResolutionScale;
    const prevEff = quantizeInteractiveScale(prevScale, effMaxDpr, minInteractiveScale);
    const curDpr = prevEff * effMaxDpr;
    const desired = Math.min(1.0, prevEff * Math.sqrt(budget));
    const nextRungDpr = Math.min(effMaxDpr, stepUpDprValue(curDpr));
    let targetRungDpr = Math.min(
      effMaxDpr,
      nextRungDpr,
      quantizeDprValue(desired * effMaxDpr, false),
    );
    if (targetRungDpr <= curDpr + 1e-6 && curDpr < effMaxDpr - 1e-6) {
      const oneStepUp = Math.min(1.0, nextRungDpr / effMaxDpr);
      if (desired >= prevEff + (oneStepUp - prevEff) * 0.25 || budget >= 1.05) {
        targetRungDpr = nextRungDpr;
      }
    }
    if (targetRungDpr > curDpr + 1e-6 || prevScale < prevEff - 1e-6) {
      let nextScale = targetRungDpr / effMaxDpr;
      if (targetRungDpr > curDpr + 1e-6 && targetRungDpr < effMaxDpr - 1e-6) {
        // Clear calculateTargetDpr's UPWARD_DPR_HYSTERESIS while staying strictly below the next rung above targetRungDpr.
        nextScale = Math.min(1.0, (targetRungDpr + UPWARD_DPR_HYSTERESIS + 0.005) / effMaxDpr);
      }
      nextScale = Math.min(1.0, nextScale);
      if (nextScale > prevScale + 1e-6) {
        const used =
          curDpr > 0 && targetRungDpr > curDpr
            ? (targetRungDpr / curDpr) ** 2
            : (nextScale / prevScale) ** 2;
        budget /= Math.max(1.0, used);
        state.interactiveResolutionScale = nextScale;
        updated = true;
      }
    }
  }

  if (
    state.interactiveResolutionScale >= 1.0 &&
    state.interactiveSteps >= quality.interactiveSteps &&
    budget > 1.001 &&
    state.interactiveEpsilon > quality.minInteractiveEpsilon
  ) {
    const nextEps = Math.max(quality.minInteractiveEpsilon, state.interactiveEpsilon / budget);
    if (nextEps < state.interactiveEpsilon) {
      state.interactiveEpsilon = nextEps;
      updated = true;
    }
  }

  return updated;
}

/**
 * Severe-lag degradation in settled mode: sheds resolution scale first before relaxing
 * epsilon, iterations, and raymarch steps down toward fixed catalog floors.
 */
export function applySettledLagDegradation(
  state: AdaptationState,
  perfProfile: FractalPerfProfile,
  splitMultiplier: number,
  minSettledScale: number,
  isDeepZoom: boolean = false,
  respectInteractiveFloors: boolean = false,
): boolean {
  const quality = perfProfile.quality;
  const stepCap = perfProfile.deepZoomSettledStepCap;
  let updated = false;
  const dampenedMultiplier = Math.pow(splitMultiplier, 0.5);
  let remaining = dampenedMultiplier;

  if (remaining > 1.001 && state.settledResolutionScale > minSettledScale) {
    const prevScale = state.settledResolutionScale;
    const nextScale = Math.max(minSettledScale, prevScale / Math.sqrt(remaining));
    if (nextScale < prevScale) {
      const used = (prevScale / nextScale) ** 2;
      state.settledResolutionScale = nextScale;
      remaining /= used;
      updated = true;
    }
  }

  if (remaining > 1.001) {
    const remSplit = Math.sqrt(remaining);
    const maxLagEps = respectInteractiveFloors
      ? state.interactiveEpsilon
      : Math.max(quality.defaultSettledEpsilon, quality.defaultInteractiveEpsilon);
    if (state.settledEpsilon < maxLagEps) {
      const nextEps = Math.min(maxLagEps, state.settledEpsilon * remSplit);
      if (nextEps > state.settledEpsilon) {
        state.settledEpsilon = nextEps;
        updated = true;
      }
    }
    const minLagIters = respectInteractiveFloors
      ? state.interactiveIterations
      : quality.minSettledIterations;
    if (state.settledIterations > minLagIters) {
      const nextIter = Math.max(
        minLagIters,
        Math.floor(state.settledIterations / remSplit),
      );
      if (nextIter < state.settledIterations) {
        state.settledIterations = nextIter;
        updated = true;
      }
    }
    const baseSettledSteps = isDeepZoom
      ? Math.min(state.settledSteps, stepCap.base)
      : state.settledSteps;
    const baseInteractiveSteps = respectInteractiveFloors
      ? state.interactiveSteps
      : quality.interactiveSteps;
    const minLagSteps = isDeepZoom
      ? Math.min(stepCap.floor, baseInteractiveSteps)
      : baseInteractiveSteps;
    if (baseSettledSteps > minLagSteps) {
      const nextSteps = Math.max(minLagSteps, Math.floor(baseSettledSteps / remSplit));
      if (nextSteps < state.settledSteps) {
        state.settledSteps = nextSteps;
        updated = true;
      }
    }
  }

  return updated;
}

/**
 * Legacy settled progressive refinement (5 FPS target) and severe-lag protection.
 */
export function applySettledAdjustment(
  state: AdaptationState,
  perfProfile: FractalPerfProfile,
  multiplier: number,
  splitMultiplier: number,
  minSettledScale: number,
): boolean {
  const quality = perfProfile.quality;
  let updated = false;

  if (multiplier < 1) {
    if (state.settledResolutionScale < 1.0) {
      const nextScale = Math.min(1.0, state.settledResolutionScale / splitMultiplier);
      if (nextScale > state.settledResolutionScale) {
        state.settledResolutionScale = nextScale;
        updated = true;
      }
    }
    if (state.settledEpsilon > quality.minSettledEpsilon) {
      const nextEps = Math.max(quality.minSettledEpsilon, state.settledEpsilon * splitMultiplier);
      if (nextEps < state.settledEpsilon) {
        state.settledEpsilon = nextEps;
        updated = true;
      }
    }
    if (state.settledIterations < quality.maxSettledIterations) {
      const nextIter = Math.min(
        quality.maxSettledIterations,
        Math.ceil(state.settledIterations / splitMultiplier),
      );
      if (nextIter > state.settledIterations) {
        state.settledIterations = nextIter;
        updated = true;
      }
    }
    if (state.settledSteps < quality.settledSteps) {
      const nextSteps = Math.min(
        quality.settledSteps,
        Math.ceil(state.settledSteps / splitMultiplier),
      );
      if (nextSteps > state.settledSteps) {
        state.settledSteps = nextSteps;
        updated = true;
      }
    }
  } else if (multiplier > 2.5) {
    updated = applySettledLagDegradation(
      state,
      perfProfile,
      splitMultiplier,
      minSettledScale,
      false,
      true,
    );
  }

  return updated;
}

export class PerformanceController {
  private readonly states: Record<number, AdaptationState> = {};
  private readonly extras: Record<number, ExtraFractalState> = {};

  private fractalType: number;
  private isInteracting: boolean;
  private options?: PerformanceAdaptationOptions;

  private lastUpdate = 0;
  private lastNow = 0;
  private needsRateLimitAnchor = false;
  private smoothedDelta = 0;
  private sampleCount = 0;
  private smoothedGpuDelta = 0;
  private gpuSampleCount = 0;
  private consecutiveSlowCount = 0;
  private consecutiveSevereStallCount = 0;
  private lastMoving = false;
  private lastInteractionState: boolean;
  private lastTierId: GpuTierId | undefined = undefined;
  private lastFractalType: number;
  private lastCameraJumpId: number | undefined = undefined;
  private lastPrecisionDemand = 0;
  private lastIsDeepZoom = false;
  private dprDrainFrames = 0;
  private dirty = false;

  constructor(
    fractalType: number = 0,
    isInteracting: boolean = false,
    options?: PerformanceAdaptationOptions,
  ) {
    this.fractalType = fractalType;
    this.isInteracting = isInteracting;
    this.options = options;
    this.lastInteractionState = isInteracting;
    this.lastFractalType = fractalType;
    this.lastIsDeepZoom = Boolean(options?.isDeepZoom);
    this.ensureFractal(fractalType);
  }

  ensureFractal(fractalType: number): { state: AdaptationState; extra: ExtraFractalState } {
    if (!this.states[fractalType]) {
      const perfProfile = getFractalDefinition(fractalType).perfProfile;
      this.states[fractalType] = createDefaultAdaptationState(perfProfile.quality);
    }
    if (!this.extras[fractalType]) {
      this.extras[fractalType] = createDefaultExtraState();
    }
    return {
      state: this.states[fractalType],
      extra: this.extras[fractalType],
    };
  }

  consumeDirty(): boolean {
    const wasDirty = this.dirty;
    this.dirty = false;
    return wasDirty;
  }

  private resetEmaCounters(anchorRateLimit: boolean): void {
    this.sampleCount = 0;
    this.smoothedDelta = 1 / 30;
    this.smoothedGpuDelta = 0;
    this.gpuSampleCount = 0;
    this.consecutiveSlowCount = 0;
    this.consecutiveSevereStallCount = 0;
    this.dprDrainFrames = 0;
    if (anchorRateLimit) {
      this.needsRateLimitAnchor = true;
    }
  }

  /**
   * Synchronizes current React/caller context (`fractalType`, `isInteracting`, `options`)
   * with the internal controller state machine and returns `true` when observable state changed.
   */
  syncContext(
    fractalType: number,
    isInteracting: boolean,
    options?: PerformanceAdaptationOptions,
  ): boolean {
    this.fractalType = fractalType;
    this.isInteracting = isInteracting;
    this.options = options;

    const { state, extra } = this.ensureFractal(fractalType);
    const perfProfile = getFractalDefinition(fractalType).perfProfile;
    const { minInteractiveScale } = resolveScaleFloors(options);
    let changed = false;

    if (state.interactiveResolutionScale < minInteractiveScale) {
      state.interactiveResolutionScale = minInteractiveScale;
      changed = true;
    }

    const tierId = options?.tierId;
    const tierChanged = tierId !== this.lastTierId;
    const prevFractalType = this.lastFractalType;
    const fractalChanged = fractalType !== prevFractalType;
    this.lastTierId = tierId;
    this.lastFractalType = fractalType;

    if (fractalChanged) {
      const prevExtra = this.extras[prevFractalType];
      if (prevExtra) {
        prevExtra.forceInteractiveF32 = false;
        prevExtra.f32TripCount = 0;
        prevExtra.f32CooldownUntil = 0;
        prevExtra.f32StickyUntil = 0;
        prevExtra.dprStepUpHoldUntil = 0;
        prevExtra.dprStepUpStreak = 0;
        prevExtra.lastDprStepUpAt = 0;
        prevExtra.lastSettledTileCount = 1;
        prevExtra.tilesAtMaxCount = 0;
      }
      this.lastMoving = false;
      this.resetEmaCounters(true);
      changed = true;
    }

    const nextIsDeepZoom = Boolean(options?.isDeepZoom);
    const isSplitKernel = isSplitDf64Kernel(options?.df64Kernel);
    const effectiveMinSteps = resolveEffectiveMinInteractiveSteps(
      perfProfile.quality,
      nextIsDeepZoom,
      isSplitKernel,
    );
    if (state.interactiveSteps < effectiveMinSteps) {
      state.interactiveSteps = effectiveMinSteps;
      changed = true;
    }

    const effMaxDprCtx = resolveEffectiveMaxInteractiveDpr(
      minInteractiveScale,
      options?.maxInteractiveDpr,
    );
    const enteredDeepZoom = nextIsDeepZoom && !this.lastIsDeepZoom;
    const hadPriorFrame = this.lastNow > 0 || this.sampleCount > 0 || this.gpuSampleCount > 0;
    const deepZoomRegimeChanged =
      !fractalChanged && hadPriorFrame && this.lastIsDeepZoom !== nextIsDeepZoom;
    let coldSeededDprChanged = false;
    if (tierId !== undefined && (tierChanged || fractalChanged || enteredDeepZoom)) {
      if (
        (tierId === 'mobile-high' || tierId === 'mobile-low') &&
        (perfProfile.heavyF32PreSplit || nextIsDeepZoom) &&
        !extra.coldInteractiveSeeded &&
        !extra.manualSettledOverride
      ) {
        extra.coldInteractiveSeeded = true;
        if (state.interactiveResolutionScale >= 1.0 - 1e-6 && effMaxDprCtx > 0.5 + 1e-6) {
          const seeded = Math.max(minInteractiveScale, 0.5);
          if (seeded < state.interactiveResolutionScale - 1e-6) {
            state.interactiveResolutionScale = seeded;
            coldSeededDprChanged = true;
            changed = true;
          }
        }
      }
      if ((tierChanged || fractalChanged) && !isInteracting && !extra.manualSettledOverride) {
        const maxTileCount = Math.round(clampFiniteNum(options?.maxTileCount, 1, 32, 16));
        applySettledSliceEntry(state, extra, perfProfile, tierId, maxTileCount);
        changed = true;
      }
    }

    const effectiveDemand = options?.precisionDemand ?? options?.zoom;
    if (options?.cameraJumpId !== undefined) {
      if (this.lastCameraJumpId !== undefined && options.cameraJumpId !== this.lastCameraJumpId) {
        if (extra.lastSettledTileCount > 1) {
          extra.lastSettledTileCount = 1;
        }
        clearDprStepUpBackoff(extra);
      }
      this.lastCameraJumpId = options.cameraJumpId;
    }
    if (fractalChanged) {
      this.lastPrecisionDemand = effectiveDemand && effectiveDemand > 0 ? effectiveDemand : 0;
      this.lastIsDeepZoom = nextIsDeepZoom;
    } else {
      if (deepZoomRegimeChanged) {
        this.resetEmaCounters(false);
        if (coldSeededDprChanged) {
          this.dprDrainFrames = 1;
        }
      }
      if (this.lastIsDeepZoom && !nextIsDeepZoom) {
        clearDprStepUpBackoff(extra);
      }
      this.lastIsDeepZoom = nextIsDeepZoom;
      if (effectiveDemand !== undefined && effectiveDemand > 0) {
        if (this.lastPrecisionDemand > 0) {
          const logJump = Math.abs(Math.log2(effectiveDemand / this.lastPrecisionDemand));
          if (logJump >= 2.0) {
            if (effectiveDemand < this.lastPrecisionDemand * 0.25) {
              clearDprStepUpBackoff(extra);
            }
            if (extra.lastSettledTileCount > 1) {
              extra.lastSettledTileCount =
                effectiveDemand < this.lastPrecisionDemand * 0.25
                  ? 1
                  : Math.max(1, Math.floor(extra.lastSettledTileCount / 4));
            }
          }
        }
        this.lastPrecisionDemand = effectiveDemand;
      }
    }
    const interactiveDprCtx =
      quantizeInteractiveScale(state.interactiveResolutionScale, effMaxDprCtx, minInteractiveScale) *
      effMaxDprCtx;
    const valveAllowed = canUseInteractiveF32Valve(
      perfProfile,
      options,
      effectiveDemand,
      interactiveDprCtx,
    );
    const valveDisallowed = !valveAllowed;
    const stillMoving = Boolean(this.lastMoving);
    if (valveDisallowed && extra.f32StickyUntil > 0) {
      extra.f32StickyUntil = 0;
    }
    if (extra.forceInteractiveF32 && ((!isInteracting && !stillMoving) || valveDisallowed)) {
      extra.forceInteractiveF32 = false;
      extra.f32TripCount = 0;
      extra.f32CooldownUntil = 0;
      changed = true;
    }

    if (isInteracting !== this.lastInteractionState) {
      if (isInteracting) {
        if (extra.manualSettledOverride) {
          extra.manualSettledOverride = false;
          changed = true;
        }
        const canPreEngageF32 = Boolean(
          !extra.forceInteractiveF32 &&
            extra.f32StickyUntil > 0 &&
            this.lastNow > 0 &&
            this.lastNow < extra.f32StickyUntil &&
            valveAllowed,
        );
        if (canPreEngageF32) {
          extra.forceInteractiveF32 = true;
          extra.f32TripCount = Math.max(1, extra.f32TripCount);
          extra.f32CooldownUntil = Math.max(extra.f32CooldownUntil, this.lastNow + 3000);
          changed = true;
        }
        this.lastInteractionState = true;
        this.resetEmaCounters(true);
      } else if (!this.lastMoving) {
        extra.forceInteractiveF32 = false;
        extra.f32TripCount = 0;
        extra.f32CooldownUntil = 0;
        if (!extra.manualSettledOverride) {
          if (tierId !== undefined) {
            const maxTileCount = Math.round(clampFiniteNum(options?.maxTileCount, 1, 32, 16));
            applySettledSliceEntry(state, extra, perfProfile, tierId, maxTileCount);
          } else {
            extra.settledTileCount = 1;
            extra.tilesAtMaxCount = 0;
            state.settledEpsilon = state.interactiveEpsilon;
            state.settledIterations = state.interactiveIterations;
            state.settledResolutionScale = 1.0;
          }
        } else {
          extra.settledTileCount = 1;
          extra.tilesAtMaxCount = 0;
        }
        changed = true;
        this.lastInteractionState = false;
        this.resetEmaCounters(false);
      }
    }

    return changed;
  }

  onFrameTime(delta: number, now: number, sliceMeta?: FrameTimeSliceMeta): boolean | 'waiting' {
    if (!Number.isFinite(delta) || delta <= 0 || !Number.isFinite(now)) return 'waiting';
    this.lastNow = now;
    const perfProfile = getFractalDefinition(this.fractalType).perfProfile;
    const quality = perfProfile.quality;
    const { state, extra } = this.ensureFractal(this.fractalType);
    const opts = this.options;
    const tierId = opts?.tierId;
    const isSliceMode = tierId !== undefined || sliceMeta?.mode === 'settled-slice';
    const { minInteractiveScale, minSettledScale } = resolveScaleFloors(opts);

    if (sliceMeta?.isMoving !== undefined) {
      this.lastMoving = sliceMeta.isMoving;
    } else if (sliceMeta?.mode === 'settled-slice') {
      this.lastMoving = false;
    }
    const isSmoothingTail =
      !this.isInteracting && sliceMeta?.mode === 'interactive' && Boolean(sliceMeta.isMoving);
    const effectiveInteracting = this.isInteracting || isSmoothingTail;

    if (effectiveInteracting !== this.lastInteractionState) {
      if (effectiveInteracting) {
        if (extra.manualSettledOverride) {
          extra.manualSettledOverride = false;
          this.dirty = true;
        }
        const effDemand = opts?.precisionDemand ?? opts?.zoom;
        const effMaxDprPre = resolveEffectiveMaxInteractiveDpr(
          minInteractiveScale,
          opts?.maxInteractiveDpr,
        );
        const curDprPre =
          quantizeInteractiveScale(
            state.interactiveResolutionScale,
            effMaxDprPre,
            minInteractiveScale,
          ) * effMaxDprPre;
        const canPreEngageF32 = Boolean(
          !extra.forceInteractiveF32 &&
            extra.f32StickyUntil > 0 &&
            now < extra.f32StickyUntil &&
            canUseInteractiveF32Valve(perfProfile, opts, effDemand, curDprPre),
        );
        if (canPreEngageF32) {
          extra.forceInteractiveF32 = true;
          extra.f32TripCount = Math.max(1, extra.f32TripCount);
          extra.f32CooldownUntil = Math.max(extra.f32CooldownUntil, now + 3000);
          this.dirty = true;
        }
        this.lastUpdate = now;
        this.needsRateLimitAnchor = false;
      } else {
        extra.forceInteractiveF32 = false;
        extra.f32TripCount = 0;
        extra.f32CooldownUntil = 0;
        if (!extra.manualSettledOverride) {
          if (tierId !== undefined) {
            const maxTileCount = Math.round(clampFiniteNum(opts?.maxTileCount, 1, 32, 16));
            applySettledSliceEntry(state, extra, perfProfile, tierId, maxTileCount);
          } else {
            extra.settledTileCount = 1;
            extra.tilesAtMaxCount = 0;
            state.settledEpsilon = state.interactiveEpsilon;
            state.settledIterations = state.interactiveIterations;
            state.settledResolutionScale = 1.0;
          }
        } else {
          extra.settledTileCount = 1;
          extra.tilesAtMaxCount = 0;
        }
        this.dirty = true;
      }
      this.lastInteractionState = effectiveInteracting;
      this.sampleCount = 0;
      this.smoothedDelta = !effectiveInteracting ? Math.min(delta, 1 / 30) : delta;
      this.smoothedGpuDelta = 0;
      this.gpuSampleCount = 0;
      this.consecutiveSlowCount = 0;
      this.consecutiveSevereStallCount = 0;
    } else if (effectiveInteracting && this.needsRateLimitAnchor) {
      this.lastUpdate = now;
      this.needsRateLimitAnchor = false;
    }

    if (!effectiveInteracting && isSliceMode && sliceMeta?.mode === 'interactive') {
      return 'waiting';
    }
    if (effectiveInteracting && sliceMeta?.isSyntheticFirstFrame) {
      return 'waiting';
    }

    const interactiveTargetSec =
      clampFiniteNum(opts?.interactiveTargetMs, 8, 250, 1000 / 30) / 1000;
    const budgetMs = clampFiniteNum(opts?.sliceBudgetMs, 4, 250, 24);
    const currentTargetSec = effectiveInteracting
      ? interactiveTargetSec
      : isSliceMode
        ? budgetMs / 1000
        : 1 / 5;

    if (
      effectiveInteracting &&
      sliceMeta?.gpuProbePending &&
      delta <= currentTargetSec * 1.15
    ) {
      return 'waiting';
    }

    if (effectiveInteracting && this.dprDrainFrames > 0) {
      if (delta <= 0.2) {
        this.dprDrainFrames -= 1;
        return 'waiting';
      }
      this.dprDrainFrames = 0;
    }

    // Ignore isolated > 500ms wall-clock stalls in interactive mode
    if (effectiveInteracting && delta > 0.5 && this.consecutiveSevereStallCount === 0) {
      this.consecutiveSevereStallCount = 1;
      return 'waiting';
    }

    if (delta > 0.35) {
      this.consecutiveSevereStallCount += 1;
    } else {
      this.consecutiveSevereStallCount = 0;
    }

    if (delta > currentTargetSec * 1.15) {
      this.consecutiveSlowCount += 1;
    } else {
      this.consecutiveSlowCount = 0;
    }

    this.sampleCount++;

    if (
      effectiveInteracting &&
      typeof sliceMeta?.gpuDeltaSec === 'number' &&
      Number.isFinite(sliceMeta.gpuDeltaSec) &&
      sliceMeta.gpuDeltaSec > 0
    ) {
      this.gpuSampleCount += 1;
      if (this.gpuSampleCount === 1) {
        this.smoothedGpuDelta = sliceMeta.gpuDeltaSec;
      } else {
        const gpuAlpha = sliceMeta.gpuDeltaSec > this.smoothedGpuDelta ? 0.35 : 0.25;
        this.smoothedGpuDelta =
          this.smoothedGpuDelta * (1 - gpuAlpha) + sliceMeta.gpuDeltaSec * gpuAlpha;
      }
    }

    if (this.sampleCount === 1) {
      this.smoothedDelta = !effectiveInteracting ? Math.min(delta, 1 / 30) : delta;
    } else {
      const baseWindowSize = effectiveInteracting ? 30 : 15;
      const isLaggingRelative = delta > this.smoothedDelta;
      const effectiveWindowSize = isLaggingRelative
        ? Math.max(2, baseWindowSize / 3)
        : baseWindowSize;
      let alpha = 1.0 / Math.min(this.sampleCount, effectiveWindowSize);
      let fastRecoveryFloor = Math.max(currentTargetSec * 0.65, 0.0185);
      if (effectiveInteracting) {
        const effMaxDprForEma = resolveEffectiveMaxInteractiveDpr(
          minInteractiveScale,
          opts?.maxInteractiveDpr,
        );
        const curDprForEma =
          quantizeInteractiveScale(
            state.interactiveResolutionScale,
            effMaxDprForEma,
            minInteractiveScale,
          ) * effMaxDprForEma;
        fastRecoveryFloor =
          curDprForEma < 0.5 - 1e-6
            ? Math.max(currentTargetSec * 0.65, 0.0185)
            : Math.max(currentTargetSec * 0.48, 0.0185);
      }

      if (
        delta > this.smoothedDelta * 1.5 &&
        delta > 0.1 &&
        (!effectiveInteracting || this.consecutiveSlowCount >= 2)
      ) {
        alpha = 0.9;
      } else if (this.smoothedDelta > currentTargetSec * 2.0 && delta < currentTargetSec) {
        alpha = Math.max(alpha, 0.5);
      } else if (
        this.smoothedDelta > currentTargetSec * 1.15 &&
        delta < currentTargetSec * 0.85
      ) {
        alpha = Math.max(alpha, 0.25);
      } else if (
        effectiveInteracting &&
        this.smoothedDelta > fastRecoveryFloor &&
        delta < fastRecoveryFloor
      ) {
        alpha = Math.max(alpha, 0.18);
      }

      this.smoothedDelta = this.smoothedDelta * (1 - alpha) + delta * alpha;
    }

    // In settled-slice mode, subdivide tiles BEFORE degrading quality
    if (!effectiveInteracting && isSliceMode) {
      const sliceTargetSec = budgetMs / 1000;
      const maxTileCount = Math.round(clampFiniteNum(opts?.maxTileCount, 1, 32, 16));
      if (sliceMeta?.tileCount !== undefined && sliceMeta.tileCount > extra.settledTileCount) {
        const syncedTiles = Math.min(maxTileCount, Math.floor(sliceMeta.tileCount));
        if (syncedTiles !== extra.settledTileCount) {
          const reachedMax = syncedTiles >= maxTileCount && extra.settledTileCount < maxTileCount;
          extra.settledTileCount = syncedTiles;
          if (reachedMax) {
            extra.tilesAtMaxCount = 0;
          }
          this.dirty = true;
        }
      }
      const sliceMs = delta * 1000;
      const smoothedSliceMs = this.smoothedDelta * 1000;

      if (
        (sliceMs > 1.25 * budgetMs || smoothedSliceMs > 1.25 * budgetMs) &&
        extra.settledTileCount < maxTileCount
      ) {
        const jumpTwo =
          sliceMs > 2.5 * budgetMs && extra.settledTileCount * 4 <= maxTileCount;
        extra.settledTileCount = jumpTwo
          ? extra.settledTileCount * 4
          : Math.min(maxTileCount, extra.settledTileCount * 2);
        extra.lastSettledTileCount = Math.max(extra.lastSettledTileCount, extra.settledTileCount);
        extra.tilesAtMaxCount = 0;
        this.smoothedDelta = sliceTargetSec;
        this.sampleCount = 0;
        this.lastUpdate = now;
        this.dirty = true;
        return true;
      }

      const isSample0Or1End =
        (sliceMeta?.sampleIndex ?? 0) <= 1 &&
        sliceMeta?.tileIndex !== undefined &&
        sliceMeta?.tileCount !== undefined &&
        sliceMeta.tileIndex >= sliceMeta.tileCount - 1;
      if (
        extra.lastSettledTileCount > 1 &&
        ((sliceMeta?.completedAccumulation && smoothedSliceMs < 0.45 * budgetMs) ||
          (isSample0Or1End && sliceMs < 0.35 * budgetMs && smoothedSliceMs < 0.45 * budgetMs))
      ) {
        const divisor = smoothedSliceMs < 0.25 * budgetMs ? 4 : 2;
        extra.lastSettledTileCount = Math.max(1, Math.floor(extra.lastSettledTileCount / divisor));
      }

      let isEarlyAtMaxTiles = false;
      if (extra.settledTileCount >= maxTileCount) {
        isEarlyAtMaxTiles = extra.tilesAtMaxCount < 4;
        extra.tilesAtMaxCount += 1;
      }

      const severeSliceFloorSec = Math.max(0.16, sliceTargetSec * 5);
      if (now - this.lastUpdate < 66) return 'waiting';
      if (this.sampleCount < 3 && delta <= severeSliceFloorSec) return 'waiting';

      this.lastUpdate = now;

      const error = this.smoothedDelta - sliceTargetSec;
      if (Math.abs(error) < sliceTargetSec * 0.15) {
        return false;
      }

      const multiplier = calculateAdjustmentMultiplier(error, sliceTargetSec, false);
      const splitMultiplier = Math.sqrt(multiplier);

      let updated = false;
      const isEarlySampleZero =
        (sliceMeta?.sampleIndex ?? 0) === 0 && (sliceMeta?.tileIndex ?? 0) < 4;
      if (
        extra.settledTileCount >= maxTileCount &&
        multiplier > 2.5 &&
        (isEarlySampleZero || isEarlyAtMaxTiles || delta > 0.6) &&
        this.smoothedDelta > severeSliceFloorSec &&
        !extra.manualSettledOverride
      ) {
        updated = applySettledLagDegradation(
          state,
          perfProfile,
          splitMultiplier,
          minSettledScale,
          Boolean(opts?.isDeepZoom),
        );
        if (updated) {
          this.smoothedDelta = sliceTargetSec;
          this.sampleCount = 0;
        }
      }

      if (updated) {
        this.dirty = true;
      }
      return updated;
    }

    if (now - this.lastUpdate < 66) return 'waiting';
    if (effectiveInteracting) {
      if (
        this.sampleCount < 3 &&
        this.consecutiveSevereStallCount < 2 &&
        !(this.consecutiveSlowCount >= 2 && delta > interactiveTargetSec * 2.0)
      ) {
        return 'waiting';
      }
    } else if (this.sampleCount < 3 && delta <= 0.1) {
      return 'waiting';
    }

    this.lastUpdate = now;

    const targetFrameTime = effectiveInteracting ? interactiveTargetSec : 1 / 5;
    const error = this.smoothedDelta - targetFrameTime;

    const effectiveDemand = opts?.precisionDemand ?? opts?.zoom;
    const isSplitKernel = isSplitDf64Kernel(opts?.df64Kernel);
    const effectiveMinSteps = resolveEffectiveMinInteractiveSteps(
      quality,
      Boolean(opts?.isDeepZoom),
      isSplitKernel,
    );
    const effMaxDprForValve = resolveEffectiveMaxInteractiveDpr(
      minInteractiveScale,
      opts?.maxInteractiveDpr,
    );
    const getCanUseF32Valve = (): boolean => {
      const curDpr =
        quantizeInteractiveScale(
          state.interactiveResolutionScale,
          effMaxDprForValve,
          minInteractiveScale,
        ) * effMaxDprForValve;
      return canUseInteractiveF32Valve(perfProfile, opts, effectiveDemand, curDpr);
    };

    const maybeReleaseForceF32 = (): boolean => {
      if (!effectiveInteracting || !extra.forceInteractiveF32) return false;
      const canUse = getCanUseF32Valve();
      const isFullyRecovered =
        state.interactiveResolutionScale >= 1.0 - 1e-6 &&
        state.interactiveSteps >= quality.interactiveSteps &&
        state.interactiveEpsilon <= quality.defaultInteractiveEpsilon + 1e-9 &&
        state.interactiveIterations >= quality.defaultInteractiveIterations;
      const cooldownActive = now < extra.f32CooldownUntil || extra.f32TripCount >= 2;
      if (!canUse || (isFullyRecovered && !cooldownActive)) {
        extra.forceInteractiveF32 = false;
        extra.f32StickyUntil = 0;
        if (!canUse) {
          extra.f32TripCount = 0;
          extra.f32CooldownUntil = 0;
        }
        this.dirty = true;
        return true;
      }
      return false;
    };

    const maybeDecayDprBackoffStreak = () => {
      if (extra.dprStepUpStreak <= 0) return;
      const sustainedAfterStepUp =
        extra.lastDprStepUpAt > 0 && now - extra.lastDprStepUpAt >= 4000;
      const expiredLongIdle =
        extra.lastDprStepUpAt === 0 &&
        extra.dprStepUpHoldUntil > 0 &&
        now >= extra.dprStepUpHoldUntil + 8000;
      if (sustainedAfterStepUp || expiredLongIdle) {
        extra.dprStepUpStreak = 0;
        extra.lastDprStepUpAt = 0;
      }
    };

    if (Math.abs(error) < targetFrameTime * 0.15) {
      if (effectiveInteracting) {
        maybeDecayDprBackoffStreak();
      }
      return maybeReleaseForceF32();
    }

    const multiplier = calculateAdjustmentMultiplier(error, targetFrameTime, effectiveInteracting);
    const splitMultiplier = Math.sqrt(multiplier);

    let updated = false;
    if (effectiveInteracting) {
      const prevScale = state.interactiveResolutionScale;
      const dprSteps = inferInteractiveDprSteps(minInteractiveScale, opts?.maxInteractiveDpr);
      const effMaxDpr = resolveEffectiveMaxInteractiveDpr(
        minInteractiveScale,
        opts?.maxInteractiveDpr,
      );
      if (multiplier > 1) {
        if (delta > targetFrameTime) {
          updated = applyInteractiveDegradation(
            state,
            quality,
            multiplier,
            minInteractiveScale,
            dprSteps,
            effectiveMinSteps,
            effMaxDpr,
          );
          if (state.interactiveResolutionScale < prevScale - 1e-6) {
            const hadRecentStepUp = extra.lastDprStepUpAt > 0;
            const elapsedSinceStepUp = now - extra.lastDprStepUpAt;
            if (hadRecentStepUp && elapsedSinceStepUp >= 0 && elapsedSinceStepUp < 4000) {
              extra.dprStepUpStreak = Math.min(2, extra.dprStepUpStreak + 1);
            } else if (hadRecentStepUp) {
              extra.dprStepUpStreak = 0;
            }
            extra.lastDprStepUpAt = 0;
            const prevEff = quantizeInteractiveScale(prevScale, effMaxDpr, minInteractiveScale);
            const nextEff = quantizeInteractiveScale(
              state.interactiveResolutionScale,
              effMaxDpr,
              minInteractiveScale,
            );
            const nextDpr = nextEff * effMaxDpr;
            const effectiveStreak = nextDpr < 0.5 - 1e-6 && !hadRecentStepUp ? 0 : extra.dprStepUpStreak;
            const baseHoldMs = nextDpr < 0.5 - 1e-6 ? 1000 : 2000;
            extra.dprStepUpHoldUntil = now + baseHoldMs * (1 << effectiveStreak);
            const reduction = prevEff > nextEff + 1e-6 ? (prevEff / nextEff) ** 2 : 1.5;
            this.smoothedDelta = Math.max(targetFrameTime * 0.95, this.smoothedDelta / reduction);
            this.gpuSampleCount = 0;
            this.sampleCount = 0;
            this.consecutiveSlowCount = 0;
            this.dprDrainFrames = 2;
          }
        }
      } else {
        maybeDecayDprBackoffStreak();
        const curDpr =
          quantizeInteractiveScale(state.interactiveResolutionScale, effMaxDpr, minInteractiveScale) *
          effMaxDpr;
        const nextRungDpr = Math.min(effMaxDpr, stepUpDprValue(curDpr));
        const rungCostRatio =
          curDpr > 1e-6 && nextRungDpr > curDpr + 1e-6 ? (nextRungDpr / curDpr) ** 2 : 1.5;
        const hasGpuProbe =
          this.gpuSampleCount >= 2 &&
          this.smoothedGpuDelta > 0;
        let canStepUpByLoad = false;
        if (hasGpuProbe) {
          const predictiveMargin = extra.dprStepUpStreak >= 1 ? 0.72 : 0.82;
          canStepUpByLoad =
            this.smoothedDelta <= interactiveTargetSec * 0.9 &&
            this.smoothedGpuDelta * rungCostRatio <= interactiveTargetSec * predictiveMargin;
        } else {
          const recoveryHeadroomRatio =
            curDpr < 0.5 - 1e-6 ? 0.65 : Math.min(0.62, Math.max(0.5, 0.82 / rungCostRatio));
          const dprRecoveryCeiling = Math.max(
            interactiveTargetSec * recoveryHeadroomRatio,
            0.0185,
          );
          canStepUpByLoad = this.smoothedDelta < dprRecoveryCeiling;
        }
        // Hold SPLIT mobile emergency F32 at <= 0.375x while active in (10k, 80k]
        // so fast F32 frames cannot step up to 0.50x, trip DF64 SPLIT, and oscillate.
        const isSplitF32EmergencyActive =
          extra.forceInteractiveF32 &&
          isSplitKernel &&
          (tierId === 'mobile-high' || tierId === 'mobile-low') &&
          effectiveDemand !== undefined &&
          effectiveDemand >= MAX_F32_FALLBACK_ZOOM;
        const canRecoverResolutionScale =
          now >= extra.dprStepUpHoldUntil &&
          canStepUpByLoad &&
          (!isSplitF32EmergencyActive || nextRungDpr <= MAX_SPLIT_F32_FALLBACK_DPR + 1e-6);
        updated = applyInteractiveRecovery(
          state,
          quality,
          multiplier,
          canRecoverResolutionScale,
          minInteractiveScale,
          dprSteps,
          effMaxDpr,
        );
        if (state.interactiveResolutionScale > prevScale + 1e-6) {
          extra.lastDprStepUpAt = now;
          const prevEff = quantizeInteractiveScale(prevScale, effMaxDpr, minInteractiveScale);
          const nextEff = quantizeInteractiveScale(
            state.interactiveResolutionScale,
            effMaxDpr,
            minInteractiveScale,
          );
          const expansion =
            prevEff > 1e-6 && nextEff > prevEff + 1e-6 ? (nextEff / prevEff) ** 2 : 1.5;
          this.smoothedDelta = Math.min(targetFrameTime * 0.95, this.smoothedDelta * expansion);
          this.gpuSampleCount = 0;
          this.sampleCount = 0;
          this.consecutiveSlowCount = 0;
          this.consecutiveSevereStallCount = 0;
          this.dprDrainFrames = 1;
          extra.dprStepUpHoldUntil = Math.max(extra.dprStepUpHoldUntil, now + 400);
        }
      }

      const tiersExhausted =
        state.interactiveResolutionScale <= minInteractiveScale + 1e-6 &&
        state.interactiveSteps <= effectiveMinSteps &&
        state.interactiveEpsilon >= quality.maxInteractiveEpsilon - 1e-9 &&
        state.interactiveIterations <= quality.minInteractiveIterations;

      const canUseF32Valve = getCanUseF32Valve();
      if (
        canUseF32Valve &&
        ((delta > 0.35 && this.consecutiveSevereStallCount >= 2) ||
          (tiersExhausted && this.smoothedDelta > 0.045))
      ) {
        if (!extra.forceInteractiveF32) {
          extra.forceInteractiveF32 = true;
          extra.f32TripCount += 1;
          extra.f32CooldownUntil = now + 3000;
          extra.f32StickyUntil = now + 15_000;
          this.dirty = true;
          updated = true;
        } else {
          extra.f32StickyUntil = Math.max(extra.f32StickyUntil, now + 15_000);
        }
      }

      if (maybeReleaseForceF32()) {
        updated = true;
      }
    } else if (!extra.manualSettledOverride) {
      updated = applySettledAdjustment(
        state,
        perfProfile,
        multiplier,
        splitMultiplier,
        minSettledScale,
      );
    }

    if (updated) {
      this.dirty = true;
    }

    return updated;
  }

  overrideKnobs(knobs: Partial<AdaptationState>): boolean {
    const { state, extra } = this.ensureFractal(this.fractalType);
    const { minInteractiveScale, minSettledScale } = resolveScaleFloors(this.options);
    let updated = false;
    let touchedSettled = false;

    if (
      typeof knobs.interactiveResolutionScale === 'number' &&
      Number.isFinite(knobs.interactiveResolutionScale)
    ) {
      const next = clampFiniteNum(
        knobs.interactiveResolutionScale,
        minInteractiveScale,
        1.0,
        state.interactiveResolutionScale,
      );
      if (Math.abs(next - state.interactiveResolutionScale) > 1e-9) {
        state.interactiveResolutionScale = next;
        updated = true;
      }
    }
    if (
      typeof knobs.settledResolutionScale === 'number' &&
      Number.isFinite(knobs.settledResolutionScale)
    ) {
      const next = clampFiniteNum(
        knobs.settledResolutionScale,
        minSettledScale,
        1.0,
        state.settledResolutionScale,
      );
      if (Math.abs(next - state.settledResolutionScale) > 1e-9) {
        state.settledResolutionScale = next;
        updated = true;
        touchedSettled = true;
      }
    }
    if (typeof knobs.interactiveSteps === 'number' && Number.isFinite(knobs.interactiveSteps)) {
      const next = Math.round(clampFiniteNum(knobs.interactiveSteps, 1, 800, state.interactiveSteps));
      if (next !== state.interactiveSteps) {
        state.interactiveSteps = next;
        updated = true;
      }
    }
    if (typeof knobs.settledSteps === 'number' && Number.isFinite(knobs.settledSteps)) {
      const next = Math.round(clampFiniteNum(knobs.settledSteps, 1, 800, state.settledSteps));
      if (next !== state.settledSteps) {
        state.settledSteps = next;
        updated = true;
        touchedSettled = true;
      }
    }
    if (
      typeof knobs.interactiveIterations === 'number' &&
      Number.isFinite(knobs.interactiveIterations)
    ) {
      const next = Math.round(
        clampFiniteNum(knobs.interactiveIterations, 1, 250, state.interactiveIterations),
      );
      if (next !== state.interactiveIterations) {
        state.interactiveIterations = next;
        updated = true;
      }
    }
    if (
      typeof knobs.settledIterations === 'number' &&
      Number.isFinite(knobs.settledIterations)
    ) {
      const next = Math.round(
        clampFiniteNum(knobs.settledIterations, 1, 250, state.settledIterations),
      );
      if (next !== state.settledIterations) {
        state.settledIterations = next;
        updated = true;
        touchedSettled = true;
      }
    }
    if (
      typeof knobs.interactiveEpsilon === 'number' &&
      Number.isFinite(knobs.interactiveEpsilon)
    ) {
      const next = clampFiniteNum(
        knobs.interactiveEpsilon,
        1e-6,
        0.1,
        state.interactiveEpsilon,
      );
      if (Math.abs(next - state.interactiveEpsilon) > 1e-9) {
        state.interactiveEpsilon = next;
        updated = true;
      }
    }
    if (typeof knobs.settledEpsilon === 'number' && Number.isFinite(knobs.settledEpsilon)) {
      const next = clampFiniteNum(knobs.settledEpsilon, 1e-6, 0.1, state.settledEpsilon);
      if (Math.abs(next - state.settledEpsilon) > 1e-9) {
        state.settledEpsilon = next;
        updated = true;
        touchedSettled = true;
      }
    }

    if (touchedSettled) {
      extra.manualSettledOverride = true;
    }

    if (updated) {
      this.dirty = true;
    }
    return updated;
  }

  resetKnobs(): boolean {
    const perfProfile = getFractalDefinition(this.fractalType).perfProfile;
    const nextState = createDefaultAdaptationState(perfProfile.quality);
    const nextExtra = createDefaultExtraState();
    nextExtra.coldInteractiveSeeded = true;
    const tierId = this.options?.tierId;
    if (!this.isInteracting && tierId !== undefined) {
      const maxTileCount = Math.round(clampFiniteNum(this.options?.maxTileCount, 1, 32, 16));
      applySettledSliceEntry(nextState, nextExtra, perfProfile, tierId, maxTileCount);
    }
    for (const k of Object.keys(this.states)) {
      delete this.states[Number(k)];
    }
    for (const k of Object.keys(this.extras)) {
      delete this.extras[Number(k)];
    }
    this.states[this.fractalType] = nextState;
    this.extras[this.fractalType] = nextExtra;
    this.lastMoving = false;
    this.resetEmaCounters(true);
    this.dirty = true;
    return true;
  }

  resetSettledTiles(): boolean {
    const extra = this.extras[this.fractalType];
    if (!extra) return false;
    const changed = extra.settledTileCount !== 1;
    extra.settledTileCount = 1;
    extra.lastSettledTileCount = 1;
    extra.tilesAtMaxCount = 0;
    if (changed) {
      this.dirty = true;
    }
    return changed;
  }

  getSnapshot(
    fractalType: number = this.fractalType,
    options: PerformanceAdaptationOptions | undefined = this.options,
  ): PerformanceSnapshot {
    const { state, extra } = this.ensureFractal(fractalType);
    const defaultSamples =
      options?.defaultSettledSamples ??
      (options?.tierId === 'desktop-high' ? 16 : options?.tierId === 'mobile-low' ? 6 : 10);
    return {
      ...state,
      settledTileCount: extra.settledTileCount,
      targetSettledSamples: defaultSamples,
      forceInteractiveF32: extra.forceInteractiveF32,
      smoothedDelta: this.smoothedDelta,
    };
  }
}
