---
name: adaptive-performance-and-camera
description: >-
  Tune and debug Fractal Diver's hardware-tiered adaptive performance controller, ping-pong
  progressive slice accumulation, demand-driven WebGPURenderer lifecycle, DPR budgeting, Powers-of-Ten
  camera physics, DebugPanel overrides, and tiled 4K wallpaper export. Use when modifying
  gpuTier.ts, dpr.ts, usePerformanceAdaptation.ts, useFractalInteraction.ts, cpuFractalDE.ts,
  FractalCanvas.tsx, DebugPanel.tsx, App.tsx frame-timing/locking logic, or screenshot.ts.
---

# Adaptive Performance, WebGPURenderer Lifecycle & Camera Physics

Use this runbook when tuning hardware tiers, ping-pong accumulation slicing, DPR budgeting, resize/idle-sleep behavior, Powers-of-Ten camera physics, or 4K wallpaper export.

---

## 1. Hardware Tiering & Closed-Loop Controller ([`gpuTier.ts`](../../../src/utils/gpuTier.ts), [`dpr.ts`](../../../src/utils/dpr.ts), [`usePerformanceAdaptation.ts`](../../../src/hooks/usePerformanceAdaptation.ts), [`App.tsx`](../../../src/App.tsx))

1. **Hardware Tier Detection (`detectGpuTier(renderer)`)**:
   - Zero extra `requestAdapter()` calls; reads initialized `backend.adapter` / `device` features & limits, `adapterInfo`, and navigator hints.
   - `mobile-low`: `isFallbackAdapter`, compat (`!core-features-and-limits`) paired with `hasTouch` or `maxBufferSize < 268_435_456`, or touch with `<= 4` cores / `<= 4 GB` (`33.3ms` interactive, `22ms` slice budget, `N=6`, `K_max=32`, `HalfFloatType`, `allowInteractiveF32Fallback=true`, DPR `0.65M/1.25x` int, `1.4M/1.75x` set).
   - `mobile-high`: Default fallback including 6-core integrated Macs (`33.3ms` interactive, `24ms` slice budget, `N=10`, `K_max=32`, `HalfFloatType`, `allowInteractiveF32Fallback=true`, DPR `1.1M/1.5x` int, `2.2M/2.25x` set).
   - `desktop-high`: `!hasTouch && !isCompat && !isFallback && cores >= 8 && maxBufferSize >= 1 GiB` (`22.2ms` interactive, `28ms` slice budget, `N=16`, `K_max=16`, `useFloat32Accum` gated on `renderer.hasFeature('float32-filterable')`, `allowInteractiveF32Fallback=false`, DPR `1.4M/1.5x` int, `2.5M/2.25x` set).
2. **Interactive 4-Tier Cascade + Emergency `f32` Valve**:
   - Sheds load strictly in order: (1) `interactiveResolutionScale -> DPR` (`0.25x` steps via `getDprBounds`/`calculateTargetDpr`; deep-zoom `df64` uses `getDeepZoomDprBudget` interactive `320k/420k/750k` px down to `0.35` DPR, Retina settled `600k/900k/1.5M` px at `1.25x/1.5x`, and `df64` steps `64`/`80`/`96` interactive up to `136`/`240`/`320` settled), (2) `interactiveSteps` (`[minInteractiveSteps, interactiveSteps]`), (3) pixel-bounded `interactiveEpsilon` (`maxInteractiveEpsilon <= 0.002`), (4) `interactiveIterations` down to `minInteractiveIterations`.
   - If `allowInteractiveF32Fallback && isDeepZoom && zoom < MAX_F32_FALLBACK_ZOOM (3600) && isInteracting` and (`delta > 350ms` or `Tiers 1–4 exhausted && smoothedDelta > 45ms`), activates `forceInteractiveF32` (resets on release, `>= 3600x`, or full reverse recovery).
   - `App.tsx` passes base adaptive iterations directly without legacy `+6`/`+16` zoom-boost clamps (`fractalEngine.ts` scales `coneOctaves * itersPerOctave` continuously).
3. **Settled Progressive Slice Controller (`'settled-slice'`)**:
   - Selects `(settledEpsilon, settledIterations, settledSteps, settledResolutionScale = 1.0)` **once** on settle entry (zero mid-accumulation iteration-ramp resets).
   - Pre-seeds `df64` Slice 0 at `K >= 8/16/32` (`N` capped to `2/2/4`) and splits horizontal scissor tiles (`K in {1, 2, 4, 8, 16, 32}`, capped at `maxTileCount`) whenever `sliceMs > 1.25 * T_slice`, degrading `settledResolutionScale` / quality only if `atMaxTileCount && multiplier > 2.5`.
   - `DebugPanel.tsx` uses `readOnly={isInteracting}` (never locks mid-accumulation), and `manualSettledOverride` protects manual values until the next user interaction.
   - `App.tsx` locks `isSettledQualityLocked = true` immediately on `meta?.completedAccumulation && settleTimeRef.current >= 1.0 && !effectiveInteracting && !isMoving`.

---

## 2. Direct `WebGPURenderer` Ping-Pong & Lifecycle ([`FractalCanvas.tsx`](../../../src/components/FractalCanvas.tsx))

- **DPR Module Separation**: Keep `App.tsx` importing `getDprBounds` / `getDeepZoomDprBudget` from [`src/utils/dpr.ts`](../../../src/utils/dpr.ts) (never `FractalCanvas.tsx`) so `App.test.tsx`'s `FractalCanvas` mock remains intact.
- **3-Limb Packing & Coupled Collinear Glide**: Splits float64 `cameraPosition` via `splitVec3To3Limbs` (`hi/lo/sub`), passes `uniformZeroGuard = 0.0`, switches `computePrecisionMode` (`[1800, 2400]` hysteresis), couples translation to focal scale (`posAlpha = clamp((nextFocusDist - curFocusDist) / (targetFocusDist - curFocusDist), 0, 1)` when `|logScaleDiff| > 1.5e-4`, `-28` pull-back for `> 8.0`, `cameraJumpId`/`lastHandledJumpIdRef` deep-pocket backoff guard on `Step Back`/`#v=`/`debugBridge.setView`, macro `f32` guard on cross-fractal deep-zoom switches), snapping below `1.5e-4`. Keep `touch-none` on `<canvas>` alongside `onTouchCancel`.
- **Ping-Pong `accumRT[0..1]`, TSL Safety & Zero-Flash**:
  - `HalfFloatType` by default; `FloatType` ONLY when `tier.useFloat32Accum && hasFeature('float32-filterable')`, with `LinearSRGBColorSpace`, `NearestFilter`, `ClampToEdgeWrapping`, `depthBuffer: false`, `NoBlending`, calling `initRenderTarget` on create/resize (`physW/physH` floored, `K_eff = min(K, physH)`).
  - Pre-warms `interactiveF32` / `blit` (`_getFrameBufferTarget()`), `accumF32` (`rt0`, `depth = false`, `NoToneMapping`, `LinearSRGBColorSpace`) via `compileAsync` after `init()`, and defers `df64` background warming on a scratch `Mesh`/`Scene` (with sync state restore) until approaching precision switch or 2.5s settled lock.
  - Uses `uniform(0, 'int')`, single-call `renderFractalF32` / `renderFractal` (`prevColor` / `sampleWeight` `select()` around `historyTexNode` so `ConditionalNode` never duplicates raymarching), `NoToneMapping` + `LinearSRGBColorSpace` around offscreen `writeRT` passes, and single-pass `textureLoad(blitTexNode, ivec2(screenCoordinate))` (keeping `SRGBColorSpace` + `ACESFilmicToneMapping` for display, omitting `renderOutput`).
  - `flushPendingCanvasResize` defers settled swapchain `setPixelRatio`/`setSize` across `interactive -> settled` until Sample 0's final slice blits (preserving the live interactive frame with zero blankout flicker) and executes `screenDirty`/re-interaction resizes atomically before `renderer.render` in the same JS turn. Cold `screenDirty` repaints use `interactiveF32` preview only when `zoomVal < 2000 && maxAbsOriginOverFocusDist < 2000` (deep-zoom repaints stay in `df64`), awaiting `device.queue.onSubmittedWorkDone()` per settled slice and wrapping `setRenderTarget`/`setScissorTest`/`autoClear` in `try/finally`.
  - Stops Three.js `_animation` RAF, resets `historyTexNode`/`blitTexNode` to `placeholderTex`, disposes `accumRT[0..1]` + materials + placeholder texture **before** `renderer.dispose()`, mounts `<canvas key={retryCount}>`, and fires `onAccumulationInvalidated` on real `physW/H` resize while locked.

---

## 3. Powers-of-Ten Camera Physics & Casual Navigation ([`cpuFractalDE.ts`](../../../src/utils/cpuFractalDE.ts), [`useFractalInteraction.ts`](../../../src/hooks/useFractalInteraction.ts), [`viewHistory.ts`](../../../src/utils/viewHistory.ts))

- Canonical float64 `CameraState64` (`MIN_FOCUS_DIST = 5e-13`, `MAX_FOCUS_DIST = 50000`, `1e13x` max zoom) synchronized with legacy `(zoom, offset, rotation)` via `applyCameraUpdate` / `cameraToLegacy` / `legacyToCamera`.
- `probeRay64` (`nearClipLocal = 0.38` unsliced / `0.05` sliced) & `computeEyeIterFloat` drive pointer-centered zoom (clamping `D_next` first, deriving `actualDeltaLog`, and clamping grazing spire approaches), depth-locked 1:1 panning guarded by `applyClearanceCushion`, 3-regime auto-orbit (`resolveOrbitSession`: `macro` / `surface` / enclosed `look`), and double-click/tap radial dive & crust phase-through (`computeDiveTarget` with `0°` roll drift and `AnchorReticle` feedback).
- Bounded `24`-entry `viewHistory.ts` (`Step Back` / `Backspace` / `Alt+ArrowLeft`), passive `ScaleReadout` + `Inside` indicator (`InteractionInstructions.tsx`), and hardened `#v=` URL hash sharing (`App.tsx` `Share` button).

---

## 4. Tiled 4K Wallpaper Export ([`screenshot.ts`](../../../src/utils/screenshot.ts))

- Accepts canonical `cameraPosition`/`focusDist` (with `zoom`/`offset` fallback), binds all 28 uniforms, accumulates 4 Halton samples into `HalfFloatType` ping-pong `RenderTarget`s in `~400k px/tile` scissor strips (awaiting `onSubmittedWorkDone?.()` per sample + `setTimeout(0)` yields), blits via single-pass `textureLoad` onto `SRGBColorSpace` + `ACESFilmicToneMapping`, bicubic-downsamples (`<= 3840px`), and disposes `rt`/materials before `renderer.dispose()`.

---

## 5. Verification

```bash
npm run lint && npx vitest run --coverage
npm run build && npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe
npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
```
