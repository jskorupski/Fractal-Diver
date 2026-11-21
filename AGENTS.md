# AGENTS.md — Fractal Diver Workspace Guide

This file defines repository conventions, architectural invariants, and verification workflows for **Fractal Diver**, a real-time 3D fractal explorer built with **WebGPU**, **Three.js Shading Language (TSL / WGSL)**, and **React 19**.

---

## 1. Tech Stack & Runtime Architecture

- **UI & State**: React 19 + TypeScript (`~5.8`) + Vite 8 + Tailwind CSS v4 (`@tailwindcss/vite`).
- **Rendering Engine**: `three/webgpu` (`WebGPURenderer` & `MeshBasicNodeMaterial`, with bare `three` aliased to `three/webgpu` in `vite.config.ts`) and `three/tsl` (`wgslFn`), driven directly by a demand-scheduled `requestAnimationFrame` fullscreen-quad loop in `FractalCanvas.tsx`.
- **Testing**: Vitest 4 (`happy-dom`, `@testing-library/react`, `@vitest/coverage-v8`), including an in-memory CPU WGSL-to-JS transpiler in `src/shaders/fractalEngine.test.ts`, plus Playwright (`@playwright/test` + `tsx`) headless Metal WebGPU visual & performance probing (`scripts/`).
- **Deployment**: Cloudflare Workers static SPA assets (`wrangler.jsonc`, `public/_headers`).

---

## 2. Repository Map

| Path | Responsibility |
| :--- | :--- |
| `src/App.tsx` | Top-level `<main data-testid="app-container">` shell, per-fractal view state (`fractalViews`), zoom-LOD iteration boosts (`maxZoomIterBoost`), `getDprBounds` viewport DPR bounds fed into `usePerformanceAdaptation`, `handleFrameTime` pulse, `settleTimeRef` transition, `isSettledQualityLocked` idle sleep lock, wallpaper trigger, debug overrides (`overrideKnobs`), and `window.__FRACTAL_DIVER_DEBUG__` automation bridge. |
| `src/shaders/fractalEngine.ts` | Pure WGSL raymarcher (`renderFractal`), 6 fractal Distance Estimators (`get*Data`), dispatcher + CSG half-space slicer (`getFractalData`), 4-tap tetrahedral normals, hybrid AO, studio lighting, ACES tonemapping, zoom-normalized fog. |
| `src/shaders/fractalEngine.test.ts` | Pratt-parser WGSL-to-JS CPU transpiler (`compileWGSLModule`) and unit tests executing live `(renderFractal as any).functionNode.code`. |
| `src/constants/fractals.ts` | `FRACTAL_NAMES` and `FRACTAL_CONFIGS` (`"0"`..`"5"`): initial camera views, adaptive iteration, step (`minInteractiveSteps`, `interactiveSteps`, `settledSteps`), and epsilon (`maxInteractiveEpsilon` capped at `0.0015–0.002`) bounds, sensitivity multipliers, shader parameters, slicer defaults. |
| `src/utils/dpr.ts` | Pure DPR and pixel-budget helpers (`getDprBounds`, `calculateTargetDpr`) plus budget/DPR constants; kept separate from `FractalCanvas.tsx` (which re-exports them) so `App.tsx` can import `getDprBounds` without breaking `App.test.tsx`'s `FractalCanvas` mock. |
| `src/components/FractalCanvas.tsx` | Direct `WebGPURenderer` fullscreen quad (`OrthographicCamera` + `PlaneGeometry(2, 2)`) demand `requestAnimationFrame` loop; re-exports DPR helpers from `src/utils/dpr.ts`; applies 4-tier `0.25x`-quantized DPR (up to `1.5x` interactive / `2.25x` settled on high-DPI mobile, `0.75x` interactive floor on large `>= 750k` CSS-pixel viewports), `SRGBColorSpace` + `ACESFilmicToneMapping`, `_animation.stop()` + `0`-RAF idle lock, `<StrictMode>` `initChainRef` serialization, `device.lost` recovery, `ResizeObserver` on `containerRef`, exponential camera damping (`1 - exp(-12 * delta)`), and physical-pixel TSL uniform binding. |
| `src/components/ui/select.tsx` | Lightweight zero-dependency accessible `combobox` / portal `listbox` component (`Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`) with viewport-aware flip/clamping, keyboard navigation, and Space keyup guard. |
| `src/hooks/usePerformanceAdaptation.ts` | Asymmetric EMA frame-time controller (30 FPS interactive / 5 FPS settled, 15% deadband, 15 Hz React throttle) implementing the strict 4-tier non-destructive cascade (DPR scale -> `interactiveSteps` -> `interactiveEpsilon` -> emergency `interactiveIterations`), reverse-order recovery, and `overrideKnobs`. |
| `src/hooks/useFractalInteraction.ts` | Mouse, wheel, and touch handlers: orbit drag, right-click & `Shift`+drag pan, 2-finger pinch/pan disambiguation, logarithmic zoom deceleration (`getZoomDamping`), deep-zoom rotation scaling (`getRotationScale`). |
| `src/utils/screenshot.ts` | Offscreen `WebGPURenderer` wallpaper capture: 2x supersampling on DPR < 2, capped at `3840px` (4K), `SRGBColorSpace` + `ACESFilmicToneMapping`, bicubic 2D canvas downsample to JPEG. |
| `src/components/ParameterControls.tsx` | Dynamic sliders for `param1`/`param2`/`param3` and primary/accent color pickers. |
| `src/components/SlicerControls.tsx` | X/Y/Z axis selector and offset slider (`[-2, 2]`) for CSG half-space slicing. |
| `src/components/DebugPanel.tsx` | 2 Hz telemetry overlay (`FPS`, live `DPR`, `Settle`, frame spinner) and settled-mode overrides for epsilon, iterations, and steps (routed via `usePerformanceAdaptation.overrideKnobs`). |
| `src/components/FractalSelector.tsx` | Fractal dropdown selector and Reset View button. |
| `src/components/InteractionInstructions.tsx` | Fade-on-drag `<header>` landmark (`<h1>Fractal Diver</h1>`) and HUD control hints. |
| `src/seo.test.ts` | Validates `index.html` SEO/OG/Twitter/JSON-LD/`<noscript>`/GA4 tags, PWA manifest, robots/sitemap/`_headers`/`sw.js`, MIT license parity, SVG/ICO/PNG/JPEG headers & size limits, banned bloat packages, fresh `dist/` JS (`< 1150 KiB`) / CSS (`< 35 KiB`) bundle budgets, and `REPO-PORTABILITY-01`. |
| `src/harness.test.ts` | Unit tests for Playwright harness helpers (`parseViewportSpec`, `checkDistFreshness`, `expandSceneSpec`). |
| `src/utils/pwa.ts` & `src/utils/pwa.test.ts` | Silent production SW registration (`/sw.js`, `updateViaCache: 'none'`), dev/LAN (`:3000`, `:3443`) SW/cache purge, and `>= 5 min` hidden idle-wake reload without update toast UI. |
| `public/sw.js` & `src/sw.test.ts` | Offline Service Worker (3s Network-First HTML nav + Cache-First hashed `/assets/*`, redirect-flag strip, `:3000`/`:3443` bypass) + `pwaAutoVersionPlugin` (`vite.config.ts`) SHA-256 stamp tests. |
| `scripts/lib/agent-harness.ts` | Headless Chrome Metal WebGPU Playwright harness (`vite preview` lifecycle, `dist/` freshness check, `__name` string init shim, settled-frame waiter, DOM/landmark geometry audit, `verifyPwaOfflineReadiness` offline reload check). |
| `scripts/ui-probe.ts` | CLI visual probe (`npm run probe:ui` / `npm run probe:catalog`) supporting `catalog`, `fractal-<id>`, `select-open`, `--view-json`, `--panels`, WebGPU blackout detection, offline SW reload check, `probe-contact-sheet.png`, and `probe-report.json`. |
| `scripts/perf-probe.ts` | CLI WebGPU performance & bundle probe (`npm run probe:perf`) measuring `dist/` raw/gzip/Brotli byte sizes, cold settle latency, hardware `GPUCanvasContext`/`GPUQueue`/RAF idle lock (`0` idle GPU submits & `0` idle RAF ticks), interactive 60-frame orbit+zoom p50/p95 FPS, and `--baseline` regression checks. |
| `scripts/generate-icons.ts` | Extracts compact SVG diamond icons (`< 45 KB`) from `scripts/assets/logo.svg`, rasterizes PNGs + multi-res `favicon.ico`, composes `public/og-image.jpg` (`1200x630`, `< 300 KB`) from `scripts/assets/og-hero-source.jpg` (or optional `--capture-live-og` WebGPU render). |
| `index.html` & `public/` | Canonical URL, Open Graph, Twitter `summary_large_image`, `WebApplication` JSON-LD, `manifest.webmanifest`, `robots.txt`, `sitemap.xml`, `_headers`, favicons, launcher icons, and `og-image.jpg`. |

---

## 3. Critical Engineering Invariants (Do Not Regress)

1. **Pure No-Clip Camera & Near Window**: Keep `rayOrigin = uniformRotation * vec3<f32>(0.0, 0.0, -5.0) + uniformOffset` with **zero** geometry-avoidance camera pushback (which causes inward/outward pistoning while orbiting). Near-lens geometry clips cleanly via `totalDist = 0.40` and pass-through within `totalDist < 0.55` when `uniformSlicerEnabled < 0.5`.
2. **Hollow-Shell Interior Marching & Interior `safeR` Floor**: When `uniformSlicerEnabled < 0.5`, march using `abs(signedDist)` with secant zero-crossing refinement (`prevSigned * signedDist < 0.0 && abs(prevSigned) < 0.2 * uniformZoom`). Signed polynomial DEs (`getMandelbulbData`, `getJuliaData`) must clamp interior radius via `select(radius, max(0.25, radius), radius < 1.0)` — **never** `max(1.0001, radius)`, which yields `~0.00004` positive steps inside the fractal, triggering 800-step GPU stalls and blackouts.
3. **Exterior Bounding-Sphere Guard**: Hubbard-Douady DEs (`0.5 * r * log(r) / dz`) grow as $O(r \ln r)$ when early bailout (`radius > 4.0`) exits on iteration `0` (`derivative = 1.0`). Always clamp far exterior distances (`min(rawDist, pLen - 1.2)` for Mandelbulb `pLen > 1.35`; `min(rawDist, pLen - 1.8)` for Julia `pLen > 2.0`) so zoomed-out rays (`zoom < 0.6`) never overshoot the front surface into the interior.
4. **No Fixed Spherical Raymarch Escape**: Never add a fixed-radius escape like `dot(relPoint, relPoint) > C`. Apollonian (`type 5`) is an infinite periodic lattice in $\mathbb{R}^3$ and Mandelbox (`type 4`, `scale = 2.0`) spans `[-6, 6]^3` (corner radius `~10.4`). Escape only via zoom-scaled far distance: `totalDist > mix(50.0, 100.0, uniformSettleTime) * max(1.0, uniformZoom)`.
5. **`f32` Derivative Overflow & Iteration Ceiling**: Power loops (`getMandelbulbData`, `getJuliaData`) must break on `derivative > 1e15`, and `src/App.tsx` must keep Mandelbulb's zoom LOD boost capped (`maxZoomIterBoost = fractalType === 0 ? 6 : 16`) so $8^k$ derivatives stay within single-precision `f32` limits.
6. **Uniform Parameter Packing**: `uniformParameters` is `(qualityOffset, param1, param2, param3)`. In WGSL, `params.x` = `qualityOffset`, `params.y` = `param1`, `params.z` = `param2`, `params.w` = `param3`.
7. **WGSL `select` Order & CPU Test Transpiler**: WGSL `select(falseVal, trueVal, cond)` takes the **false** branch first. `src/shaders/fractalEngine.test.ts` transpiles and runs `(renderFractal as any).functionNode.code` directly on CPU; any new WGSL intrinsics or syntax (e.g., `floor`, `cross`, multi-char swizzles) must be added to `compileWGSLModule` in `src/shaders/fractalEngine.test.ts`.
8. **Direct `WebGPURenderer` Loop, Adaptive 4-Tier DPR, Slow Frames & Shader HMR**: In `src/components/FractalCanvas.tsx` and `src/utils/dpr.ts`:
   - Measure `containerRef.current` via both `window` resize and `ResizeObserver`, and call `renderer.setSize(width, height, false)` (keeping CSS responsive sizing intact) plus `scheduleFrame()` afterward because `setSize` clears the WebGPU swapchain even when `isSettledQualityLocked === true`.
   - Stop Three.js's internal 60Hz `_animation` RAF loop right after `renderer.init()` resolves and update `_nodes?.nodeFrame?.update?.()` explicitly inside `tickFrame` so settled idle locks achieve `0` GPU submits and `0` main-thread RAF ticks. Serialize re-initialization across React `<StrictMode>` remounts with `initChainRef`, and ignore `device.lost` when `info?.reason === 'destroyed'`.
   - Compute DPR via `getDprBounds` / `calculateTargetDpr` (`src/utils/dpr.ts`, re-exported by `FractalCanvas.tsx`), scaling by `interactiveResolutionScale` / `settledResolutionScale` quantized to `0.25x` steps (up to `1.5x` within `1.1M` px interactive / `2.25x` within `2.2M` px after `150ms` idle settle on high-DPI mobile, and down to a `0.75x` interactive floor on large `>= 750k` CSS-pixel tablet/desktop viewports), and bind `uniformResolution` in physical pixels (`width * nextDpr, height * nextDpr`).
   - Keep `src/App.tsx` importing `getDprBounds` from `src/utils/dpr.ts` (never `FractalCanvas.tsx`) so `App.test.tsx`'s `FractalCanvas` mock does not break.
   - Trigger invalidations via explicit render-affecting primitive props (never `[props]` object identity, and never wake when `isSettledQualityLocked` transitions `false -> true`), report consecutive frame deltas with `Math.min(rawDelta, 1.0)` (never drop `delta >= 0.5s`), and reset `lastFrameTimeRef.current = null` when stopping idle so wake frames start at nominal `1/60s`.
   - Keep `[uniforms, renderFractal]` in the `MeshBasicNodeMaterial` `useMemo` dependencies for HMR shader recompilation.
   - Smooth transitions across fractal switches, view resets, and momentum tails: `App.tsx` activates `isTransitioning` (`activeInteracting = isInteracting || isDragging || isTransitioning`) and holds `settleTimeRef.current = 0` while `isMoving` is true, while `FractalCanvas.tsx` damps zoom logarithmically (`exp(lerp(log(cur), log(target), alpha))`) and forces `uniformInteracting = 1.0` / `uniformSettleTime = 0.0` whenever `isInteracting || isStillSmoothing`.
9. **Wallpaper Tone Mapping Parity**: Both live `FractalCanvas.tsx` and standalone offscreen `WebGPURenderer` instances (such as `src/utils/screenshot.ts`) **must** explicitly set `renderer.outputColorSpace = THREE.SRGBColorSpace` and `renderer.toneMapping = THREE.ACESFilmicToneMapping`.
10. **4-Tier Non-Destructive Adaptive Performance Cascade**: Under 30 FPS (`33.3ms`) interactive lag, `usePerformanceAdaptation.ts` must shed load strictly in order: (1) `interactiveResolutionScale` -> DPR (`0.25x` steps), (2) grazing-ray `interactiveSteps` (`[config.minInteractiveSteps, config.interactiveSteps]`), (3) pixel-bounded `interactiveEpsilon` (`maxInteractiveEpsilon` capped at `0.0015–0.002` to prevent melted-clay tendril bloat), and (4) `interactiveIterations` **only** as an emergency floor after Tiers 1–3 are exhausted (otherwise locked at `defaultInteractiveIterations` + zoom-LOD boost). Fast interactive frames must recover strictly in reverse order (`interactiveIterations -> defaultInteractiveIterations` -> `interactiveEpsilon -> defaultInteractiveEpsilon` -> `interactiveSteps -> config.interactiveSteps` -> `interactiveResolutionScale -> 1.0`, applying sub-pixel `minInteractiveEpsilon` polish only once Tiers 1–2 are back at full defaults). In 5 FPS (`200ms`) settled mode, reset `settledResolutionScale = 1.0` on input release and under severe lag (`multiplier > 2.5`) shed `settledResolutionScale` toward `minSettledScale` before backing off `settledEpsilon`/`settledIterations` toward the interactive floor.
11. **SEO, PWA Offline Support & Repo Portability (`REPO-PORTABILITY-01`)**: Keep `<main data-testid="app-container">`, `<header>` + single `<h1>`, canonical/OG/Twitter/JSON-LD tags and GA4 snippet in `index.html` (without `viewport-fit=cover`), `window.__FRACTAL_DIVER_DEBUG__` functional in `src/App.tsx`, `favicon.svg` & `icon-maskable.svg` `< 45 KB`, maskable artwork inside W3C `80%` safe zone, and `og-image.jpg` (`1200x630`) `< 300 KB`. Preserve `pwaAutoVersionPlugin` (`vite.config.ts`) SHA-256 stamping into `dist/sw.js`, `Cache-Control: no-cache, no-store, must-revalidate` on `/`, `/index.html`, and `/sw.js` plus `/cdn-cgi/*` + cross-origin SW pass-through so GA4 and Cloudflare Web/Worker Analytics stay uncached and unblocked (`public/_headers`, `public/sw.js`), `:3000`/`:3443` dev-server SW bypass, and native browser install affordances only (no in-app install button or update toast UI). Never commit machine-local filesystem or user home paths into tracked repository files (enforced by `src/seo.test.ts`).

---

## 4. Workspace & Scratch Directory Boundary (Zero External Reads)

- **Auto-Approved Scope Only**: All `read_file`, `write_file`, `edit_file`, `list_dir`, `grep_search`, and `find_by_name` calls — and every temporary script, screenshot, Chrome profile, or report the agent inspects — **must** stay strictly inside either the repository workspace root or `<appDataDir>/brain/<conversation-id>/` (using `<appDataDir>/brain/<conversation-id>/scratch/` for temporary scripts/outputs, `<appDataDir>/brain/<conversation-id>/` for user-facing artifacts, or workspace-local gitignored `test-results/`).
- **Never Stage or Read in `/tmp`, `/private/tmp`, `/var/tmp`, or `/var/folders`**: Even though child processes in `run_command` can touch OS temp directories, native file tools (`read_file`, `list_dir`, `grep_search`, `find_by_name`) require manual user approval outside the workspace and `<appDataDir>/brain/<conversation-id>/`. Never write temporary files to `/tmp` or `/var/tmp`, and never call `read_file` on `/tmp`, `/private/tmp`, `/var/tmp`, or `/var/folders`.
- **Route `os.tmpdir()` CLIs (`modern-web-guidance`, etc.) into `scratch/`**: CLIs such as `npx -y modern-web-guidance@latest retrieve "<id>"` write `> 9.5 KB` overflow files to Node's `os.tmpdir()` (`$TMPDIR` -> `/var/folders/.../T/` on macOS). Ensure `<appDataDir>/brain/<conversation-id>/scratch` exists first (`mkdir -p` in sandbox) and pass `TMPDIR=<appDataDir>/brain/<conversation-id>/scratch` (using the literal path, no `$VAR` shell expansion or `env` wrapper) when invoking any CLI that writes temp output for `read_file`, so overflow files land directly inside `scratch/` with zero external read prompts.
- **Self-Contained Repository — Never Read Sibling Projects (`ShredBlocks` / `krista-game`, etc.)**: Fractal Diver's Playwright WebGPU visual/perf harness (`scripts/`), icon/OG generator (`scripts/generate-icons.ts`), SEO/bundle suite (`src/seo.test.ts`), and silent offline PWA (`public/sw.js`, `src/utils/pwa.ts`, `vite.config.ts`) are 100% self-contained here. Never read, list, grep, or copy from sibling repositories (such as `ShredBlocks` / `krista-game` or `personal-site`) — even when mentioned conversationally for contrast — unless the user explicitly asks to inspect or modify that external directory in the current turn.

---

## 5. Development & Verification Commands

- `npm run lint` — TypeScript check (`tsc --noEmit`).
- `npm test` — Run all Vitest unit and WGSL CPU shader tests (`vitest run`).
- `npx vitest run --coverage` — Run unit tests with V8 coverage report.
- `npm run dev` — Start local Vite dev server (`0.0.0.0:3000`; note WebGPU requires `localhost` or HTTPS).
- `npm run build` / `npm run preview` / `npm run deploy` — Production bundle and Cloudflare Workers SPA deployment.
- `npm run probe:ui -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/ui-probe` — Run headless Chrome Metal WebGPU visual probe, blackout check, contact sheet, & layout audit against fresh `dist/` (requires `npm run build` first; omitting `--out-dir` defaults to gitignored `test-results/ui-probe`).
- `npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe` — Probe default views of all registered fractals (`catalog`) on desktop against fresh `dist/`.
- `npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json [--baseline <file>]` — Measure `dist/` JS/CSS bundle byte totals, 0-RAF idle sleep, interactive orbit+zoom frame-time p50/p95 & FPS, and optional baseline comparison against fresh `dist/` (omitting `--out` defaults to gitignored `test-results/perf-probe/perf-report.json`).
- `npm run generate:icons -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons` — Regenerate favicons, PWA icons, and `public/og-image.jpg` (from `scripts/assets/og-hero-source.jpg`, or pass `--capture-live-og` against fresh `dist/`; omitting `--out-dir` defaults to gitignored `test-results/icons`).

---

## 6. Architecture Docs & Specialized Workspace Skills

- **System Architecture & Math Overview**: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- **Workspace Skills** (under `.agents/skills/`, loaded on demand):
  - `wgsl-fractal-authoring` — Adding/editing WGSL fractal DEs, raymarching, lighting, CSG slicing, CPU WGSL transpiler tests, and `probe-raymarch.mjs`.
  - `adaptive-performance-and-camera` — Tuning EMA adaptation, direct `WebGPURenderer` demand loop, deep-zoom camera physics, and 4K wallpaper capture.
  - `lan-webgpu-preview-and-deploy` — Ephemeral HTTPS LAN preview for WebGPU on external laptops/mobile devices, pre-release checks, and Cloudflare Workers deploy.
  - `visual-probe-and-icons` — Driving `window.__FRACTAL_DIVER_DEBUG__`, running `npm run probe:ui` multi-viewport WebGPU captures, and regenerating `public/` icons & `og-image.jpg` via `npm run generate:icons`.
