# Fractal Diver — Camera Physics, WebGPU Lifecycle & Adaptive Performance

Deep technical reference for pure camera/math modules ([`src/math/precision.ts`](../src/math/precision.ts), [`src/camera/`](../src/camera/), [`src/fractals/cpu/`](../src/fractals/cpu/), re-exported via [`src/utils/cpuFractalDE.ts`](../src/utils/cpuFractalDE.ts)), [`src/interaction/`](../src/interaction/) + [`src/hooks/useFractalInteraction.ts`](../src/hooks/useFractalInteraction.ts), [`src/utils/gpuTier.ts`](../src/utils/gpuTier.ts), [`src/utils/dpr.ts`](../src/utils/dpr.ts), [`src/engine/`](../src/engine/) (`performanceController.ts`, `fractalRenderSession.ts`, `cameraSmoother.ts`, `viewportSizer.ts`, `pipelineManager.ts`, `accumScheduler.ts`, `threeWebGpuInterop.ts`), [`src/hooks/usePerformanceAdaptation.ts`](../src/hooks/usePerformanceAdaptation.ts), [`src/components/FractalCanvas.tsx`](../src/components/FractalCanvas.tsx), [`src/utils/fractalPipeline.ts`](../src/utils/fractalPipeline.ts), and [`src/utils/screenshot.ts`](../src/utils/screenshot.ts).

> See [docs/ARCHITECTURE.md](./ARCHITECTURE.md) for the system overview and [docs/SHADER_MATH.md](./SHADER_MATH.md) for dual-regime WGSL raymarching math.

---

## 1. Canonical `float64` Camera Physics & Navigation

### Canonical State & CPU↔GPU Parity (`cpuFractalDE.ts`)
- **State (`CameraState64`)**: Eye `position` (`[x, y, z]` in IEEE-754 `float64`), unit `rotation` quaternion, and local scale `focusDist` (`D`) in `[MIN_FOCUS_DIST = 5e-13, MAX_FOCUS_DIST = 50000]` (`10^-4× .. 10^13×`). `cameraToLegacy`, `legacyToCamera`, and `applyCameraUpdate` maintain an exact bijection with legacy `(zoom = 5 / D, offset = position + forward * D)`.
- **Zoom-Out Framing Ceiling**: Per-fractal `getMaxFocusDist(type) = min(MAX_FOCUS_DIST, 4.5 * homeD)` stops accidental runaway microscopic shrinking on finite fractals.
- **CPU Probe Sync**: `evalFractalDE64` mirrors all 6 fractals and all 3 curated knobs in `float64` (quantizing `p1`, `p2`, `p3`, `slicerOffset` via `Math.fround`, matching `getMaxCpuIters` up to `560` on Julia, `96` on low-power Mandelbulb, `160` on low-scale Sierpinski, `80` on Mandelbox, `56` on Apollonian, plus `POW2_NEG256` derivative rescaling in `evalMandelbulb64`/`evalJulia64`). `probeRay64` shares the shader's `totalDist = 0.25` start, `nearClipLocal = slicerEnabled ? 0.0 : 0.38` clip, `focalOctaves = log2(focalLength / 1.5)` compensation, `maxDist = max(60.0 * worldScale, 50.0)`, and fast `View` Peel (`axis === 3`) ray-skip (`resolveSlicerForCamera` / `getViewPeelDepthFrac`). `App.tsx` feeds settled-grade `getCpuNavIterations` (floored at `defaultSettledIterations`) to CPU nav probes, decoupled from `<FractalCanvas>`'s interactive `adaptiveIterations`.

### Pointer-Centered Powers-of-Ten Zoom & Depth-Locked Pan (`useFractalInteraction.ts`)
- **Pointer Zoom**: Casts `probeRay64` (`maxSteps: 160`) along the cursor/pinch ray, using verified open travel `hit.dist` directly when a ray exhausts (never halving/capping at `D`), clamping anchor distance `dTarget ∈ [0.1 * D, 8.0 * D]` and scale adaptation `adaptLog <= 0.5 * deltaLog`. Normalizes wheel `deltaMode` + rapid burst accumulation, steers gently toward off-edge silhouettes (`centerHit` / `±0.24` cross-ray detection), guards against zooming endlessly into empty void, and decelerates smoothly into `getPrecisionMinFocusDist` (`applyPrecisionZoomCushion`).
- **Progressive Macro Recentering**: Zooming out on finite fractals (`0..4`) progressively recenters toward `getMacroOrigin(slicer)` (returning `[0, 0, 0]` for `View` Peel) via step-size-independent `computeRecenteredPullback`, clearance-guarded by `evalClearance64`.
- **1:1 Depth-Locked Pan**: Translates in the camera plane locked to picked depth and passes every delta through Lipschitz-damped `applyClearanceCushion` so panning glides around nearby ribs rather than slamming into solid rock.

### Unified 4-Regime Auto-Orbit (`resolveOrbitSession`)
When starting a drag in **Inspect** mode, `resolveOrbitSession` chooses one of four coherent regimes:
1. **`turntable` (Macro Exterior)**: Bump-free sculpture orbit using `effectiveDist = min(D, cRelLen)` and angular alignment weight `wAlign`.
2. **`surface` (Close Exterior)**: Hole-safe surface pivot clamped by 4-ray `±0.14` / `±0.22` framing rings and a `2.2 * D` canyon depth cap so gaps never sling the pivot into deep space.
3. **`cavity` (Room-Scale Interior)**: Zoom-persistent clearance-bounded orbit across `[160 * D, volCap]` bounds with an 8-octant enclosure fallback, pinning `pivotDist = alphaOpen * min(0.75 * dVis, 0.85 * rRoom)` and applying $C^1$ `slideOrbitStepWithinClearance` wall-glide + near-clip bisection for smooth 360° room inspection.
4. **`look` (Tight Crevice / `Alt+Drag` / Fly Mode)**: Stationary 360° camera rotation around the eye.

All regimes use FOV/parallax-normalized `computeOrbitSensitivity` (`G_target = 1.45` mouse / `1.85` touch), singularity-free `rotateCameraHorizonStabilized`, React `<StrictMode>`-safe `ownViewsRef` session tracking, cached per-gesture `ViewportBounds` (zero per-move `getBoundingClientRect()` layout flushes), and `handleTouchCancel` + `blur`/`visibilitychange` stuck-gesture recovery.

### Inspect vs. Fly Mode & Push-Through Flight
- **Inspect Mode (Default)**: Studio `focalLength = 1.5` (`INSPECT_FOCAL_LENGTH`); double-click/double-tap (`computeDiveTarget(..., allowPhase = false)`, `maxSteps: 288`) dives radially with `0°` roll drift while staying safely outside surfaces; right rail shows `+` (`computeZoomInTarget`), ticked `scale-readout` + `Max`, `−` (`computeSurfaceTarget`), pure-camera `Fit` (`computeFitEscapeTarget`), and muted `Fly`.
  - **`computeZoomInTarget` Uniform Visual Stepping**: Casts a `288`-step center ray (never halving/capping `hit.dist` on exhausted rays) and advances along a uniform visual-magnification divisor ladder (`[3.2, 2.2, 1.6, 1.25]` of `targetDist`) with monotonic `focusDist = max(pMinD, min(lCand, D * 0.92))` and a fold-safe clearance floor (`max(1e-4 * DNext, min(0.004 * min(lCand, DNext), curClear * 0.4))`). When the center pixel shoots through a hole/corridor (Menger Sponge, Sierpinski, Julia gaps), a tight 4-ray cross (`±0.16`, `maxSteps: 160`) locks onto surrounding walls, while facing away into empty outer space returns `null` via an approach-only clearance check (`candClear < curClear * 0.98 || candClear <= 0.25 * DNext`).
- **Fly Mode (`M` or `fly-mode-btn`, `Esc` exits)**:
  - Smoothly widens `uniformParameters.x` via `getCameraFocalLength` (`0.90` landscape / `0.70` portrait mobile), synchronized across WGSL `pixelScale` / `focalOctaves`, 1:1 drag sensitivity, `screenToRay`, and wallpaper export.
  - Short-circuits canvas drag to a **zero-ray static `look`** session (negated `dx/dy` direct-manipulation 360° Free-Look, skipping end-of-drag `refreshInteriorFromView` when `position`/`focusDist` didn't change).
  - Swaps `+`/`−` in-place to symmetric tap/hold **`Fwd` (`▲`)** / **`Back` (`▼`)** thrusters (`computeFlyStep`, `0.18 * D` tap / `0.55 * D/s` continuous RAF glide) with automatic tight-crevice slowdown, open-space cruise speed ramp, and push-through across unsliced crusts, thin world-sliced ribs, and live `View` Peel cuts. Continuous hold ticks pass `{ skipInsideResolve: isRepeat || slicer.enabled, curInsideHint }` to avoid 60Hz interior-resolve churn and refresh interior state once on release.
  - `W`/`S` (`↑`/`↓`) fly anytime, `A`/`D` (`←`/`→`) call `computeStrafeStep`, `Q`/`E` call `computeRollStep` (`+Z` local barrel roll), and `Fit` (`F`/`0`) re-frames cleanly without ever silently toggling Slicer.

---

## 2. Hardware Tiering & DPR Budgeting (`gpuTier.ts`, `dpr.ts`)

`detectGpuTier(renderer)` classifies the active WebGPU context from initialized `backend.adapter` / `device` limits, features, `adapterInfo`, and navigator hints with **zero** extra `navigator.gpu.requestAdapter()` calls:

| Tier | Classification Criteria | Int Target | Slice Budget | Default Samples (`f32` / `df64`) | Max Tiles `K` | Accum Format | `allowInteractiveF32Fallback` | Base DPR Budget (Int / Set) |
| :--- | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :--- |
| **`mobile-low`** | `isFallbackAdapter`, compat (`!core-features-and-limits`) + touch or `maxBufferSize < 256 MiB`, or touch with `<= 4` cores / `<= 4 GB` | `33.3 ms` (30 FPS) | `22 ms` | `6` / `2` | `32` | `HalfFloatType` | `true` | `0.65M` (`1.25×`) / `1.4M` (`1.75×`), floor `0.5×` |
| **`mobile-high`** | Default tier (flagship mobile GPUs, 6-core integrated Macs, Safari WebKit without `core-features-and-limits` at `>= 8192` tex) | `33.3 ms` (30 FPS) | `24 ms` | `10` / `2` | `32` | `HalfFloatType` | `true` | `1.1M` (`1.5×`) / `2.2M` (`2.25×`), floor `0.5×` |
| **`desktop-high`** | `!hasTouch && !isTrueCompat && !isFallback && cores >= 8` + `>= 1 GiB` adapter buffer (or `>= 256 MiB` + `>= 8 GB` RAM when `backend.adapter` omitted) | `22.2 ms` (45 FPS) | `28 ms` | `16` / `4` | `16` | `FloatType` if `float32-filterable`, else `HalfFloatType` | `false` | `1.4M` (`1.5×`) / `2.5M` (`2.25×`), floor `0.5×` |

### Deep-Zoom `df64` DPR Budgeting (`src/utils/dpr.ts`)
Keep `App.tsx` importing `getDprBounds` / `getDeepZoomDprBudget` directly from [`src/utils/dpr.ts`](../src/utils/dpr.ts) (never `FractalCanvas.tsx`, preserving `App.test.tsx`'s canvas mock):
- `minLargeViewportInteractiveDpr` is gated on **physical** pixels (`cssPixels * dpr² >= 750_000`) so high-DPI phones can step below `1.0×` interactively.
- `getDeepZoomDprBudget(tier)` applies tighter `df64` pixel budgets:
  - **Interactive**: `320k` (`mobile-low`) / `420k` (`mobile-high`) / `750k` (`desktop-high`), with DPR floor **`0.25×`** on mobile tiers (`0.35×` desktop) and `maxInteractiveDpr` forwarded from `App.tsx` into `usePerformanceAdaptation`.
  - **Settled Retina**: `600k` / `650k` / `1.5M`, capped at **`1.25×`** on mobile tiers and **`1.5×`** on desktop.
- Even when `forceInteractiveF32` is active, `FractalCanvas.tsx` keeps `rawMode === 1` for DPR budgeting so resolution never spikes when the valve toggles.

---

## 3. Closed-Loop Adaptive Performance Controller (`usePerformanceAdaptation.ts`)

### Interactive Mode: Tier 0 + 4-Tier Cascade + Sticky `forceInteractiveF32` Valve
- **Warmup & Spike Guards**: Anchors rate-limiting on interaction start (`>= 3` sample warmup before shedding) and ignores isolated `> 350 ms` compositor stalls via a 2-frame severe-stall TDR counter.
- **Shedding Order (Strictly Non-Destructive)**:
  - **Tier 0**: 1-step bonus-epsilon release on heavy lag (`multiplier > 1.35`).
  - **Tier 1 (`interactiveResolutionScale` → DPR)**: Snaps quantized `0.25×` DPR boundaries and carries real `(prevDpr / nextDpr)²` pixel-ratio spillover directly into Tier 2. Recovery requires 60Hz-achievable headroom (`max(targetFrameTime * recoveryHeadroomRatio, 0.0185)`), upward `0.05` hysteresis, and exponential `dprStepUpHoldUntil` backoff (`2s → 4s → 8s`) preserved across short release gaps.
  - **Tier 2 (`interactiveSteps`)**: Down to per-fractal `minInteractiveSteps` (`72` on Apollonian, `64` on Menger, `56` on Julia/Mandelbox, `52` on Mandelbulb, `48` on Sierpinski).
  - **Tier 3 (`interactiveEpsilon`)**: Pixel-bounded up to `maxInteractiveEpsilon` (`0.0006` Julia, `0.00085` Apollonian, `0.0009` Menger, `0.0011` Mandelbulb/Sierpinski/Mandelbox).
  - **Tier 4 (Emergency `interactiveIterations`)**: Down to `minInteractiveIterations` (Julia `64..104`, Mandelbox `>= 18` with default `26`, Sierpinski `>= 10` with default `14`, Mandelbulb/Menger/Apollonian `>= 8`).
- **Sticky `forceInteractiveF32` Deep-Zoom Valve**:
  - Available when `tier.allowInteractiveF32Fallback && isDeepZoom && zoom < MAX_F32_FALLBACK_ZOOM (10000)`.
  - Triggers after 2 severe `> 350 ms` stalls or when Tiers 1–4 are exhausted with `smoothedDelta > 45 ms`.
  - Stays active across `meta.isMoving` camera smoothing tails and sets a **15-second `f32StickyUntil` window** so consecutive drags at the same deep-zoom location pre-engage `f32` immediately without hitting another `df64` hitch. Resets cleanly on idle settle, `>= 10,000×`, `resetKnobs()`, or full reverse recovery.
- **Reverse Recovery**: Recovers strictly in reverse order (`Iterations → Epsilon → Steps → DPR`) once sustained headroom returns.

### Settled Mode (`'settled-slice'` Progressive Controller)
1. **Tier-Deterministic Single-Shot Target Selection**: `selectSettledTargetOnce` picks `(settledEpsilon, settledIterations, settledSteps, settledResolutionScale = 1.0)` **once** on settle entry strictly from `tierId` (`mobile-low`: `defaultSettled*`; `mobile-high`: midpoint iters + `minSettledEpsilon`; `desktop-high`: `maxSettledIterations` + `minSettledEpsilon`) — completely independent of interactive exploration/DRS history and with zero mid-accumulation iteration-ramp restarts.
2. **Per-Fractal Tile Memory & Sample 0 Pre-Seeding**:
   - Remembers `lastSettledTileCount` per fractal across settles (gently halving on fast `< 0.45 * sliceBudgetMs` completion; cleared on fractal switch, resize, or `resetKnobs()`).
   - Pre-seeds Sample 0 at `K >= 4` on `mobile-low`, prior interactive pressure (DRS/steps/eps/iters shedding), or `mobile-high` heavy `f32` fractals (`1, 2, 3, 4, 5`).
   - Pre-seeds `df64` Slice 0 at `K >= 8 / 16 / 32` (`K = 32` on Julia `df64` or `>= 10^5×`).
3. **Scissor Tile Splitting Before Quality Shedding**:
   - Splits horizontal scissor bands `K ∈ {1, 2, 4, 8, 16, 32}` (up to `tier.maxTileCount`, upgrading exact-multiple `K` mid-sample via `tileIndex * ratio`) whenever `sliceMs > 1.25 * T_slice`.
   - Only sheds `settledResolutionScale` / `settledSteps` / settled quality when `atMaxTileCount && multiplier > 2.5 && (isEarlySampleZero || isEarlyAtMaxTiles || delta > 0.6) && smoothedDelta > severeSliceFloorSec` (`severeSliceFloorSec = max(0.16, 5 * T_slice)`, also gating `< 3`-sample cold warmup on `delta <= severeSliceFloorSec`), capping `df64` step-shedding base at `180` and anchoring lag floors to fixed `config` bounds (`minSettledIterations`, `defaultSettledEpsilon`/`defaultInteractiveEpsilon`, `interactiveSteps`) instead of mutable drag-history state.
4. **Overrides & Completion Lock**:
   - `DebugPanel.tsx` uses `readOnly={isInteracting}` with deferred `Enter`/`Blur` numeric commit (`Escape` cancels) and wires `Auto` to `resetKnobs()`. Manual edits set `manualSettledOverride` until the next interaction or `resetKnobs()`.
   - Once `meta.completedAccumulation && settleTimeRef.current >= 1.0 && !effectiveInteracting && !isMoving`, `App.tsx` sets `isSettledQualityLocked = true` → **0 idle RAF ticks, 0 GPU submits**.

---

## 4. Direct `WebGPURenderer` Ping-Pong Loop & Lifecycle (`FractalCanvas.tsx`, `fractalPipeline.ts`)

Shared uniform/material builders live in [`src/utils/fractalPipeline.ts`](../src/utils/fractalPipeline.ts) (`createFractalUniforms`, `buildFractalColorNode`, `createAccumMaterial`, `createBlitMaterial`, `createAccumRtOptions`, `createPlaceholderTex`, `halton`) and are shared identically by `FractalCanvas.tsx` and `screenshot.ts`.

### Initialization, Pre-Warm & Lazy `FMA` Swap
- Initializes `WebGPURenderer` with `depth: false`, sets `outputColorSpace = THREE.SRGBColorSpace` and `toneMapping = THREE.ACESFilmicToneMapping`, stops Three.js internal `_animation` RAF, and rejects WebGL fallback backends.
- Prefers `renderer.setDrawingBufferSize?.(w, h, dpr)` (falling back to `setPixelRatio`/`setSize`), separating `ResizeObserver`/`resize`/`matchMedia` listener registration (`[isReady]`) from DPR sync via `isDprSettledRef`.
- Pre-warms `interactiveF32` & `blit` against `_getFrameBufferTarget()` and `accumF32` (`rt0`, `depth = false`, `NoToneMapping`, `LinearSRGBColorSpace`) via `compileAsync`.
- Runs `probeHardwareFmaKernel(device)` at init (`onDf64KernelChange`) and lazily swaps `df64` interactive/accum materials to `getRenderFractalDf64(true)` when `'fma'` is verified. Defers `df64` background `compileAsync` (on a scratch `Mesh`/`Scene` with synchronous state restore) until approaching precision switch (`zoom >= 200`, `|origin|/focusDist >= 200`, or `zoom <= 8000`) or `2.5 s` settled lock.

### Camera Glide & Orbit Smoothing
- **Coupled Collinear Zoom Glide**: When `|logScaleDiff| > 1.5e-4`, couples translation directly to focal scale (`posAlpha = clamp((nextFocusDist - curFocusDist) / (targetFocusDist - curFocusDist), 0, 1)`, ULP floor `posUlpFloor = maxOriginAbs * 1e-14`, faster `-28` pull-back for `> 8.0`).
- **Chasles Circular-Arc Orbit**: For pure orbits (`logScaleDiff <= 1.5e-4 && rotDiff > 1e-4`), interpolates along the exact rigid-body circular arc around the inferred pivot (`P = 0.5*(cur + target) + (0.5 / tan(halfAngle)) * (u × dp_perp)`), using `-22` active-drag tracking (`interactionType === 1 || 2`) and `-12` settled glide tracking.
- **Jump & Cross-Fractal Guards**: `cameraJumpId` / `lastHandledJumpIdRef` protects deep-pocket jumps (`Undo`/`#v=`/`debugBridge.setView`), cross-fractal macro switches reset cleanly to `f32`, and `wasSettledPassRef` resets `lastFrameTimeRef` across settled → interactive transitions.

### Zero-Flash Ping-Pong Accumulation & Safe Disposal
- **Ping-Pong `accumRT[0..1]`**: `HalfFloatType` (or `FloatType` on `desktop-high` + `float32-filterable`), `LinearSRGBColorSpace`, `NearestFilter`, `ClampToEdgeWrapping`, `depthBuffer: false`, `NoBlending`, calling `initRenderTarget` on create/resize (`physW/physH` floored, `K_eff = min(K, physH)`).
- **Single-Call TSL Node**: Uses `select()` around `historyTexNode` and `sampleWeight` so TSL `ConditionalNode` never duplicates the raymarching function body.
- **Atomic Resize & Zero Blankout**: `flushPendingCanvasResize` defers `interactive → settled` swapchain resize until Sample 0's final slice blits (keeping the live interactive frame onscreen), while executing `screenDirty`/re-interaction resizes synchronously with `renderFrame` in the same JS turn. Cold `screenDirty` repaints allow `interactiveF32` preview only when `zoomVal < 2000 && maxAbsOriginOverFocusDist < 2000`.
- **Queue Pacing & Time Cap**: Awaits `device.queue.onSubmittedWorkDone()` per settled slice (`0` queue backlog), wraps `setRenderTarget`/`setScissorTest`/`autoClear` in `try/finally`, and on tiled runs (`K >= 2`) caps additional Halton samples once projected `estTotalMs + estPerSampleMs` exceeds the settle time budget (`4000 ms` desktop / `3000 ms` mobile).
- **Recovery & Teardown**: Mounts `<canvas key={retryCount} className="... touch-none">` (`MAX_INIT_RETRIES = 3`, skipping retries when `!navigator?.gpu`), fires `onAccumulationInvalidated` on real `physW/physH` resize while locked, and disposes `accumRT[0..1]` (after resetting `historyTexNode`/`blitTexNode` to `placeholderTex`), materials, and placeholder texture **before** guarding `(renderer as any)._initialized !== false` for `renderer.dispose()`.

---

## 5. Tiled Native-Resolution Wallpaper Export (`src/utils/screenshot.ts`)

`takeWallpaperScreenshot` renders an independent, supersampled capture matched to the display's native physical screen size (`getWallpaperDimensions()`, capped at `3840 px` on the longest edge):
1. Validates finite `cameraPosition` and accepts canonical `(cameraPosition, focusDist)` (with legacy `zoom`/`offset` fallback) plus active `focalLength` (`getCameraFocalLength`), slicer/View Peel, and curated params.
2. Runs `probeHardwareFma(device)` in `df64` mode to match live hardware-`fma` vs lean `SPLIT` acceleration.
3. Accumulates **4 Halton linear-HDR samples** into `HalfFloatType` ping-pong `RenderTarget`s in `~400k` (`f32`) / `~80k` (`df64`) px horizontal scissor strips (with `onSubmittedWorkDone()` + `setTimeout(0)` yields + `device.lost` guards per sample).
4. Blits once via `textureLoad` onto `SRGBColorSpace` + `ACESFilmicToneMapping` and calls **`ctx.drawImage(renderCanvas, ...)` synchronously immediately after the final blit `renderer.render(...)`** — never insert an `await queue.onSubmittedWorkDone()` between the final blit and `drawImage`, or WebGPU will expire the swapchain texture to black.
5. Bicubic-downsamples to the target JPEG wallpaper and disposes targets/materials before checking `_initialized !== false` for `renderer.dispose()`.
