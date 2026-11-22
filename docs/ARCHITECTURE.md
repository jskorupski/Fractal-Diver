# Fractal Diver — System Architecture

This document details the runtime data flow, canonical `float64` camera math, dual-regime `f32`/`df64`/`72-bit tf` WGSL raymarching pipeline, hardware-tiered progressive slice rendering, closed-loop adaptive quality controller, and testing architecture of **Fractal Diver**.

---

## 1. High-Level System Topology

```mermaid
flowchart TD
  UI["User Input & HUD Controls\n(useFractalInteraction + probeRay64 / 3-Regime Orbit / Dive,\nScaleReadout, AnchorReticle, ViewHistory, ParameterPanel, SlicerPanel, DebugPanel)"] --> App["src/App.tsx\nCanonical CameraState64 + legacy sync + #v= URL sharing,\nGPU tier wiring, settled-slice lock, debug bridge"]
  App -->|3-limb origin, focusDist, params, slicer, K tiles| Canvas["src/components/FractalCanvas.tsx\nDirect WebGPURenderer + demand RAF loop\nping-pong accumRT + scissor tiling + single-pass blit"]
  Canvas -->|28 TSL uniforms + fullscreen quad| Shader["src/shaders/fractalEngine.ts\nDual-regime f32/df64/tf WGSL raymarcher\ncontinuous coneOctaves LOD + omega over-relaxation + 1-tap IGN AO"]
  Canvas -->|"onFrameTime(delta, isStillSmoothing, meta)"| Pulse["App.tsx handleFrameTime()\nFPS meter + slice completion lock"]
  Pulse -->|EMA error & slice budget| Adapt["src/hooks/usePerformanceAdaptation.ts\n4-tier interactive + forceInteractiveF32\nsettled-slice K tile split -> quality shedding"]
  Adapt -->|resScale, steps, eps, iters, K, f32Valve| App
  App -->|snapshot on click| Export["src/utils/screenshot.ts\nOffscreen WebGPURenderer <= 3840px\n4 Halton samples in ~400k px scissor strips + ACES/sRGB"]
```

---

## 2. Coordinate Spaces & Raymarching Pipeline (`src/shaders/fractalEngine.ts`, `src/utils/cpuFractalDE.ts`)

### Canonical `float64` Camera & Dual-Regime Packing
1. **Canonical Camera (`CameraState64`)**: Eye `position` ($[x, y, z]$ in IEEE-754 `float64`), unit `rotation` quaternion, and local scale `focusDist` in `[5e-13, 50000]` (`MIN_FOCUS_DIST .. MAX_FOCUS_DIST`, supporting `1e-4x .. 1e13x` magnification). `cameraToLegacy` / `legacyToCamera` / `applyCameraUpdate` maintain an exact bijection with legacy `(zoom = 5 / focusDist, offset = position + forward * focusDist)`.
2. **Screen Coordinates & Rays**:
   - Pixel UVs are jittered by `uniformJitter / resolution` (`(0, 0)` interactively and on sample `0`; Halton `(2, 3)` offset in `[-0.5, 0.5]` px on settled samples `k >= 1`).
   - `uvCoords = (jitteredUv - 0.5) * vec2(resolution.x / resolution.y, 1.0)`
   - `rayDirection = uniformRotation * normalize(vec3(uvCoords, 1.5))`
3. **3-Limb Eye Splitting & Fast-Math Guards**:
   - `splitVec3To3Limbs` splits `float64` camera `position` into `(uniformOriginHi, uniformOriginLo, uniformOriginSub)` (all 53 mantissa bits).
   - **Mode `0` (`f32` camera-relative)**: `pt = originHi + (originLo + deltaFrac)`, zero `uniformOffset` cancellation.
   - **Mode `1` (`df64` + 72-bit `tf`)**: Triggered by `computePrecisionMode` with `[1800, 2400]` hysteresis on `zoom * max(1, |pos.x|, |pos.y|, |pos.z|)`. Uses Dekker/Knuth `dfTwoSum` / `dfTwoProd` (`fma`) guarded by `bitcast` `dfBarrier(..., uniformZeroGuard)`, and 72-bit triple-float `tf` modular folding for Menger Sponge (`type 1`).
   - Raymarch stepping (`totalDist`, `deltaFrac = rayDirection * (totalDist * uniformWorldScale)`) runs cleanly in `f32` relative to the eye, recovering world distances via `exp2(uniformLog2Zoom - derivLog2)` (`POW2_NEG60` exponent rescaling).

### Deterministic Near-Lens Clip, Hollow-Shell Interior, Over-Relaxation & Continuous LOD
- **Deterministic Near-Lens Clip & Polar-Safe Mandelbulb**: Rays start at `totalDist = 0.25`. When the CSG slicer is disabled (`uniformSlicerEnabled < 0.5`), a crisp deterministic `minHitDist = 0.38` near-clip window (`probeRay64` `nearClipLocal = 0.38`) skips occluded near-lens shells (`+max(0.05, dist)`) without sample-index stippling, while tracking `stepCount` separately from `stepIdx` (`stepCount > 0` fallback guard within `12.0 * threshold`). Both `getMandelbulbF32` (`f32ComplexPowInt` / folded `atan2(rho, abs(z.z))`) and CPU `evalMandelbulb64` eliminate `acos(z/r)` polar cancellation near `rho -> 0`.
- **Hollow-Shell & Over-Relaxation (`omega`)**: Unsliced rays march `abs(signedDist)` with `omega = 1.35` (`0, 1, 4`) or `1.50` (`2, 3, 5`), disabling over-relaxation when `totalDist < 0.60`, `dist < threshold * 8.0`, or `relaxCooldown > 0`. On overshoot (`prevStepLength > (prevStepRadius + max(0.0, dist)) * 0.95 || prevSigned * signedDist < 0.0`), rays step back to `prevDist + 0.85 * prevStepRadius` while preserving `(prevDist, prevSigned, hasPrev)` and setting `relaxCooldown = 4`. Secant root interpolation runs only on non-over-relaxed steps (`totalDist >= minHitDist && abs(prevSigned) < 0.2`), advancing past `crossDist < minHitDist`.
- **Continuous Pixel-Cone Detail**: `coneOctaves = max(0.0, uniformLog2Zoom + log2(5.0 / max(0.25, totalDist)))`, `iterFloat = clamp(baseIter + coneOctaves * itersPerOctave, 1.0, 250.0)`, blending adjacent iterations via `smoothstep` and exiting early on `coneRatio` / `deriv * coneWorld`.
- **Normals, 1-Tap IGN AO & Scale-Invariant Fog**: 4-tap tetrahedral normals use a `df64`-tightened stencil floor (`1.5 * max(|originHi|) * 7.1054e-15 / worldScale`, or `1e-15` for Menger `tf`). Settled passes evaluate 1 stratified Interleaved Gradient Noise AO tap (`uniformSampleIndex`), combined with `stepAO`, studio lighting, ACES tonemapping, and zoom-normalized fog (`totalDist / max(1.0, exp2(min(20.0, uniformLog2Zoom) * 0.8))`).

---

## 3. Fractal Catalog & Parameter Mapping (`src/constants/fractals.ts`)

`uniformParameters` packs `(qualityOffset, param1, param2, param3)` into `(x, y, z, w)`:

| ID | Fractal | WGSL Functions (`F32` / `Df64`) | `param1` (`y`) | `param2` (`z`) | `param3` (`w`) | Default Zoom | Slicer Default | Int Steps (`min`–`default`) | `maxInteractiveEpsilon` | Settled Iters (`default`–`max`) |
| :-: | :--- | :--- | :--- | :--- | :--- | :-: | :-: | :-: | :-: | :--- |
| `0` | **Mandelbulb** | `getMandelbulbF32` / `Df64` | Power (`8.0`) | — | — | `1.2` | Off | `64–120` | `0.0015` | `10–22` |
| `1` | **Menger Sponge** | `getMengerSpongeF32` / `Tf` | Scale (`3.48`) | — | — | `1.0` | Off | `64–120` | `0.0015` | `14–32` |
| `2` | **Julia Set** | `getJuliaF32` / `Df64` | — | C Real (`-0.8`) | C Imag (`0.156`) | `1.2` | On (Z=0) | `48–80` | `0.0015` | `64–128` |
| `3` | **Sierpinski** | `getSierpinskiF32` / `Df64` | Scale (`1.75`) | — | — | `1.0` | Off | `40–60` | `0.0018` | `20–48` |
| `4` | **Mandelbox** | `getMandelboxF32` / `Df64` | Scale (`2.0`) | Min Radius (`0.135`) | Fixed Radius (`1.0`) | `0.15` | Off | `56–100` | `0.0015` | `36–80` |
| `5` | **Apollonian** | `getApollonianF32` / `Df64` | Scale (`1.0`) | — | — | `1.5` | On (Z=0) | `40–60` | `0.002` | `14–48` |

---

## 4. Hardware-Tiered Progressive Rendering & Adaptive Control

1. **Hardware Tier Detection (`src/utils/gpuTier.ts`)**:
   - Inspects initialized `renderer.backend.adapter` / `device` features & limits + navigator hints (`0` extra `requestAdapter()` calls) to classify `mobile-low` (fallback adapter, compat + touch/buffer `< 256 MiB`, or touch with `<= 4` cores / `<= 4 GB`), `mobile-high` (default high-DPI mobile & `<= 6`-core integrated GPUs), or `desktop-high` (`!hasTouch && !isTrueCompat && !isFallback && cores >= 8`, with `maxBufferSize >= 1 GiB` on full adapters or `>= 256 MiB` + `>= 8 GB` RAM when `backend.adapter` is omitted, gating `useFloat32Accum` on `renderer.hasFeature('float32-filterable')`).
   - Feeds tier `dprBudget` into `getDprBounds` / `calculateTargetDpr` / `getDeepZoomDprBudget` (`src/utils/dpr.ts`), slice targets (`22/24/28ms`), sample targets (`6/10/16`, capped in `df64` to `2/2/4`), and max scissor tiles (`K_max = 32/32/16`).
2. **Interactive Mode (`activeInteracting`, 30 / 45 FPS EMA target)**:
   - Coupled collinear camera glide (`FractalCanvas.tsx`): `posAlpha = clamp((nextFocusDist - curFocusDist) / (targetFocusDist - curFocusDist), 0, 1)` when `|logScaleDiff| > 1.5e-4` (with `posUlpFloor = maxOriginAbs * 1e-14` ULP stall convergence/snap, `-28` exponential pull-back when `logScaleDiff > 8.0`, and macro `f32` re-seed on cross-fractal deep-zoom switches), eliminating lateral flyby during Reset / fractal switches.
   - Tier 0 bonus-epsilon release + 4-tier non-destructive cascade (`ResolutionScale -> Steps -> Epsilon -> emergency Iterations`) plus `forceInteractiveF32` cooldown-gated fallback capped below `MAX_F32_FALLBACK_ZOOM = 3,600` (`allowInteractiveF32Fallback && isDeepZoom && zoom < 3600` when `delta > 350ms` or `Tiers 1–4 exhausted && smoothedDelta > 45ms`, keeping `3,600×..10^13×` interactive frames in `df64`). Deep-zoom `df64` caps interactive pixels (`320k/420k/750k`, DPR floor `0.35`), Retina settled pixels (`600k/900k/1.5M`, `1.25x/1.5x` max settled DPR), and `df64` steps at `64`/`80`/`96` interactively up to `136`/`240`/`320` settled.
3. **Non-Blocking Ping-Pong Accumulation, Atomic Swapchain Resizing & Scissor Tiling (`FractalCanvas.tsx`, `usePerformanceAdaptation.ts`)**:
   - Pre-warms `interactiveF32` / `blit` against `_getFrameBufferTarget()` and `accumF32` (`rt0`, `depth = false`, `NoToneMapping`, `LinearSRGBColorSpace`) via `compileAsync` after `init()`, and defers `df64` background warming on a scratch `Mesh`/`Scene` (with sync state restoration) until approaching the precision switch (`zoom >= 200`, `|origin|/focusDist >= 200`, or `zoom <= 8000`) or 2.5s settled lock. Production builds compact static WGSL template blocks via `wgslCompactPlugin()` (`vite.config.ts`) and tree-shake test-only entrypoints via `/*#__PURE__*/`.
   - Uses `HalfFloatType` ping-pong `RenderTarget`s (`FloatType` ONLY on `desktop-high` with `float32-filterable`), `LinearSRGBColorSpace`, `NearestFilter`, `ClampToEdgeWrapping`, `depthBuffer: false`, `NoBlending`, toggling `NoToneMapping` + `LinearSRGBColorSpace` around offscreen `writeRT` passes so Three.js writes linear HDR directly into `writeRT`.
   - Defers swapchain canvas resize (`setPixelRatio`/`setSize`) across `interactive -> settled` until Sample 0's final slice blits (`flushPendingCanvasResize`) so settled slices accumulate offscreen cleanly over the live interactive frame, and pairs every `screenDirty` resize/re-interaction repaint synchronously with `renderFrame` in the same JS turn (zero 120Hz blankout flicker). Cold `screenDirty` repaints allow `interactiveF32` preview only for `zoomVal < 2000 && maxAbsOriginOverFocusDist < 2000`, always rendering deep-zoom repaints in `df64`.
   - Selects settled target `(settledEpsilon, settledIterations, settledSteps, settledResolutionScale = 1.0)` **once** on settle entry (zero mid-accumulation resets). Pre-seeds `df64` Slice 0 at `K >= 8/16/32` and splits horizontal scissor bands (`K in {1, 2, 4, 8, 16, 32}`, adjusted only at `tileIndex === 0`) when `sliceMs > 1.25 * T_slice`, awaiting `device.queue.onSubmittedWorkDone()` per slice (`0` queue backlog) and blitting once per completed sample via `textureLoad(blitTexNode, ivec2(screenCoordinate))` (keeping `SRGBColorSpace` + `ACESFilmicToneMapping` untouched on the renderer). Disposes resources before checking `_initialized !== false` for `renderer.dispose()` (avoiding Three.js `setAnimationLoop(null)` re-init).
   - Once `completedAccumulation && settleTimeRef.current >= 1.0`, `App.tsx` sets `isSettledQualityLocked = true` (`0` idle RAF ticks, `0` GPU submits). Real `physW/physH` resizes invoke `onAccumulationInvalidated()` to re-accumulate cleanly, while `DebugPanel.tsx` gates inputs on `readOnly={isInteracting}` and protects `manualSettledOverride` until the next interaction.
4. **Powers-of-Ten Camera Physics & Casual Navigation UX (`cpuFractalDE.ts`, `useFractalInteraction.ts`, `viewHistory.ts`, `AnchorReticle.tsx`)**:
   - Pointer-centered wheel/pinch zoom down to `MIN_FOCUS_DIST = 5e-13` (`1e13x`) synchronized via `computeEyeIterFloat`, `adaptLog <= 0.5 * deltaLog` magnification floor, normalized `deltaMode` + delta accumulation, and grazing-spire approach clamping; depth-locked 1:1 panning guarded by Lipschitz-damped `applyClearanceCushion`; 3-regime auto-orbit (`resolveOrbitSession`: macro sculpture turntable, zoomed exterior surface anchor via `center` + `±6%` cross-rays, and gimbal-free eye-centered `look` when enclosed); and clean `handleTouchCancel` recovery.
   - Double-click / touch double-tap (guarded against `>= 6px` drags and modifier keys) runs `computeDiveTarget` to dive radially with `0°` roll drift toward surface features or phase cleanly through thin hollow crusts (`solid` / `dashed` zero-RAF `AnchorReticle` feedback).
   - HUD integrates passive `ScaleReadout` + `Inside` indicator (`InteractionInstructions.tsx`), bounded `24`-entry `Step Back` waypoint navigation (`Backspace` / `Alt+ArrowLeft`), and prototype-safe `#v=` URL hash sharing (`clampFractalParams`, `Share` button with clipboard / `execCommand` / `URL Ready` status announcement).
5. **4K Export (`screenshot.ts`)**: `takeWallpaperScreenshot` renders `4` Halton samples into `HalfFloatType` ping-pong `RenderTarget`s in `~400k` (`f32`) / `~80k` (`df64`) px scissor strips (`onSubmittedWorkDone` + `device.lost` guards), blits once to `SRGBColorSpace` + `ACESFilmicToneMapping`, bicubic-downsamples (`<= 3840px`), and disposes targets/materials before checking `_initialized !== false` for `renderer.dispose()`.

---

## 5. Verification Strategy

- **Unit & Integration Tests (`npm test`)**: Vitest 4 under `happy-dom` covering `gpuTier.ts`, `dpr.ts`, `cpuFractalDE.ts`, `viewHistory.ts`, `useFractalInteraction.ts`, `usePerformanceAdaptation.ts`, `FractalCanvas.tsx`, `FractalSelector.tsx`, `AnchorReticle.tsx`, `DebugPanel.tsx`, `screenshot.ts`, `src/seo.test.ts`, `src/utils/pwa.test.ts`, `src/sw.test.ts`, `src/harness.test.ts`, and `src/App.test.tsx`.
- **Zero-Drift CPU WGSL Testing (`src/shaders/fractalEngine.test.ts`)**: Extracts live `(renderFractal as any).functionNode.code`, transpiles via `compileWGSLModule` (`f32Mode`, `struct`, `bitcast<T>`, `fma`, `trunc`, `floor`, `exp2`, `Proxy` swizzles), and verifies `df64`/`72-bit tf` precision + raymarching from `0.15x` to `1e12x`.
- **Playwright Metal WebGPU Probes (`scripts/ui-probe.ts`, `scripts/perf-probe.ts`)**: Drives `window.__FRACTAL_DIVER_DEBUG__` across desktop & mobile presets, checks `0` idle GPU submits/`0` idle RAF ticks, interactive p50/p95 FPS, catalog non-blackout pixels, layout geometry, and offline PWA reload.
