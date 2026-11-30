---
name: adaptive-performance-and-camera
description: >-
  Tune and debug Fractal Diver's hardware-tiered adaptive performance controller, ping-pong
  progressive slice accumulation, demand-driven WebGPURenderer lifecycle, DPR budgeting, Powers-of-Ten
  camera physics, DebugPanel overrides, and tiled native-resolution wallpaper export. Use when modifying
  gpuTier.ts, dpr.ts, usePerformanceAdaptation.ts, useFractalInteraction.ts, cpuFractalDE.ts,
  FractalCanvas.tsx, DebugPanel.tsx, App.tsx frame-timing/locking logic, or screenshot.ts.
---

# Adaptive Performance, WebGPURenderer Lifecycle & Camera Physics

Use this runbook when tuning hardware tiers, ping-pong accumulation slicing, DPR budgeting, resize/idle-sleep behavior, Powers-of-Ten camera physics, Inspect vs Fly navigation, or native-resolution wallpaper export.

> **Complete Reference**: Read [`camera-and-perf-spec.md`](../../references/camera-and-perf-spec.md) for all tier tables, DPR formulas, 4-tier cascade thresholds, `forceInteractiveF32` rules, 4-regime orbit geometry, and WebGPURenderer lifecycle details.

---

## 1. Subsystem Touchpoints & Invariants

1. **Hardware Tiering, FMA Self-Test & DPR Budgeting ([`gpuTier.ts`](../../../src/utils/gpuTier.ts), [`dpr.ts`](../../../src/utils/dpr.ts))**:
   - Keep `detectGpuTier(renderer)` zero-extra-`requestAdapter()`. Run `probeHardwareFmaKernel(device)` (`WeakMap`-cached, `2500 ms` timeout, validation-error-scoped) to gate lazy hardware-`fma` `df64` (`getRenderFractalDf64(true)`) and report `FMA`/`SPLIT` in `DebugPanel` (`df64-kernel-badge` — never alter `.fd-accent-pill`).
   - Keep `App.tsx` importing `getDprBounds` / `getDeepZoomDprBudget` from [`src/utils/dpr.ts`](../../../src/utils/dpr.ts) (never `FractalCanvas.tsx`, preserving `App.test.tsx`'s canvas mock).
   - Gate `minLargeViewportInteractiveDpr` (`0.5` across `mobile-low`, `mobile-high`, and `desktop-high`) on **physical** pixels (`cssPixels * dpr² >= 750k`) and keep `rawMode === 1` for `df64` DPR budgeting (`320k/420k/750k` interactive down to `0.25×` mobile — with an intermediate `0.375×` sub-`0.50×` rung — / `0.35×` desktop; `600k/650k/1.5M` settled capped at `1.25×` mobile / `1.5×` desktop) even when `forceInteractiveF32` is active.
2. **Closed-Loop Adaptive Controller ([`performanceController.ts`](../../../src/engine/performanceController.ts), [`usePerformanceAdaptation.ts`](../../../src/hooks/usePerformanceAdaptation.ts), [`DebugPanel.tsx`](../../../src/components/DebugPanel.tsx), [`useFrameTiming.ts`](../../../src/hooks/useFrameTiming.ts))**:
   - **Interactive**: Tier 0 bonus-epsilon release + 4-tier cascade (`DPR → Steps → Epsilon → emergency Iterations`), `isSyntheticFirstFrame` Frame-1 skip and non-blocking `isActivelyMoving` `queue.onSubmittedWorkDone()` GPU duration probe, mobile `heavyF32PreSplit` `0.5` interactive DPR cold-seed (reset to `1.0` on `resetKnobs()`), `>= 3` sample warmup (or immediate drop after `2` consecutive `> 2×` slow frames), faster overload shedding (`gain = 0.85`), 2-frame `> 350 ms` TDR spike guard, 60Hz DPR recovery headroom + exponential `dprStepUpHoldUntil` backoff (`2s→4s→8s`), and sticky 15s `forceInteractiveF32` valve (`< MAX_F32_FALLBACK_ZOOM = 10000`, active across `meta.isMoving` smoothing tails).
   - **Settled (`'settled-slice'`)**: Tier-deterministic single-shot settled target on entry (independent of interactive DRS pressure); per-fractal `lastSettledTileCount` memory; Sample 0 `K` pre-seeding (`K >= 8` on heavy mobile worlds `1, 2, 3, 4, 5`, `K >= 4` on `mobile-low` light or prior interactive degradation, `df64` `K >= 8/16/32`); scissor splitting `K ∈ {1..32}` before quality shedding (gating `< 3`-sample warmup on `severeSliceFloorSec = max(0.16, 5 * T_slice)`, capping `df64` step-shedding base at `180`, and anchoring lag floors to `config` bounds).
   - Wire `DebugPanel` `Auto` reset to `resetKnobs()`, keep numeric inputs deferred (`Enter`/`Blur`, `Escape` cancel, `readOnly={isInteracting}`), and lock `isSettledQualityLocked = true` on `meta.completedAccumulation && settleTimeRef.current >= 1.0 && !effectiveInteracting && !isMoving`, unmounting the 250 ms-delayed indeterminate `RefiningStatusChip` driven by `onSettledRenderActiveChange` (`0` idle compositor wakes).
3. **Direct `WebGPURenderer` & Shared Pipeline ([`src/engine/`](../../../src/engine/), [`FractalCanvas.tsx`](../../../src/components/FractalCanvas.tsx), [`fractalPipeline.ts`](../../../src/utils/fractalPipeline.ts))**:
   - `depth: false`, `setDrawingBufferSize` preference, `HalfFloatType` (or `FloatType` on `desktop-high` + `float32-filterable`) ping-pong `accumRT[0..1]`, single-call `select()` accumulation material, `NoToneMapping` + `LinearSRGBColorSpace` strictly inside offscreen `writeRT` passes, and single-pass `textureLoad` blit onto `ACESFilmicToneMapping` + `SRGBColorSpace`.
   - Preserve coupled collinear zoom glide + Chasles circular-arc orbit (`cameraSmoother.ts`) + `cameraJumpId` guard, zero-flash `flushPendingCanvasResize` (`viewportSizer.ts`), `screenDirty` deep-zoom guard (`< 2000`), `onSubmittedWorkDone()` per slice (`accumScheduler.ts`), `4000ms`/`3000ms` tiled Halton sample time cap, `0`-RAF idle lock, `MAX_INIT_RETRIES = 3`, and disposal order (`accumRT` + `renderer` **before** materials + placeholder inside `FractalRenderSession.dispose()`).
4. **Camera Physics, Inspect vs Fly & HUD Compositor Hygiene ([`src/camera/`](../../../src/camera/), [`src/interaction/`](../../../src/interaction/), [`useFractalInteraction.ts`](../../../src/hooks/useFractalInteraction.ts), [`src/index.css`](../../../src/index.css))**:
   - Keep `evalFractalDE64` `Math.fround`-synced with WGSL (`getMaxCpuIters(2) = 560`, scaled caps for fractals `0..5`), feed settled-grade `getCpuNavIterations` to CPU nav probes, never halve/cap `hit.dist` on exhausted zoom rays (`computeZoomInTarget`/`computeDiveTarget` use `maxSteps: 288` with uniform `targetDist / 3.2` visual stepping + `±0.16` corridor cross-ray fallback; wheel/pinch uses `maxSteps: 160`), preserve unified 4-regime orbit (`turntable` / `surface` / `cavity` / `look`) with sticky `surface`/`turntable` `StickyOrbitRecord` reuse across consecutive drags and non-destructive `idealPosition` wall-graze recovery (`slideOrbitStepWithinClearance` narrowed `rSoft`), keep Fly drags short-circuited to zero-ray static `look`, keep `computeFlyStep` and `computeStrafeStep` paced to visible cavity depth (`computeVisualFlightScale`, symmetric room-scale `D` recovery, and `0.15s` steady-state hold `dt` clamp), cache `ViewportBounds` per gesture, pass `skipInsideResolve` during hold-to-Fly repeats, and keep Slicer 100% user-controlled.
   - Never add `backdrop-filter: blur(...)` to always-visible HUD docks/bars/rails/panels (reserved solely for `dialog::backdrop`, enforced in `src/seo.test.ts`).
5. **Tiled Native-Resolution Wallpaper Export ([`screenshot.ts`](../../../src/utils/screenshot.ts))**:
   - Validate finite `cameraPosition`, accumulate 4 Halton linear-HDR samples in `~400k` (`f32`) / `~80k` (`df64`) px scissor strips (with `probeHardwareFma` in `df64`), blit once to ACES/sRGB, and call **`ctx.drawImage(renderCanvas, ...)` synchronously immediately after the final blit** (no post-blit `await`, which expires WebGPU swapchain textures to black).

---

## 2. Verification Workflow

```bash
npm run lint && npx vitest run --coverage
npm run build && npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe
npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
```
