# Adaptive Performance State Machine & Camera Equations

Technical reference for [`src/utils/gpuTier.ts`](../../../../src/utils/gpuTier.ts), [`src/engine/performanceController.ts`](../../../../src/engine/performanceController.ts), [`src/hooks/usePerformanceAdaptation.ts`](../../../../src/hooks/usePerformanceAdaptation.ts), [`src/utils/dpr.ts`](../../../../src/utils/dpr.ts), [`src/fractals/catalog.ts`](../../../../src/fractals/catalog.ts), [`src/interaction/`](../../../../src/interaction/), [`src/hooks/useFractalInteraction.ts`](../../../../src/hooks/useFractalInteraction.ts), [`src/engine/`](../../../../src/engine/), [`src/components/FractalCanvas.tsx`](../../../../src/components/FractalCanvas.tsx), [`src/components/DebugPanel.tsx`](../../../../src/components/DebugPanel.tsx), and [`src/App.tsx`](../../../../src/App.tsx).

---

## 1. Frame-Loop & Quality State Machine

```mermaid
stateDiagram-v2
  [*] --> Interacting : pointer/wheel/slider/transition active
  Interacting --> Settling : input released\n(150ms DPR step-up; single-shot settled target)
  Interacting --> Interacting : 30/45 FPS EMA target\n4-tier cascade + emergency f32 valve
  Settling --> Interacting : new input or slider drag
  Settling --> Settling : sliceBudgetMs target (22/24/28ms)\nK tile split (1->2->4->8->16->32) before quality shed
  Settling --> Locked : !activeInteracting & !isActuallyMoving\ncompletedAccumulation & settleTime >= 1.0
  Locked --> Settling : physW/H resize (onAccumulationInvalidated) /\nparam or slicer change / debug edit
  Locked --> Interacting : user pointer or wheel input
```

---

## 2. Hardware Tiers, EMA, 4-Tier Cascade & Settled Slicing (`gpuTier.ts`, `usePerformanceAdaptation.ts`, `dpr.ts`)

- **Hardware Tiers (`detectGpuTier(renderer)`)**:
  - `mobile-low`: `interactiveTargetMs = 33.3`, `sliceBudgetMs = 22`, `N = 6`, `K_max = 32`, `HalfFloatType`, `allowInteractiveF32Fallback = true`, DPR budget `(0.65M / 1.25x int, 1.4M / 1.75x set)`.
  - `mobile-high`: `interactiveTargetMs = 33.3`, `sliceBudgetMs = 24`, `N = 10`, `K_max = 32`, `HalfFloatType`, `allowInteractiveF32Fallback = true`, DPR budget `(1.1M / 1.5x int, 2.2M / 2.25x set)`.
  - `desktop-high`: `interactiveTargetMs = 22.2`, `sliceBudgetMs = 28`, `N = 16`, `K_max = 16`, `FloatType` (when `float32-filterable`), `allowInteractiveF32Fallback = false`, DPR budget `(1.4M / 1.5x int, 2.5M / 2.25x set)`.
- **Asymmetric EMA & Stall Protection**:
  - Ignores isolated `> 500ms` interactive stalls (`consecutiveSlowCountRef === 0`) via a 2-frame TDR fast-path before poisoning EMA or triggering emergency `f32`.
  - `baseWindowSize = isInteracting ? 30 : 15`
  - `effectiveWindowSize = delta > smoothedDelta ? max(2, baseWindowSize / 3) : baseWindowSize`
  - `alpha = 1 / min(sampleCount, effectiveWindowSize)` (`alpha = 0.9` if `delta > smoothedDelta * 1.5 && delta > 0.1 && (!isInteracting || consecutiveSlowCount >= 2)`).
- **Interactive 4-Tier Cascade & Emergency `f32` Valve**:
  1. **Tier 1 — Dynamic Resolution Scaling (`interactiveResolutionScale` -> `DPR`)**: Bounded by `getDprBounds` / `calculateTargetDpr` (`0.25x` steps, upward `0.05` hysteresis, `tier.dprBudget`, 60Hz recovery headroom `max(targetFrameTime * 1.15, 0.0185)`, exponential `dprStepUpHoldUntil` `2s -> 4s -> 8s` backoff, `dprRecoveryCeiling`, and `getDeepZoomDprBudget` caps in `df64`).
  2. **Tier 2 — Grazing-Ray Step Cap (`interactiveSteps`)**: `[config.minInteractiveSteps, config.interactiveSteps]`.
  3. **Tier 3 — Pixel-Bounded Surface Threshold (`interactiveEpsilon`)**: Up to `maxInteractiveEpsilon` (`0.00045–0.00095`).
  4. **Tier 4 — Emergency Survival Floor (`interactiveIterations`)**: Down to `config.minInteractiveIterations`.
  5. **Sticky `forceInteractiveF32` Valve**: Activates only if `allowInteractiveF32Fallback && isDeepZoom && precisionDemand < MAX_F32_FALLBACK_ZOOM (10000) && isInteracting` and (`consecutiveSevereStallCount >= 2` or `Tiers 1–4 exhausted && smoothedDelta > 45ms`), pinning a 15s `f32StickyUntil` window across consecutive drags; resets on idle settle, `>= 10000`, `resetKnobs()`, or full reverse recovery.
- **Settled Slice Controller (`'settled-slice'`)**:
  - Selects `(settledEpsilon, settledIterations, settledSteps, settledResolutionScale = 1.0)` **once** on settle entry strictly from `tierId` (zero mid-accumulation iteration-ramp resets, path-independent of prior interactive pressure). When prior interaction shed load (`interactiveResolutionScale < 1.0 || interactiveSteps < config.interactiveSteps || interactiveIterations < defaultInteractiveIterations || interactiveEpsilon > defaultInteractiveEpsilon`), `selectSettledTargetOnce` preserves full tier settled quality while pre-seeding `settledTileCount = min(maxTileCount, 4)`.
  - Subdivides horizontal scissor tiles `K in {1, 2, 4, 8, 16, 32}` (up to `maxTileCount`) when `sliceMs > 1.25 * sliceBudgetMs`; only sheds `settledResolutionScale` / `settledEpsilon` / `settledIterations` / `settledSteps` down toward fixed `config` floors if `atMaxTileCount && multiplier > 2.5 && smoothedDelta > severeSliceFloorSec && !manualSettledOverride`.
  - `DebugPanel.tsx` gates inputs on `readOnly={isInteracting}`, enforces `manualSettledOverride` until the next user interaction or reset, and wires Reset overrides to `resetKnobs()`.

---

## 3. Canonical Camera, Coupled Glide & Progressive Accumulation (`cpuFractalDE.ts`, `FractalCanvas.tsx`)

- **Canonical `CameraState64`**: `(position, rotation, focusDist)` with `MIN_FOCUS_DIST = 5e-13` (`1e13x` max zoom) and `MAX_FOCUS_DIST = 50000` (`1e-4x` min zoom), synced with `(zoom = 5 / focusDist, offset = position + forward * focusDist)` via `applyCameraUpdate`.
- **Precision Regime Switch**: `computePrecisionMode(camPos, zoom, prevMode)` switches `0 <-> 1` with `[1800, 2400]` hysteresis on `zoom * max(1, |pos.x|, |pos.y|, |pos.z|)`.
- **Coupled Collinear Smoothing & Chasles Orbit (`FractalCanvas.tsx`)**:
  - Zoom glide uses `-12` (`-28` pull-back for `> 8.0`, `-22` active drag): `lerpFactor = 1.0 - Math.exp(-rate * rawDelta)`, `nextFocusDist = exp(lerp(log(curFocusDist), log(targetFocusDist), lerpFactor))`, and `posAlpha = |logScaleDiff| > 1.5e-4 ? clamp((nextFocusDist - curFocusDist) / (targetFocusDist - curFocusDist), 0, 1) : lerpFactor` (plus `posUlpFloor` convergence guard and `cameraJumpId` deep-pocket backoff guard).
  - Pure orbits (`logScaleDiff <= 1.5e-4 && rotDiff > 1e-4`) use Chasles rigid-body circular-arc interpolation; snaps below `1.5e-4`.
- **Ping-Pong Accumulation & TSL Blit**:
  - Halton `(2, 3)` pixel jitter (`(0, 0)` on sample `0`), running mean via `select(equal(uniformSampleIndex, int(0)), sampleColor, mix(historyTexNode, sampleColor, 1 / (sampleIndex + 1)))`, `effectiveTargetSamples = K >= 4 ? min(N, K >= 8 ? 4 : 8) : N`, and `settleTimeRef.current = min(1, (sampleIdx * K + tileIdx + 1) / (effectiveTargetSamples * K))`.
