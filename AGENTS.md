# AGENTS.md — Fractal Diver Workspace Guide

Compact operating guide for **Fractal Diver**, a real-time 3D fractal explorer built with **WebGPU**, **Three.js Shading Language (TSL / WGSL)**, and **React 19**.

> **Load-On-Demand Design**: Keep this file concise so it never truncates. Read the specialized docs and skills in §2 before making deep changes to shaders, camera physics, adaptation, visual probes, or deployment.

---

## 1. Tech Stack

- **UI & State**: React 19 + TypeScript (`~5.8`) + Vite 8 + Tailwind CSS v4 (`@tailwindcss/vite`, scoped via `source("../src")` / `@source not "../src/**/*.test.*"`).
- **Rendering**: `three/webgpu` (`WebGPURenderer` `0.187+`, `NodeMaterial`, `RenderTarget`, bare `three` aliased to `three/webgpu` in `vite.config.ts`) + `three/tsl` (`wgslFn`, `textureLoad`, `screenCoordinate`, `sharedUniformGroup`, `acesFilmicToneMapping`, `workingToColorSpace`), driven by a demand-scheduled `requestAnimationFrame` fullscreen-triangle loop (`setDrawRange(0, 3)`) with ping-pong progressive accumulation.
- **Testing**: Vitest 5 (`happy-dom`, `@testing-library/react`, `@vitest/coverage-v8`), CPU WGSL-to-JS transpiler (`f32Mode` + compacted-shader execution) in `src/shaders/fractalEngine.test.ts`, plus Playwright headless Chrome Metal WebGPU visual & perf probes (`scripts/`).
- **Deployment**: Cloudflare Workers static SPA assets (`wrangler.jsonc`, `public/_headers`).

---

## 2. Documentation & Skill Routing

`AGENTS.md` and `.agents/` hold compact agent-ready technical specs and workflows; `README.md` and `docs/*.md` are narrative guides for readers and contributors (keep them in sync when user-facing features or high-level design concepts change).

| Task Area | Read First (Agent Spec) | Load Skill (`.agents/skills/`) |
| :--- | :--- | :--- |
| System topology, fractal catalog, HUD, PWA, build pipeline | [`.agents/references/architecture-spec.md`](./.agents/references/architecture-spec.md) | — |
| WGSL raymarching, `f32`/`df64`/`tf` precision, `FMA` vs Lean `SPLIT`, LOD, DE clamps, `wgslCompactPlugin` | [`.agents/references/shader-math-spec.md`](./.agents/references/shader-math-spec.md) | `wgsl-fractal-authoring` |
| Camera physics (`cpuFractalDE`), Inspect vs Fly, hardware tiering, DPR, EMA adaptation, ping-pong `WebGPURenderer`, wallpaper export | [`.agents/references/camera-and-perf-spec.md`](./.agents/references/camera-and-perf-spec.md) | `adaptive-performance-and-camera` |
| Headless WebGPU UI/catalog probes, layout audits, SVG/ICO/PNG icons, `og-image.jpg` | [`.agents/references/architecture-spec.md`](./.agents/references/architecture-spec.md) | `visual-probe-and-icons` |
| Ephemeral HTTPS LAN preview (mobile/external WebGPU), pre-release verification, Cloudflare deploy | — | `lan-webgpu-preview-and-deploy` |

---

## 3. Repository Map

| Path | Responsibility |
| :--- | :--- |
| `src/fractals/catalog.ts` | Single-source, framework-free `FractalDefinition` registry (`FRACTAL_DEFINITIONS` `0..5`): metadata, SVG specimen layers, parameter specs/defaults, capabilities (`finite`, `deepZoomRegime`, `usesTripleFloatOrigin`, orbit topology), and perf/march profiles. Zero `three`/`react` imports. |
| `src/renderConfig/types.ts` | Pure typed `RenderConfig` schema (`lighting`, `material`, `atmosphere`, `flags`), `DEFAULT_RENDER_CONFIG`, bounds clamping, and sparse diff helpers. |
| `src/constants/fractals.ts` & `src/utils/theme.ts` | Derived compatibility views (`FRACTAL_NAMES`, `FRACTAL_CONFIGS`, `FRACTAL_PARAM_SPECS`, `FRACTAL_VISUAL_META`, `resolveAdaptiveTheme`) backed by `src/fractals/catalog.ts`. |
| `src/shaders/` | Composable WGSL architecture: `math/` (`shared`, `f32`, `df64` FMA/SPLIT, `tf72`), `core/` (`slicer`, `shading`, `raymarcher`, `dispatch`), per-fractal `fractals/<slug>.ts` modules, pure-TS `assemble.ts` (megakernel + `fractalId` per-fractal specialization, dead-helper pruning, exact stepper specialization, finite-domain bounding-sphere skip `0..4`, zero `three/tsl`), and thin `fractalEngine.ts` (`wgslFn` wrappers, `getRenderFractalF32ForType`, lazy `getRenderFractalDf64`/`ForType`, packed `RenderConfig` uniforms). |
| `src/shaders/fractalEngine.test.ts` | Pratt-parser WGSL-to-JS CPU transpiler (`compileWGSLModule`, `f32Mode`) + recursive `wgslCompactPlugin()` compacted execution audit across all 4 shaders and `src/shaders/**` modules. |
| `src/math/`, `src/fractals/cpu/`, `src/camera/` | Acyclic pure-TS `float64` library (`src/utils/cpuFractalDE.ts` re-export barrel): `math/precision.ts` (3-limb split, `[1800, 2400]` hysteresis), `fractals/cpu/*` (`prepareFractalDE64` precomputation + scalar clearance evaluators + `slicerInvert`), `camera/state.ts` (`WeakMap` `readCameraState` cache), `camera/slicer.ts` (`withSlicerInvert`, `slicerInvert`-aware plane/peel ray-skip), `camera/raymarch.ts` (`probeRay64` with `focalOctaves`), `camera/clearance.ts`, `camera/orbit.ts` (4-regime + `isInsideOnly` fast-path + `SlideOrbitCache` + `focalLength` rings), `camera/cavity.ts`, and `camera/navigation.ts` (guarded `hitFwd` on backward macro Fly, inverted Apollonian Fit, View Peel `computeStepInsideTarget`). |
| `src/interaction/` & `src/hooks/useFractalInteraction.ts` | Framework-free `kinematics.ts` (zoom, pan, sticky exterior orbit w/ `slicerInvert` invalidation & `idealPosition` wall-glide recovery, cached `deCand`, ray projection) + `gestureMachine.ts` (mouse/wheel/touch state machines, deadzone-free pinch lock, `32px` line-mode & `ctrlKey` trackpad pinch scaling) wrapped in a StrictMode-pure React DOM binding (pre-throttled touch handling, `deltaMode === 2` wheel rect check, `touchcancel`/`blur` recovery). |
| `src/utils/viewHistory.ts` | Bounded `24`-entry deduped Undo/Redo history, `formatScaleReadout`, `cameraNeedsGlide`, and V2-only (`v: 2`) sparse `#v=` base64url view serializer/decoder (silently drops legacy/unknown hash formats). |
| `src/engine/` & `src/components/FractalCanvas.tsx` | Framework-free WebGPU core (`fractalRenderSession.ts` w/ `MessageChannel` offscreen tile wake, `interactiveGpuProbeGen` resize probe invalidation & pointer-up static skip, `pipelineManager.ts` w/ lazy `df64` allocation & reused `1×1` warmup, `accumScheduler.ts`, `cameraSmoother.ts` scratch reuse, `viewportSizer.ts`, `performanceController.ts` w/ `gpuProbePending` + `dprDrainFrames` guards & 1-rung recovery, `threeWebGpuInterop.ts`) + thin `<FractalCanvas>` shell (`depth: false`, `0`-RAF idle lock, ordered disposal, `MAX_INIT_RETRIES = 3`). |
| `src/hooks/usePerformanceAdaptation.ts` | Thin React binding over `PerformanceController`: Tier 0 + 4-tier interactive cascade, sticky `forceInteractiveF32` (`< 10000×`), `'settled-slice'` `K` tile splitting, `manualSettledOverride`, and `resetKnobs()`. |
| `src/utils/gpuTier.ts` & `src/utils/dpr.ts` | Zero-extra-adapter `detectGpuTier(renderer)` (`0.375×` mobile interactive DPR floor) + `WeakMap`-cached concurrent `probeHardwareFmaKernel(device)` (`2500 ms` timeout), plus pure DPR leaf helpers (`dpr.ts`, kept isolated from `FractalCanvas.tsx` for `App.test.tsx`). |
| `src/utils/fractalPipeline.ts` & `src/utils/screenshot.ts` | Shared TSL 34-uniform factory (`sharedUniformGroup('fractal', 0, NodeUpdateType.RENDER)`) + zero-alloc `WeakMap`-cached `writeFractalUniforms` + `buildAccumSignature`, zero-attribute fullscreen-triangle `NodeMaterial`s (`accumMat` linear HDR, `interactiveMat`/`blitMat` inline ACES+sRGB, `mergeable = false` `textureLoad`), and dynamically imported offscreen `WebGPURenderer` tiled JPEG wallpaper capture (`<= 3840px`, 4 Halton samples, `MessageChannel` every-3-strip `df64` yield, `useFma` reuse, sync post-blit `drawImage`, awaited async `dispose()`). |
| `src/App.tsx`, `src/hooks/*`, `src/components/*`, `src/utils/debugBridge.ts` | ~600L composition shell over memoized hooks (`useViewPersistence`, `useFractalViews`, `useViewportDpr`, `useFrameTiming`, `useCameraNavigation`, `useGlobalShortcuts`, `useShareView`, `useWallpaperExport`, `useHudOverlays`, `useDebugBridge`) and memoized Copperplate Folio HUD (`UtilityBar`, `StudioDock` w/ `Form`/`Color`/`Light`/`Atmos` `.fd-seg` tabs, `Light` `Key`/`Fine` sub-toggle & `RefiningStatusChip`, `CameraRail`, `DockPanelShell`, `VernierSlider`, `FolioColorPicker` w/ cached `pointerdown` rect + resize invalidation, `color.ts`, `FractalSpecimen`, `SlicerControls` w/ invert, `React.lazy` `DebugPanel` & `HelpDialog`). |
| `public/sw.js` & `src/utils/pwa.ts` | Silent offline Service Worker (`pwaAutoVersionPlugin` SHA-256 stamp, `{ cache: 'default' }` for immutable `/assets/*` & `'no-cache'` for `/` and manifest, strict shell precache abort, `fractal-diver-*` pruning, `:3000`/`:3443` bypass) + `requestIdleCallback` SW registration & `sessionStorage` view-preserving idle-wake reload hooks. |
| `src/seo.test.ts` & `src/harness.test.ts` | Enforces SEO/OG/Twitter/JSON-LD/GA4/manifest/icons, MIT license parity, banned bloat packages, fresh `dist/` bundle sanity ceilings, blur-free live/compiled CSS guardrails, harness helpers, and `REPO-PORTABILITY-01`. |
| `scripts/` | Pure `lib/scene-spec.ts`, Playwright WebGPU harness (`lib/agent-harness.ts`), `ui-probe.ts`, `perf-probe.ts`, and `generate-icons.ts`. |

---

## 4. Non-Negotiable Engineering Guardrails

1. **Backtick-Only WGSL & Full-Line Comments (`wgslCompactPlugin`)**: Keep every WGSL fragment across `src/shaders/**/*.ts` inside backtick template literals (never single/double quotes), keep `renderFractal` first in `fractalEngine.ts`, use **only** full-line `//` comments inside WGSL templates (never trailing inline `//` after WGSL code), and remember WGSL `select(falseVal, trueVal, cond)` is false-first. `wgslCompactPlugin` auto-collects and compacts private WGSL symbols across all non-test `src/shaders/**/*.ts` modules.
2. **Dual-Regime `FMA` vs Lean `SPLIT` & Fast-Math Safety**: Never assume hardware `fma()` is single-rounded — Adreno 750 Vulkan double-rounds `fma(a, b, -p)`. Default to lean bitwise `SPLIT` (`renderFractalDf64`) and activate 2-op `FMA` (`getRenderFractalDf64(true)`) only after `probeHardwareFmaKernel(device)` passes; never alter `.fd-accent-pill` text (`F32`/`DF64`/`TF72`), keeping kernel diagnostics in `df64-kernel-badge`. Keep uniform-XOR `dfBarrier` guards intact across every `dfTwoSum*`/`dfQuickTwoSum*`/`dfTwoProd`/`dfTwoSqr` (`SPLIT` & `FMA`) tail, `tfMengerFoldCoord`, `hubbardDouadyDist`, `originLo + deltaFrac`, `dfExp`/`dfLog`/`dfAtan2` bitcast scaling & initial guesses, IEEE-754 bitcast `0x7f800000u` NaN/Inf escape checks, FTZ-safe sign checks, and log-domain bailout/cone clamps.
3. **Zero Pushback & Exact CPU↔GPU Parity**: Never add geometry-avoidance camera pushback. Keep `totalDist = 0.25`, unsliced `minHitDist = 0.38` (`0.0` sliced), `Math.fround`-quantized params/slicer, `View` Peel (`axis === 3`), `focalLength` (`uniformParameters.x`, with matching `focalOctaves` on CPU `probeRay64`/`evalClearance64`), every fractal's `df64IterCapWgsl` scaling on both `uniformLog2Zoom` and `effectiveSettle`, and `getItersPerOctave`/`getMaxCpuIters` aligned across `src/fractals/catalog.ts`, WGSL, and `src/fractals/cpu/*`. Slicer is strictly user-controlled (navigation never silently toggles it).
4. **Single-Pass Linear HDR + Inline ACES/sRGB & Sync Wallpaper Readback**: Emit linear HDR (`rawColor * exposure`, clamp `4.0`) from WGSL; configure `WebGPURenderer` in `NoToneMapping` + `LinearSRGBColorSpace` (`needsFrameBufferTarget = false`, eliminating Three.js's extra HDR target and `_renderOutput` pass); run `accumMat` to `writeRT` in linear HDR, and apply inline `acesFilmicToneMapping(rgb, 1.0)` → `workingToColorSpace(..., SRGBColorSpace)` directly inside `interactiveMat` and `blitMat` (`NodeMaterial`, fullscreen triangle). In `screenshot.ts`, call `ctx.drawImage(renderCanvas, ...)` **synchronously** immediately after the final blit (no post-blit `await`).
5. **Direct `WebGPURenderer`, `RenderTarget.scissorTest`, Async Dispose & 0-Idle Lock**: Keep `App.tsx` / `useViewportDpr.ts` importing DPR helpers strictly from `src/utils/dpr.ts` (never `FractalCanvas.tsx`). Stop Three.js `_animation` RAF and neutralize `_animation.start`, set `writeRT.scissorTest = K > 1` on offscreen `RenderTarget`s with full-rect cleanup, reject WebGL fallback, bind `placeholderTex` before disposing `accumRT` / awaiting `safeDisposeRenderer` (`pendingDisposePromise` / `initChain` + StrictMode `disposeEpoch` cancellation) / materials / `placeholderTex` in strict order, and preserve `0` idle RAF ticks / `0` idle GPU submits once settled.
6. **Live HUD Compositor Hygiene & Bundle Sizing**: Never put `backdrop-filter` or Tailwind `backdrop-blur-*` on always-visible HUD docks/bars/rails/panels or capture overlays (reserved strictly for `dialog::backdrop`, enforced in both `src/index.css` and fresh `dist/assets/*.css` by `src/seo.test.ts`, and never write bare hyphenated blur CSS properties in `src/**/*.test.ts`). Keep bundle well below the `1,500 KiB` JS / `48 KiB` CSS ceilings (`~1,200 KiB` JS guidance).
7. **SEO, PWA, V2-Only Hash & `REPO-PORTABILITY-01`**: Preserve `<main data-testid="app-container">`, `<header>` + single `<h1>`, `window.__FRACTAL_DIVER_DEBUG__`, V2-only (`v: 2`) `#v=` sharing (silently ignoring malformed/older formats), canonical/OG/Twitter/JSON-LD/GA4 tags (no `viewport-fit=cover`), `favicon.svg`/`icon-maskable.svg` `< 45 KB`, `og-image.jpg` (`1200×630`) `< 300 KB`, and **zero** machine-local filesystem/home paths in tracked files.

---

## 5. Workspace & Scratch Directory Boundary (Zero External Reads)

- **Auto-Approved Scope Only**: All `read_file`, `write_file`, `edit_file`, `list_dir`, `grep_search`, and `find_by_name` calls — and every temporary script, screenshot, Chrome profile, or report the agent inspects — **must** stay strictly inside either the repository workspace root or `<appDataDir>/brain/<conversation-id>/` (using `<appDataDir>/brain/<conversation-id>/scratch/` for temporary scripts/outputs, `<appDataDir>/brain/<conversation-id>/` for user-facing artifacts, or workspace-local gitignored `test-results/`).
- **Never Stage or Read in `/tmp`, `/private/tmp`, `/var/tmp`, or `/var/folders`**: Never write temporary files to `/tmp` or `/var/tmp`, and never call native file tools (`read_file`, `list_dir`, `grep_search`, `find_by_name`) on `/tmp`, `/private/tmp`, `/var/tmp`, or `/var/folders`.
- **Route `os.tmpdir()` CLIs into `scratch/`**: When invoking CLIs (such as `modern-web-guidance`) that write overflow files to `os.tmpdir()`, ensure `<appDataDir>/brain/<conversation-id>/scratch` exists first and pass literal `TMPDIR=<appDataDir>/brain/<conversation-id>/scratch` (no `$VAR` expansion or `env` wrapper).
- **Self-Contained Repository — Never Read Sibling Projects (`ShredBlocks` / `krista-game`, etc.)**: Fractal Diver's Playwright harness (`scripts/`), icon/OG generator (`scripts/generate-icons.ts`), SEO/bundle suite (`src/seo.test.ts`), and offline PWA (`public/sw.js`, `src/utils/pwa.ts`) are 100% self-contained. Never read, list, grep, or copy from sibling repositories (`ShredBlocks` / `krista-game`, `personal-site`, etc.) unless the user explicitly asks in the current turn.
- **Remote-Safe Preview Images (`<= 1.4 MB`)**: Antigravity Remote's upstream proxy enforces a `2 MiB` (`2,097,152`-byte) reassembly cap. `probe:ui` and `generate:icons` automatically keep preview PNGs `<= 1.4 MB` untouched and compress oversized previews/contact sheets to crisp `.jpg`. Whenever linking any ad-hoc scratch screenshot or contact sheet to the user, run `npm run preview:compress -- <path...>` first and link the returned remote-safe path.

---

## 6. Development & Verification Commands

- `npm run lint` — TypeScript check (`tsc --noEmit`).
- `npm test` / `npx vitest run --coverage` — Vitest unit, SEO, PWA, harness, and CPU WGSL tests.
- `node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs` — Fast CPU WGSL raymarch diagnostic across all 6 fractals.
- `npm run dev` — Local Vite dev server (`0.0.0.0:3000`; WebGPU requires `localhost` or HTTPS).
- `npm run build` / `npm run preview` / `npm run deploy` — Production bundle and Cloudflare Workers SPA deploy.
- `npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe` — Headless Metal WebGPU visual probe, blackout check, offline PWA check, & layout audit against fresh `dist/` (auto-compresses oversized previews `> 1.4 MB` to JPEG).
- `npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe` — Render all 6 fractals in one contact sheet against fresh `dist/`.
- `npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json [--baseline <file>]` — Bundle budgets, 0-idle GPU/RAF lock, drag-start latency, 60-frame orbit+zoom, Fly-hold FPS & mobile DPR sweet-spot recovery (`mobile:dpr-sweet-spot`), `df64-kernel-badge` + live `dist/` `DF64` smoke check, and 6-fractal WebGPU precision audit (`gpuPrecisionAudit` across `SPLIT`/`FMA` + transcendentals).
- `npm run preview:compress -- <file-or-dir...> [--replace]` — Pass-through check & progressive JPEG compression for any preview image exceeding `1.4 MB` (keeps smaller PNGs untouched).
- `npm run generate:icons -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons` — Regenerate favicons, PWA icons, and `public/og-image.jpg` (optional `--capture-live-og`).
