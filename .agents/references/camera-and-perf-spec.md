# Camera Physics, WebGPU Lifecycle & Adaptive Performance Spec (Agent Reference)

> Sources: `src/math/precision.ts`, `src/camera/`, `src/fractals/cpu/`, `src/utils/cpuFractalDE.ts`, `src/interaction/`, `src/hooks/useFractalInteraction.ts`, `src/utils/gpuTier.ts`, `src/utils/dpr.ts`, `src/engine/`, `src/hooks/usePerformanceAdaptation.ts`, `src/components/FractalCanvas.tsx`, `src/utils/fractalPipeline.ts`, `src/utils/screenshot.ts`.

## 1. Canonical `float64` Camera & Navigation (`camera/`, `interaction/`)

- **`CameraState64`**: `(position, rotation, focusDist)` with `MIN_FOCUS_DIST = 5e-13` (`1e13x`) and `MAX_FOCUS_DIST = 50000` (`1e-4x`); finite-fractal ceiling `getMaxFocusDist = min(50000, 4.5 * homeD)`. Bijection with `(zoom = 5 / D, offset = position + forward * D)` via `applyCameraUpdate`.
- **CPU Probe Sync**: `evalFractalDE64` `Math.fround`-quantizes `p1/p2/p3/slicerOffset`, matches `getMaxCpuIters` (`560` Julia, `96` Bulb, `160` Sierpinski, `80` Mandelbox, `56` Apollonian), and syncs `probeRay64` (`totalDist = 0.25`, `nearClipLocal = slicerEnabled ? 0.0 : 0.38`, `focalOctaves = log2(focalLength / 1.5)`, `maxDist = max(60 * worldScale, 50)`, `View` Peel `axis === 3`). `App.tsx` passes `getCpuNavIterations` (`>= defaultSettledIterations`) to CPU nav probes only.
- **Pointer Zoom / Fit / Pan**: Wheel/pinch casts `probeRay64` (`maxSteps: 160`, using open `hit.dist` on exhaustion, `dTarget ∈ [0.1D, 8D]`, `adaptLog <= 0.5 * deltaLog`, `±0.24` silhouette steer, `applyPrecisionZoomCushion` over final `5×`). `computeZoomInTarget` / `computeDiveTarget` (`allowPhase = false`) use `maxSteps: 288`, divisor ladder `[3.2, 2.2, 1.6, 1.25]`, fold-safe clearance floor, and `±0.16` corridor cross-rays (`maxSteps: 160`). Zoom-out on finite fractals `0..4` pulls toward `getMacroOrigin(slicer)` (`[0,0,0]` for `View` Peel). Pan runs through Lipschitz `applyClearanceCushion`.
- **4-Regime Auto-Orbit (`resolveOrbitSession`) & Fly Mode**: Chooses `turntable`, `surface` (`±0.14`/`±0.22` rings + `2.2D` cap), `cavity` (`[160D, volCap]`, `alphaOpen * min(0.75 dVis, 0.85 rRoom)`, `slideOrbitStepWithinClearance`), or `look` (`Alt+Drag` / Fly). Uses `G_target = 1.45` mouse / `1.85` touch, `rotateCameraHorizonStabilized`, `ownViewsRef`, cached per-gesture `ViewportBounds`, `touchcancel`/`blur` recovery. Fly (`M`/`Esc`) sets `getCameraFocalLength` (`0.90` landscape / `0.70` portrait), zero-ray `look` drag, and `computeFlyStep` (`0.18D` tap / `0.55D/s` hold, passing `skipInsideResolve` during repeats). Slicer is strictly user-controlled.

## 2. Hardware Tiering, DPR & Adaptive Loop (`gpuTier.ts`, `dpr.ts`, `performanceController.ts`)

```mermaid
stateDiagram-v2
  [*] --> Interacting : pointer/wheel/slider/transition
  Interacting --> Settling : input released (single-shot settled target)
  Interacting --> Interacting : 30/45 FPS EMA target, 4-tier cascade + f32 valve
  Settling --> Interacting : new input or slider drag
  Settling --> Settling : sliceBudgetMs target, K tile split 1..32 before shed
  Settling --> Locked : completedAccumulation & settleTime >= 1.0 (0 idle GPU/RAF)
  Locked --> Settling : physW/H resize / param or slicer / debug edit
```

| Tier | Criteria | Int / Slice | Samples | `K_max` | Accum | `f32` Fallback | DPR Budget (Int / Set / Floor) |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: | :--- |
| **`mobile-low`** | Fallback, compat+touch, `<256 MiB`, or touch `<=4c/4GB` | `33.3 / 22 ms` | `6` | `32` | `HalfFloat` | `true` | `0.65M (1.25×) / 1.4M (1.75×) / 0.5×` |
| **`mobile-high`** | Default (mobile, 6-core Mac, Safari compat w/ `>=8192` tex) | `33.3 / 24 ms` | `10` | `32` | `HalfFloat` | `true` | `1.1M (1.5×) / 2.2M (2.25×) / 0.5×` |
| **`desktop-high`** | `!touch && !compat && !fallback && cores>=8 && >=1GiB (or >=256MiB+8GB)` | `22.2 / 28 ms` | `16` | `16` | `Float` if filterable | `false` | `1.4M (1.5×) / 2.5M (2.25×) / 0.5×` |

- **DPR Separation & `df64` Budget**: `App.tsx` / `useViewportDpr.ts` import DPR helpers strictly from `src/utils/dpr.ts`. `minLargeViewportInteractiveDpr` gates on physical pixels (`cssPx * dpr² >= 750_000`). `getDeepZoomDprBudget`: `320k / 420k / 750k` int (`0.25×` mobile / `0.35×` desktop floor) and `600k / 650k / 1.5M` set (`1.25×` mobile / `1.5×` desktop cap); stays in `rawMode === 1` even when `forceInteractiveF32` fires.
- **EMA & Interactive Cascade**: Drops `isSyntheticFirstFrame` (`hadPrevFrameClock === false`); measures async interactive GPU submit duration via `queue.onSubmittedWorkDone()` when `isActivelyMoving`; 2-frame `> 350 ms` TDR stall filter; fast-sheds after `2` consecutive `> 2×` target frames (else `3` warmup); asymmetric EMA (`baseWindow = interacting ? 30 : 15`, `effWindow = lag ? max(2, base/3) : base`, `alpha = 0.9` on severe slow jump; `isInteracting && errorRatio > 1` `gain = 0.85`). Cold-seeds `interactiveResolutionScale = max(minInteractiveScale, 0.5)` once on mobile tiers (`mobile-low`/`mobile-high`) for `heavyF32PreSplit: true` (`1..5`). Cascade: Tier 0 (`multiplier > 1.35` bonus-eps drop) → Tier 1 `0.25×` DPR (`0.05` upward hysteresis, `max(target * 1.15, 0.0185)` headroom, `2s→4s→8s` holdoff) → Tier 2 `minInteractiveSteps` (`72` Apol, `64` Menger, `56` Julia/Mbox, `52` Bulb, `48` Sierp) → Tier 3 `maxInteractiveEpsilon` (`0.0006` Julia, `0.00085` Apol, `0.0009` Menger, `0.0011` Bulb/Sierp/Mbox) → Tier 4 `minInteractiveIterations` (Julia `64`, Mbox `18`, Sierp `10`, Bulb/Menger/Apol `8`).
- **Sticky `forceInteractiveF32` Valve & Settled Slicer**: Fires when `allowInteractiveF32Fallback && isDeepZoom && zoom < 10000` (2 severe stalls or exhausted + `smoothedDelta > 45 ms`), holds `f32StickyUntil = 15s`. On release, `selectSettledTargetOnce` picks tier settled quality once; pre-seeds Sample 0 at `K >= 8` on heavy mobile (`mobile-low`/`mobile-high` `1..5`), `K >= 4` on `mobile-low` light or prior lag, and `K >= 8/16/32` in `df64` (`32` on Julia or `>= 1e5×`). Splits `K ∈ {1..32}` (`> 1.25 * T_slice`) before shedding under `severeSliceFloorSec = max(0.16, 5 * T_slice)`, capping `df64` step-shed base at `180`. `DebugPanel` edits lock `manualSettledOverride`; `useFrameTiming` shows `RefiningStatusChip` after `REFINING_SHOW_DELAY_MS = 250` via imperative `ref` updates (`1..99%`) and unmounts it cleanly when `isSettledQualityLocked` yields `0` idle RAF/GPU submits.

## 3. `WebGPURenderer` Ping-Pong Loop & Wallpaper Export

- **`FractalRenderSession` (`src/engine/fractalRenderSession.ts`, `fractalPipeline.ts`)**: `depth: false`, `ACESFilmicToneMapping` + `SRGBColorSpace` on canvas, `NoToneMapping` + `LinearSRGBColorSpace` on ping-pong `accumRT[0..1]`, single-call `select()` node, stop `_animation` RAF, reject WebGL. Pre-warms F32 + blit at init; lazy-swaps `'fma'` after `probeHardwareFmaKernel`; defers `df64` `compileAsync` until zoom/demand `>= 200` (`<= 8000`) or `2.5s` lock. Coupled zoom glide + Chasles orbit + `cameraJumpId` guard. Atomic resize defers `int → set` swapchain resize until Sample 0 finishes (`K_eff = min(K, physH)`, `4000ms`/`3000ms` sample time cap, `onSubmittedWorkDone()` per slice). Disposal order: `placeholderTex` → `accumRT` → materials → `placeholderTex` → `_initialized !== false` `renderer.dispose()` (`MAX_INIT_RETRIES = 3`, skipped if `!navigator?.gpu`).
- **`screenshot.ts`**: Offscreen `WebGPURenderer` `<= 3840px`, 4 Halton linear-HDR samples (`~400k` F32 / `~80k` DF64 px strips, `probeHardwareFma` in DF64), single ACES/sRGB blit, and **synchronous `ctx.drawImage(renderCanvas, ...)` immediately after final `renderer.render(...)`** (zero post-blit `await`).
