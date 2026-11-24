/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useCallback, useEffect } from 'react';
import { FRACTAL_CONFIGS, type FractalConfig } from '../constants/fractals';
import type { GpuTierId } from '../utils/gpuTier';

/**
 * Adaptive quality parameters tracked per fractal type.
 */
export const MAX_F32_FALLBACK_ZOOM = 3_600;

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
}

export interface PerformanceAdaptationOptions {
  minInteractiveScale?: number;
  minSettledScale?: number;
  tierId?: GpuTierId;
  interactiveTargetMs?: number;
  sliceBudgetMs?: number;
  maxTileCount?: number;
  defaultSettledSamples?: number;
  allowInteractiveF32Fallback?: boolean;
  isDeepZoom?: boolean;
  zoom?: number;
  precisionDemand?: number;
}

interface ExtraFractalState {
  settledTileCount: number;
  manualSettledOverride: boolean;
  forceInteractiveF32: boolean;
  f32TripCount: number;
  f32CooldownUntil: number;
  dprStepUpHoldUntil: number;
  dprStepUpStreak: number;
  lastDprStepUpAt: number;
}

function clampFiniteNum(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function createDefaultAdaptationState(config: FractalConfig): AdaptationState {
  return {
    interactiveResolutionScale: 1.0,
    settledResolutionScale: 1.0,
    interactiveSteps: config.interactiveSteps,
    settledSteps: config.settledSteps,
    interactiveEpsilon: config.defaultInteractiveEpsilon,
    settledEpsilon: config.defaultSettledEpsilon,
    interactiveIterations: config.defaultInteractiveIterations,
    settledIterations: config.defaultSettledIterations,
  };
}

function createDefaultExtraState(): ExtraFractalState {
  return {
    settledTileCount: 1,
    manualSettledOverride: false,
    forceInteractiveF32: false,
    f32TripCount: 0,
    f32CooldownUntil: 0,
    dprStepUpHoldUntil: 0,
    dprStepUpStreak: 0,
    lastDprStepUpAt: 0,
  };
}

/**
 * Selects settled target parameters ONCE on transition into settled-slice mode
 * so multi-pass accumulation never invalidates its history buffer mid-convergence.
 * Returns `true` when prior interactive Tier 3–4 degradation warrants pre-splitting
 * horizontal scissor tiles rather than locking settled detail down to coarse floors.
 */
function selectSettledTargetOnce(
  state: AdaptationState,
  config: FractalConfig,
  tierId: GpuTierId
): boolean {
  state.settledResolutionScale = 1.0;
  state.settledSteps = config.settledSteps;

  const hitDeepDegradation =
    state.interactiveIterations < config.defaultInteractiveIterations ||
    state.interactiveEpsilon > config.defaultInteractiveEpsilon;

  if (hitDeepDegradation) {
    state.settledEpsilon = config.defaultSettledEpsilon;
    state.settledIterations = config.defaultSettledIterations;
    return true;
  }

  const hadMildPressure =
    tierId === 'mobile-low' ||
    state.interactiveResolutionScale < 1.0 ||
    state.interactiveSteps < config.interactiveSteps;

  if (hadMildPressure) {
    state.settledEpsilon = config.defaultSettledEpsilon;
    state.settledIterations = config.defaultSettledIterations;
    return false;
  }

  state.settledEpsilon = config.minSettledEpsilon;
  state.settledIterations =
    tierId === 'desktop-high'
      ? config.maxSettledIterations
      : Math.min(
          config.maxSettledIterations,
          Math.round((config.defaultSettledIterations + config.maxSettledIterations) * 0.5)
        );
  return false;
}

/**
 * Closed-loop adaptive performance controller for real-time WebGPU raymarching.
 *
 * Control Architecture:
 * - **Asymmetric Exponential Moving Average (EMA)**: Smooths frame times while reacting ~3x faster
 *   to frame-time degradation than to improvements, with an instant fast-path (`alpha = 0.9`) for
 *   severe lag spikes (>100ms and >1.5x average).
 * - **Non-Destructive 4-Tier Interactive Cascade (`isInteracting = true`, 30/45 FPS target)**:
 *   Sheds load sequentially with exact budget spillover so 3D fractal structure is preserved:
 *   1. `interactiveResolutionScale` -> `minInteractiveScale` (quadratic pixel cost)
 *   2. `interactiveSteps` -> `config.minInteractiveSteps`
 *   3. `interactiveEpsilon` -> `config.maxInteractiveEpsilon`
 *   4. `interactiveIterations` -> `config.minInteractiveIterations` (emergency survival floor)
 *   plus emergency `forceInteractiveF32` valve at deep zoom when Tiers 1–4 are exhausted (`> 45ms`).
 *   Recovers in strict reverse order (stopping iterations at `defaultInteractiveIterations`,
 *   with sub-pixel epsilon polish only after resolution scale and steps are fully restored).
 * - **Settled Progressive Slice Mode (`tierId` provided) & Legacy Fallback**:
 *   In `'settled-slice'` mode, selects settled targets ONCE on settle entry (zero mid-accumulation
 *   iteration-ramp resets — restoring `defaultSettled*` quality and pre-seeding `min(maxTileCount, 4)`
 *   tiles if interaction hit Tier 3–4 degradation instead of locking coarse floors), splits
 *   horizontal scissor tiles (`K in {1, 2, 4, 8, 16, 32}`, up to `maxTileCount`) when
 *   `sliceMs > 1.25 * sliceBudgetMs`, and only degrades settled resolution/quality if
 *   `atMaxTileCount && multiplier > 2.5` (while protecting `manualSettledOverride` until the next
 *   user interaction). When `tierId` is omitted, preserves the legacy 5 FPS settled ramp.
 */
export function usePerformanceAdaptation(
  fractalType: number,
  isInteracting: boolean,
  options?: PerformanceAdaptationOptions
) {
  const stateRef = useRef<Record<number, AdaptationState>>({});
  const extraRef = useRef<Record<number, ExtraFractalState>>({});

  if (!stateRef.current[fractalType]) {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    stateRef.current[fractalType] = createDefaultAdaptationState(config);
  }
  if (!extraRef.current[fractalType]) {
    extraRef.current[fractalType] = createDefaultExtraState();
  }

  const rawMinInteractive = options?.minInteractiveScale;
  const rawMinSettled = options?.minSettledScale;
  const minInteractiveScale = Math.max(
    0.2,
    Math.min(
      1.0,
      typeof rawMinInteractive === 'number' && Number.isFinite(rawMinInteractive)
        ? rawMinInteractive
        : 1.0 / 1.5
    )
  );
  const minSettledScale = Math.max(
    0.25,
    Math.min(
      1.0,
      typeof rawMinSettled === 'number' && Number.isFinite(rawMinSettled)
        ? rawMinSettled
        : 1.0 / 2.25
    )
  );
  const scaleFloorsRef = useRef({ minInteractiveScale, minSettledScale });
  scaleFloorsRef.current = { minInteractiveScale, minSettledScale };

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [, setCurrentValues] = useState<AdaptationState>(
    stateRef.current[fractalType]
  );
  const [, setExtraValues] = useState<ExtraFractalState>(
    extraRef.current[fractalType]
  );

  // Clamp interactiveResolutionScale immediately if minInteractiveScale rises
  useEffect(() => {
    const state = stateRef.current[fractalType];
    if (state && state.interactiveResolutionScale < minInteractiveScale) {
      state.interactiveResolutionScale = minInteractiveScale;
      setCurrentValues({ ...state });
    }
  }, [fractalType, minInteractiveScale]);

  const syncReactState = useCallback(() => {
    const s = stateRef.current[fractalType];
    const ex = extraRef.current[fractalType];
    if (s) setCurrentValues({ ...s });
    if (ex) setExtraValues({ ...ex });
  }, [fractalType]);

  const resetSettledTiles = useCallback(() => {
    const ex = extraRef.current[fractalType];
    if (ex && ex.settledTileCount !== 1) {
      ex.settledTileCount = 1;
      setExtraValues({ ...ex });
    }
  }, [fractalType]);

  // Sync state when fractalType changes
  useEffect(() => {
    if (!stateRef.current[fractalType]) {
      const config = FRACTAL_CONFIGS[fractalType.toString()];
      stateRef.current[fractalType] = createDefaultAdaptationState(config);
    }
    if (!extraRef.current[fractalType]) {
      extraRef.current[fractalType] = createDefaultExtraState();
    }
    setCurrentValues({ ...stateRef.current[fractalType] });
    setExtraValues({ ...extraRef.current[fractalType] });
  }, [fractalType]);

  // Performance tracking refs
  const lastUpdateRef = useRef<number>(0);
  const smoothedDeltaRef = useRef<number>(0);
  const sampleCountRef = useRef<number>(0);
  const consecutiveSlowCountRef = useRef<number>(0);
  const lastInteractionStateRef = useRef<boolean>(isInteracting);
  const lastTierIdRef = useRef<GpuTierId | undefined>(undefined);
  const lastFractalTypeRef = useRef<number>(fractalType);

  // Select settled targets once when hardware tier initializes or fractalType switches while settled
  useEffect(() => {
    const tierId = options?.tierId;
    const tierChanged = tierId !== lastTierIdRef.current;
    const prevFractalType = lastFractalTypeRef.current;
    const fractalChanged = fractalType !== prevFractalType;
    lastTierIdRef.current = tierId;
    lastFractalTypeRef.current = fractalType;

    if (fractalChanged) {
      const prevExtra = extraRef.current[prevFractalType];
      if (prevExtra) {
        prevExtra.forceInteractiveF32 = false;
        prevExtra.f32TripCount = 0;
        prevExtra.f32CooldownUntil = 0;
        prevExtra.dprStepUpHoldUntil = 0;
        prevExtra.dprStepUpStreak = 0;
        prevExtra.lastDprStepUpAt = 0;
      }
      sampleCountRef.current = 0;
      smoothedDeltaRef.current = 1 / 30;
      consecutiveSlowCountRef.current = 0;
    }

    if (tierId !== undefined && (tierChanged || fractalChanged)) {
      const state = stateRef.current[fractalType];
      const extra = extraRef.current[fractalType];
      const config = FRACTAL_CONFIGS[fractalType.toString()];
      if (!isInteracting && state && extra && config && !extra.manualSettledOverride) {
        const maxTileCount = Math.round(clampFiniteNum(optionsRef.current?.maxTileCount, 1, 32, 16));
        const shouldPreSplitTiles = selectSettledTargetOnce(state, config, tierId);
        extra.settledTileCount = shouldPreSplitTiles ? Math.min(maxTileCount, 4) : 1;
        setCurrentValues({ ...state });
        setExtraValues({ ...extra });
      }
    }
  }, [fractalType, isInteracting, options?.tierId]);

  // Reset emergency f32 fallback cleanly when leaving deep zoom, crossing >= MAX_F32_FALLBACK_ZOOM, or releasing interaction
  useEffect(() => {
    const extra = extraRef.current[fractalType];
    const effectiveDemand = options?.precisionDemand ?? options?.zoom;
    const zoomTooDeepForF32 =
      effectiveDemand !== undefined && effectiveDemand >= MAX_F32_FALLBACK_ZOOM;
    if (
      extra &&
      extra.forceInteractiveF32 &&
      (!isInteracting ||
        !options?.isDeepZoom ||
        !options?.allowInteractiveF32Fallback ||
        zoomTooDeepForF32)
    ) {
      extra.forceInteractiveF32 = false;
      extra.f32TripCount = 0;
      extra.f32CooldownUntil = 0;
      setExtraValues({ ...extra });
    }
  }, [
    fractalType,
    isInteracting,
    options?.isDeepZoom,
    options?.allowInteractiveF32Fallback,
    options?.zoom,
    options?.precisionDemand,
  ]);

  // Handle interactive <-> settled state transitions cleanly
  useEffect(() => {
    const state = stateRef.current[fractalType];
    const extra = extraRef.current[fractalType];
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    const tierId = optionsRef.current?.tierId;

    if (isInteracting !== lastInteractionStateRef.current) {
      if (isInteracting) {
        if (extra) {
          extra.manualSettledOverride = false;
          setExtraValues({ ...extra });
        }
      } else if (state && extra && config) {
        extra.forceInteractiveF32 = false;
        extra.f32TripCount = 0;
        extra.f32CooldownUntil = 0;
        extra.dprStepUpHoldUntil = 0;
        extra.dprStepUpStreak = 0;
        extra.lastDprStepUpAt = 0;
        if (!extra.manualSettledOverride) {
          if (tierId !== undefined) {
            const maxTileCount = Math.round(
              clampFiniteNum(optionsRef.current?.maxTileCount, 1, 32, 16)
            );
            const shouldPreSplitTiles = selectSettledTargetOnce(state, config, tierId);
            extra.settledTileCount = shouldPreSplitTiles ? Math.min(maxTileCount, 4) : 1;
          } else {
            extra.settledTileCount = 1;
            state.settledEpsilon = state.interactiveEpsilon;
            state.settledIterations = state.interactiveIterations;
            state.settledResolutionScale = 1.0;
          }
        } else {
          extra.settledTileCount = 1;
        }
        setCurrentValues({ ...state });
        setExtraValues({ ...extra });
      }
      lastInteractionStateRef.current = isInteracting;
      sampleCountRef.current = 0;
      smoothedDeltaRef.current = 1 / 30;
      consecutiveSlowCountRef.current = 0;
    }
  }, [fractalType, isInteracting]);

  /**
   * Called every frame or settled slice with elapsed duration.
   * Updates adaptive parameters or scissor tile subdivisions (`K`).
   */
  const onFrameTime = useCallback(
    (delta: number, now: number, sliceMeta?: FrameTimeSliceMeta) => {
      if (!Number.isFinite(delta) || delta <= 0 || !Number.isFinite(now)) return 'waiting';
      const config = FRACTAL_CONFIGS[fractalType.toString()];
      const state = stateRef.current[fractalType];
      const extra = extraRef.current[fractalType];
      const opts = optionsRef.current;
      const tierId = opts?.tierId;
      const isSliceMode = tierId !== undefined || sliceMeta?.mode === 'settled-slice';

      if (isInteracting !== lastInteractionStateRef.current) {
        if (isInteracting) {
          extra.manualSettledOverride = false;
        } else {
          extra.forceInteractiveF32 = false;
          extra.f32TripCount = 0;
          extra.f32CooldownUntil = 0;
          extra.dprStepUpHoldUntil = 0;
          extra.dprStepUpStreak = 0;
          extra.lastDprStepUpAt = 0;
          if (!extra.manualSettledOverride) {
            if (tierId !== undefined) {
              const maxTileCount = Math.round(clampFiniteNum(opts?.maxTileCount, 1, 32, 16));
              const shouldPreSplitTiles = selectSettledTargetOnce(state, config, tierId);
              extra.settledTileCount = shouldPreSplitTiles ? Math.min(maxTileCount, 4) : 1;
            } else {
              extra.settledTileCount = 1;
              state.settledEpsilon = state.interactiveEpsilon;
              state.settledIterations = state.interactiveIterations;
              state.settledResolutionScale = 1.0;
            }
          } else {
            extra.settledTileCount = 1;
          }
          setCurrentValues({ ...state });
          setExtraValues({ ...extra });
        }
        lastInteractionStateRef.current = isInteracting;
        sampleCountRef.current = 0;
        smoothedDeltaRef.current = !isInteracting ? Math.min(delta, 1 / 30) : delta;
        consecutiveSlowCountRef.current = 0;
      }

      // When settled in slice mode, ignore transient interactive frames (e.g. screenDirty paint)
      if (!isInteracting && isSliceMode && sliceMeta?.mode === 'interactive') {
        return 'waiting';
      }

      const interactiveTargetSec =
        clampFiniteNum(opts?.interactiveTargetMs, 8, 250, 1000 / 30) / 1000;
      const budgetMs = clampFiniteNum(opts?.sliceBudgetMs, 4, 250, 24);
      const currentTargetSec = isInteracting
        ? interactiveTargetSec
        : isSliceMode
          ? budgetMs / 1000
          : 1 / 5;

      // Ignore isolated > 500ms wall-clock stalls (OS occlusion / App Nap / GC pause) in interactive mode
      // so a single non-GPU hiccup cannot poison the EMA or trip emergency f32 fallback.
      if (isInteracting && delta > 0.5 && consecutiveSlowCountRef.current === 0) {
        consecutiveSlowCountRef.current = 1;
        return 'waiting';
      }

      if (delta > currentTargetSec * 1.15) {
        consecutiveSlowCountRef.current += 1;
      } else {
        consecutiveSlowCountRef.current = 0;
      }

      sampleCountRef.current++;

      if (sampleCountRef.current === 1) {
        smoothedDeltaRef.current = !isInteracting ? Math.min(delta, 1 / 30) : delta;
      } else {
        const baseWindowSize = isInteracting ? 30 : 15;
        const isLaggingRelative = delta > smoothedDeltaRef.current;
        const effectiveWindowSize = isLaggingRelative
          ? Math.max(2, baseWindowSize / 3)
          : baseWindowSize;
        let alpha = 1.0 / Math.min(sampleCountRef.current, effectiveWindowSize);

        if (
          delta > smoothedDeltaRef.current * 1.5 &&
          delta > 0.1 &&
          (!isInteracting || consecutiveSlowCountRef.current >= 2)
        ) {
          alpha = 0.9;
        } else if (
          smoothedDeltaRef.current > currentTargetSec * 2.0 &&
          delta < currentTargetSec
        ) {
          alpha = Math.max(alpha, 0.5);
        } else if (
          smoothedDeltaRef.current > currentTargetSec * 1.15 &&
          delta < currentTargetSec * 0.85
        ) {
          alpha = Math.max(alpha, 0.25);
        }

        smoothedDeltaRef.current = smoothedDeltaRef.current * (1 - alpha) + delta * alpha;
      }

      // In settled-slice mode, subdivide tiles BEFORE degrading quality
      if (!isInteracting && isSliceMode) {
        const sliceTargetSec = budgetMs / 1000;
        const maxTileCount = Math.round(clampFiniteNum(opts?.maxTileCount, 1, 32, 16));
        if (sliceMeta?.tileCount !== undefined && sliceMeta.tileCount > extra.settledTileCount) {
          const syncedTiles = Math.min(maxTileCount, Math.floor(sliceMeta.tileCount));
          if (syncedTiles !== extra.settledTileCount) {
            extra.settledTileCount = syncedTiles;
            setExtraValues({ ...extra });
          }
        }
        const sliceMs = delta * 1000;
        const smoothedSliceMs = smoothedDeltaRef.current * 1000;

        if (
          (sliceMs > 1.25 * budgetMs || smoothedSliceMs > 1.25 * budgetMs) &&
          extra.settledTileCount < maxTileCount
        ) {
          const jumpTwo =
            sliceMs > 2.5 * budgetMs && extra.settledTileCount * 4 <= maxTileCount;
          extra.settledTileCount = jumpTwo
            ? extra.settledTileCount * 4
            : Math.min(maxTileCount, extra.settledTileCount * 2);
          smoothedDeltaRef.current = sliceTargetSec;
          sampleCountRef.current = 0;
          lastUpdateRef.current = now;
          setExtraValues({ ...extra });
          return true;
        }

        if (now - lastUpdateRef.current < 66) return 'waiting';
        if (sampleCountRef.current < 3 && delta <= 0.1) return 'waiting';

        lastUpdateRef.current = now;

        const error = smoothedDeltaRef.current - sliceTargetSec;
        if (Math.abs(error) < sliceTargetSec * 0.15) {
          return false;
        }

        const multiplier = calculateAdjustmentMultiplier(error, sliceTargetSec, false);
        const splitMultiplier = Math.sqrt(multiplier);

        let updated = false;
        const isEarlySampleZero =
          (sliceMeta?.sampleIndex ?? 0) === 0 && (sliceMeta?.tileIndex ?? 0) < 4;
        const severeSliceFloorSec = Math.max(0.1, sliceTargetSec * 4);
        if (
          extra.settledTileCount >= maxTileCount &&
          multiplier > 2.5 &&
          (isEarlySampleZero || delta > 0.6) &&
          smoothedDeltaRef.current > severeSliceFloorSec &&
          !extra.manualSettledOverride
        ) {
          updated = applySettledLagDegradation(
            state,
            splitMultiplier,
            scaleFloorsRef.current.minSettledScale
          );
          if (updated) {
            smoothedDeltaRef.current = sliceTargetSec;
            sampleCountRef.current = 0;
          }
        }

        if (updated) {
          setCurrentValues({ ...state });
        }
        return updated;
      }

      if (now - lastUpdateRef.current < 66) return 'waiting';
      if (sampleCountRef.current < 3 && delta <= (isInteracting ? 0.05 : 0.1)) return 'waiting';

      lastUpdateRef.current = now;

      const targetFrameTime = isInteracting ? interactiveTargetSec : 1 / 5;
      const error = smoothedDeltaRef.current - targetFrameTime;

      const effectiveDemand = opts?.precisionDemand ?? opts?.zoom;
      const canUseF32Valve = Boolean(
        opts?.allowInteractiveF32Fallback &&
          opts?.isDeepZoom &&
          !(effectiveDemand !== undefined && effectiveDemand >= MAX_F32_FALLBACK_ZOOM)
      );

      const maybeReleaseForceF32 = (): boolean => {
        if (!isInteracting || !extra.forceInteractiveF32) return false;
        const isFullyRecovered =
          state.interactiveResolutionScale >= 1.0 - 1e-6 &&
          state.interactiveSteps >= config.interactiveSteps &&
          state.interactiveEpsilon <= config.defaultInteractiveEpsilon + 1e-9 &&
          state.interactiveIterations >= config.defaultInteractiveIterations;
        const cooldownActive = now < extra.f32CooldownUntil || extra.f32TripCount >= 2;
        if (!canUseF32Valve || (isFullyRecovered && !cooldownActive)) {
          extra.forceInteractiveF32 = false;
          if (!canUseF32Valve) {
            extra.f32TripCount = 0;
            extra.f32CooldownUntil = 0;
          }
          setExtraValues({ ...extra });
          return true;
        }
        return false;
      };

      if (Math.abs(error) < targetFrameTime * 0.15) {
        if (
          isInteracting &&
          extra.dprStepUpStreak > 0 &&
          extra.lastDprStepUpAt > 0 &&
          now - extra.lastDprStepUpAt >= 4000
        ) {
          extra.dprStepUpStreak = 0;
          extra.lastDprStepUpAt = 0;
        }
        return maybeReleaseForceF32();
      }

      const multiplier = calculateAdjustmentMultiplier(error, targetFrameTime, isInteracting);
      const splitMultiplier = Math.sqrt(multiplier);

      let updated = false;
      if (isInteracting) {
        const prevScale = state.interactiveResolutionScale;
        if (multiplier > 1) {
          updated = applyInteractiveDegradation(
            state,
            config,
            multiplier,
            scaleFloorsRef.current.minInteractiveScale
          );
          if (state.interactiveResolutionScale < prevScale - 1e-6) {
            const elapsedSinceStepUp = now - extra.lastDprStepUpAt;
            if (extra.lastDprStepUpAt > 0 && elapsedSinceStepUp >= 0 && elapsedSinceStepUp < 4000) {
              extra.dprStepUpStreak = Math.min(2, extra.dprStepUpStreak + 1);
            } else if (extra.lastDprStepUpAt > 0) {
              extra.dprStepUpStreak = 0;
            }
            extra.lastDprStepUpAt = 0;
            extra.dprStepUpHoldUntil = now + 2000 * (1 << extra.dprStepUpStreak);
          }
        } else {
          if (
            extra.dprStepUpStreak > 0 &&
            extra.lastDprStepUpAt > 0 &&
            now - extra.lastDprStepUpAt >= 4000
          ) {
            extra.dprStepUpStreak = 0;
            extra.lastDprStepUpAt = 0;
          }
          // Cost-matched headroom + 60Hz vsync floor + exponential hold cooldown prevent
          // both 0.25x DPR limit-cycle thrashing and 60Hz (16.67ms) recovery deadlocks.
          const recoveryHeadroomRatio = state.interactiveResolutionScale < 0.75 ? 0.5 : 0.6;
          const dprRecoveryCeiling = Math.max(
            interactiveTargetSec * recoveryHeadroomRatio,
            0.0185
          );
          const canRecoverResolutionScale =
            now >= extra.dprStepUpHoldUntil &&
            smoothedDeltaRef.current < dprRecoveryCeiling;
          updated = applyInteractiveRecovery(
            state,
            config,
            multiplier,
            canRecoverResolutionScale
          );
          if (state.interactiveResolutionScale > prevScale + 1e-6) {
            extra.lastDprStepUpAt = now;
          }
        }

        const tiersExhausted =
          state.interactiveResolutionScale <= scaleFloorsRef.current.minInteractiveScale + 1e-6 &&
          state.interactiveSteps <= config.minInteractiveSteps &&
          state.interactiveEpsilon >= config.maxInteractiveEpsilon - 1e-9 &&
          state.interactiveIterations <= config.minInteractiveIterations;

        if (
          canUseF32Valve &&
          ((delta > 0.35 && consecutiveSlowCountRef.current >= 2) ||
            (tiersExhausted && smoothedDeltaRef.current > 0.045))
        ) {
          if (!extra.forceInteractiveF32) {
            extra.forceInteractiveF32 = true;
            extra.f32TripCount += 1;
            extra.f32CooldownUntil = now + 3000;
            setExtraValues({ ...extra });
            updated = true;
          }
        }

        if (maybeReleaseForceF32()) {
          updated = true;
        }
      } else if (!extra.manualSettledOverride) {
        updated = applySettledAdjustment(
          state,
          config,
          multiplier,
          splitMultiplier,
          scaleFloorsRef.current.minSettledScale
        );
      }

      if (updated) {
        setCurrentValues({ ...state });
      }

      return updated;
    },
    [fractalType, isInteracting]
  );

  /**
   * Manually override performance adaptation values.
   * Settled knob edits protect `manualSettledOverride` from automatic resets until the next interaction.
   */
  const overrideKnobs = useCallback(
    (knobs: Partial<AdaptationState>) => {
      const state = stateRef.current[fractalType];
      const extra = extraRef.current[fractalType];
      const { minInteractiveScale: floorInteractive, minSettledScale: floorSettled } =
        scaleFloorsRef.current;
      let updated = false;
      let touchedSettled = false;

      if (
        typeof knobs.interactiveResolutionScale === 'number' &&
        Number.isFinite(knobs.interactiveResolutionScale)
      ) {
        state.interactiveResolutionScale = clampFiniteNum(
          knobs.interactiveResolutionScale,
          floorInteractive,
          1.0,
          state.interactiveResolutionScale
        );
        updated = true;
      }
      if (
        typeof knobs.settledResolutionScale === 'number' &&
        Number.isFinite(knobs.settledResolutionScale)
      ) {
        state.settledResolutionScale = clampFiniteNum(
          knobs.settledResolutionScale,
          floorSettled,
          1.0,
          state.settledResolutionScale
        );
        updated = true;
        touchedSettled = true;
      }
      if (typeof knobs.interactiveSteps === 'number' && Number.isFinite(knobs.interactiveSteps)) {
        state.interactiveSteps = Math.round(
          clampFiniteNum(knobs.interactiveSteps, 1, 800, state.interactiveSteps)
        );
        updated = true;
      }
      if (typeof knobs.settledSteps === 'number' && Number.isFinite(knobs.settledSteps)) {
        state.settledSteps = Math.round(
          clampFiniteNum(knobs.settledSteps, 1, 800, state.settledSteps)
        );
        updated = true;
        touchedSettled = true;
      }
      if (
        typeof knobs.interactiveIterations === 'number' &&
        Number.isFinite(knobs.interactiveIterations)
      ) {
        state.interactiveIterations = Math.round(
          clampFiniteNum(knobs.interactiveIterations, 1, 250, state.interactiveIterations)
        );
        updated = true;
      }
      if (
        typeof knobs.settledIterations === 'number' &&
        Number.isFinite(knobs.settledIterations)
      ) {
        state.settledIterations = Math.round(
          clampFiniteNum(knobs.settledIterations, 1, 250, state.settledIterations)
        );
        updated = true;
        touchedSettled = true;
      }
      if (
        typeof knobs.interactiveEpsilon === 'number' &&
        Number.isFinite(knobs.interactiveEpsilon)
      ) {
        state.interactiveEpsilon = clampFiniteNum(
          knobs.interactiveEpsilon,
          1e-6,
          0.1,
          state.interactiveEpsilon
        );
        updated = true;
      }
      if (typeof knobs.settledEpsilon === 'number' && Number.isFinite(knobs.settledEpsilon)) {
        state.settledEpsilon = clampFiniteNum(
          knobs.settledEpsilon,
          1e-6,
          0.1,
          state.settledEpsilon
        );
        updated = true;
        touchedSettled = true;
      }

      if (touchedSettled && extra) {
        extra.manualSettledOverride = true;
      }

      if (updated) {
        syncReactState();
      }
    },
    [fractalType, syncReactState]
  );

  /**
   * Restores factory adaptive defaults for the active fractal, clears manual overrides
   * and backoff/fallback flags, and re-runs one-shot settled selection if currently settled.
   */
  const resetKnobs = useCallback(() => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    if (!config) return;
    const nextState = createDefaultAdaptationState(config);
    const nextExtra = createDefaultExtraState();
    const tierId = optionsRef.current?.tierId;
    if (!isInteracting && tierId !== undefined) {
      selectSettledTargetOnce(nextState, config, tierId);
    }
    stateRef.current[fractalType] = nextState;
    extraRef.current[fractalType] = nextExtra;
    sampleCountRef.current = 0;
    smoothedDeltaRef.current = 1 / 30;
    consecutiveSlowCountRef.current = 0;
    syncReactState();
  }, [fractalType, isInteracting, syncReactState]);

  const defaultSamples =
    options?.defaultSettledSamples ??
    (options?.tierId === 'desktop-high' ? 16 : options?.tierId === 'mobile-low' ? 6 : 10);

  const liveState = stateRef.current[fractalType];
  const liveExtra = extraRef.current[fractalType];

  return {
    ...liveState,
    settledTileCount: liveExtra.settledTileCount,
    targetSettledSamples: defaultSamples,
    forceInteractiveF32: liveExtra.forceInteractiveF32,
    onFrameTime,
    overrideKnobs,
    resetKnobs,
    resetSettledTiles,
    smoothedDelta: smoothedDeltaRef.current,
  };
}

/**
 * Calculates a performance adjustment multiplier based on the current frame time error.
 */
function calculateAdjustmentMultiplier(
  error: number,
  targetFrameTime: number,
  isInteracting: boolean
): number {
  const errorRatio = error / targetFrameTime;

  let gain = isInteracting ? 0.5 : 0.8;
  let maxAdjustment = isInteracting ? 0.25 : 0.4;

  if (errorRatio > 2.0) {
    maxAdjustment = Math.min(2.0, errorRatio * 0.5);
    gain = 1.0;
  }

  const adjustment = Math.max(-maxAdjustment, Math.min(maxAdjustment, errorRatio * gain));
  return 1 + adjustment;
}

/**
 * Interactive 4-tier load-shedding cascade with exact spillover:
 * resolution scale -> raymarch steps -> surface epsilon -> emergency iterations.
 */
function applyInteractiveDegradation(
  state: AdaptationState,
  config: FractalConfig,
  multiplier: number,
  minInteractiveScale: number
): boolean {
  let updated = false;
  let remaining = multiplier;

  // Tier 0: Release sub-pixel bonus polish back toward default before shedding resolution
  if (remaining > 1.001 && state.interactiveEpsilon < config.defaultInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    const nextEps = Math.min(config.defaultInteractiveEpsilon, prevEps * remaining);
    if (nextEps > prevEps) {
      remaining /= nextEps / prevEps;
      state.interactiveEpsilon = nextEps;
      updated = true;
    }
  }

  // Tier 1: Resolution scale (quadratic pixel cost)
  if (remaining > 1.001 && state.interactiveResolutionScale > minInteractiveScale) {
    const prevScale = state.interactiveResolutionScale;
    const nextScale = Math.max(minInteractiveScale, prevScale / Math.sqrt(remaining));
    if (nextScale < prevScale) {
      const used = (prevScale / nextScale) ** 2;
      state.interactiveResolutionScale = nextScale;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 2: Interactive raymarch steps
  if (remaining > 1.001 && state.interactiveSteps > config.minInteractiveSteps) {
    const prevSteps = state.interactiveSteps;
    const nextSteps = Math.max(config.minInteractiveSteps, Math.floor(prevSteps / remaining));
    if (nextSteps < prevSteps) {
      const used = prevSteps / nextSteps;
      state.interactiveSteps = nextSteps;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 3: Interactive epsilon
  if (remaining > 1.001 && state.interactiveEpsilon < config.maxInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    const nextEps = Math.min(config.maxInteractiveEpsilon, prevEps * remaining);
    if (nextEps > prevEps) {
      const used = nextEps / prevEps;
      state.interactiveEpsilon = nextEps;
      remaining /= used;
      updated = true;
    }
  }

  // Tier 4: Emergency interactive iteration survival floor
  if (remaining > 1.001 && state.interactiveIterations > config.minInteractiveIterations) {
    const prevIter = state.interactiveIterations;
    const nextIter = Math.max(
      config.minInteractiveIterations,
      Math.floor(prevIter / Math.sqrt(remaining))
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
function applyInteractiveRecovery(
  state: AdaptationState,
  config: FractalConfig,
  multiplier: number,
  canRecoverResolutionScale: boolean = true
): boolean {
  let updated = false;
  let budget = 1 / multiplier;

  // Restore Tier 4 -> defaultInteractiveIterations (never push above default automatically)
  if (budget > 1.001 && state.interactiveIterations < config.defaultInteractiveIterations) {
    const prevIter = state.interactiveIterations;
    const nextIter = Math.min(
      config.defaultInteractiveIterations,
      Math.ceil(prevIter * Math.sqrt(budget))
    );
    if (nextIter > prevIter) {
      budget /= nextIter / prevIter;
      state.interactiveIterations = nextIter;
      updated = true;
    }
  }

  // Restore Tier 3 -> defaultInteractiveEpsilon
  if (budget > 1.001 && state.interactiveEpsilon > config.defaultInteractiveEpsilon) {
    const prevEps = state.interactiveEpsilon;
    const nextEps = Math.max(config.defaultInteractiveEpsilon, prevEps / budget);
    if (nextEps < prevEps) {
      budget /= prevEps / nextEps;
      state.interactiveEpsilon = nextEps;
      updated = true;
    }
  }

  // Restore Tier 2 -> config.interactiveSteps
  if (budget > 1.001 && state.interactiveSteps < config.interactiveSteps) {
    const prevSteps = state.interactiveSteps;
    const nextSteps = Math.min(config.interactiveSteps, Math.ceil(prevSteps * budget));
    if (nextSteps > prevSteps) {
      budget /= nextSteps / prevSteps;
      state.interactiveSteps = nextSteps;
      updated = true;
    }
  }

  // Restore Tier 1 -> 1.0 (gated by directional cooldown & headroom to prevent 0.25x DPR thrashing)
  if (canRecoverResolutionScale && budget > 1.001 && state.interactiveResolutionScale < 1.0) {
    const prevScale = state.interactiveResolutionScale;
    const nextScale = Math.min(1.0, prevScale * Math.sqrt(budget));
    if (nextScale > prevScale) {
      budget /= (nextScale / prevScale) ** 2;
      state.interactiveResolutionScale = nextScale;
      updated = true;
    }
  }

  // Sub-pixel bonus polish only once resolution scale & step count are fully restored
  if (
    state.interactiveResolutionScale >= 1.0 &&
    state.interactiveSteps >= config.interactiveSteps &&
    budget > 1.001 &&
    state.interactiveEpsilon > config.minInteractiveEpsilon
  ) {
    const nextEps = Math.max(config.minInteractiveEpsilon, state.interactiveEpsilon / budget);
    if (nextEps < state.interactiveEpsilon) {
      state.interactiveEpsilon = nextEps;
      updated = true;
    }
  }

  return updated;
}

/**
 * Severe-lag degradation in settled mode: sheds resolution scale first before relaxing
 * epsilon, iterations, and raymarch steps down toward the interactive baseline.
 */
function applySettledLagDegradation(
  state: AdaptationState,
  splitMultiplier: number,
  minSettledScale: number
): boolean {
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
    if (state.settledEpsilon < state.interactiveEpsilon) {
      const nextEps = Math.min(state.interactiveEpsilon, state.settledEpsilon * remSplit);
      if (nextEps > state.settledEpsilon) {
        state.settledEpsilon = nextEps;
        updated = true;
      }
    }
    if (state.settledIterations > state.interactiveIterations) {
      const nextIter = Math.max(
        state.interactiveIterations,
        Math.floor(state.settledIterations / remSplit)
      );
      if (nextIter < state.settledIterations) {
        state.settledIterations = nextIter;
        updated = true;
      }
    }
    if (state.settledSteps > state.interactiveSteps) {
      const nextSteps = Math.max(
        state.interactiveSteps,
        Math.floor(state.settledSteps / remSplit)
      );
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
function applySettledAdjustment(
  state: AdaptationState,
  config: FractalConfig,
  multiplier: number,
  splitMultiplier: number,
  minSettledScale: number
): boolean {
  let updated = false;

  if (multiplier < 1) {
    if (state.settledResolutionScale < 1.0) {
      const nextScale = Math.min(1.0, state.settledResolutionScale / splitMultiplier);
      if (nextScale > state.settledResolutionScale) {
        state.settledResolutionScale = nextScale;
        updated = true;
      }
    }
    if (state.settledEpsilon > config.minSettledEpsilon) {
      const nextEps = Math.max(config.minSettledEpsilon, state.settledEpsilon * splitMultiplier);
      if (nextEps < state.settledEpsilon) {
        state.settledEpsilon = nextEps;
        updated = true;
      }
    }
    if (state.settledIterations < config.maxSettledIterations) {
      const nextIter = Math.min(
        config.maxSettledIterations,
        Math.ceil(state.settledIterations / splitMultiplier)
      );
      if (nextIter > state.settledIterations) {
        state.settledIterations = nextIter;
        updated = true;
      }
    }
    if (state.settledSteps < config.settledSteps) {
      const nextSteps = Math.min(
        config.settledSteps,
        Math.ceil(state.settledSteps / splitMultiplier)
      );
      if (nextSteps > state.settledSteps) {
        state.settledSteps = nextSteps;
        updated = true;
      }
    }
  } else if (multiplier > 2.5) {
    updated = applySettledLagDegradation(state, splitMultiplier, minSettledScale);
  }

  return updated;
}
