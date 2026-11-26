# AGENTS.md — Fractal Diver Workspace Guide

Compact operating guide for **Fractal Diver**, a real-time 3D fractal explorer built with **WebGPU**, **Three.js Shading Language (TSL / WGSL)**, and **React 19**.

> **Load-On-Demand Design**: Keep this file concise so it never truncates. Read the specialized docs and skills in §2 before making deep changes to shaders, camera physics, adaptation, visual probes, or deployment.

---

## 1. Tech Stack

- **UI & State**: React 19 + TypeScript (`~5.8`) + Vite 8 + Tailwind CSS v4 (`@tailwindcss/vite`).
- **Rendering**: `three/webgpu` (`WebGPURenderer`, `MeshBasicNodeMaterial`, `RenderTarget`, bare `three` aliased to `three/webgpu` in `vite.config.ts`) + `three/tsl` (`wgslFn`, `textureLoad`, `screenCoordinate`, `select`), driven by a demand-scheduled `requestAnimationFrame` fullscreen-quad loop with ping-pong progressive accumulation.
- **Testing**: Vitest 4 (`happy-dom`, `@testing-library/react`, `@vitest/coverage-v8`), CPU WGSL-to-JS transpiler (`f32Mode` + compacted-shader execution) in `src/shaders/fractalEngine.test.ts`, plus Playwright headless Chrome Metal WebGPU visual & perf probes (`scripts/`).
- **Deployment**: Cloudflare Workers static SPA assets (`wrangler.jsonc`, `public/_headers`).

---

## 2. Documentation & Skill Routing

Load the matching reference before editing a subsystem:

| Task Area | Read First (Docs) | Load Skill (`.agents/skills/`) |
| :--- | :--- | :--- |
| System topology, fractal catalog, HUD, PWA, build pipeline | [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | — |
| WGSL raymarching, `f32`/`df64`/`tf` precision, `FMA` vs Lean `SPLIT`, LOD, DE clamps, `wgslCompactPlugin` | [`docs/SHADER_MATH.md`](./docs/SHADER_MATH.md) | `wgsl-fractal-authoring` |
| Camera physics (`cpuFractalDE`), Inspect vs Fly, hardware tiering, DPR, EMA adaptation, ping-pong `WebGPURenderer`, wallpaper export | [`docs/CAMERA_AND_PERFORMANCE.md`](./docs/CAMERA_AND_PERFORMANCE.md) | `adaptive-performance-and-camera` |
| Headless WebGPU UI/catalog probes, layout audits, SVG/ICO/PNG icons, `og-image.jpg` | [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | `visual-probe-and-icons` |
| Ephemeral HTTPS LAN preview (mobile/external WebGPU), pre-release verification, Cloudflare deploy | — | `lan-webgpu-preview-and-deploy` |

---

## 3. Repository Map

| Path | Responsibility |
| :--- | :--- |
| `src/App.tsx` | Top-level `<main data-testid="app-container" data-panel-open>` shell: canonical `CameraState64` + legacy sync, adaptive `--fd-accent` tokens, Inspect vs Fly mode (`M`/`Esc`), dual-zone Studio Dock + vernier Camera Rail + Utility Bar, keyboard shortcuts, `#v=` URL hash sharing, PWA reload hooks, telemetry/override wiring, and `window.__FRACTAL_DIVER_DEBUG__`. |
| `src/shaders/fractalEngine.ts` | Dual-regime `f32` / `df64` (runtime-verified hardware `FMA` or lean 4/3-barrier `SPLIT`) / `72-bit tf` WGSL raymarchers (`renderFractal`, `renderFractalF32`, `renderFractalDf64`, lazy `getRenderFractalDf64(useFma)`), continuous `coneOctaves` LOD, local Lipschitz stepping, closest-approach grazing fallback, deterministic near-lens clip, World/View Peel slicer, 4-tap normals, hit-polarity 1-tap IGN AO, and linear HDR output. |
| `src/shaders/fractalEngine.test.ts` | Pratt-parser WGSL-to-JS CPU transpiler (`compileWGSLModule`, `f32Mode`) + `wgslCompactPlugin()` compacted execution audit across all 4 shaders. |
| `src/constants/fractals.ts` | Single source of truth for `FRACTAL_NAMES`, `FRACTAL_CONFIGS` (`"0"`..`"5"`), curated 3-knob `FRACTAL_PARAM_SPECS`, `FRACTAL_PARAM_BOUNDS`, and `clampFractalParams`. |
| `src/utils/cpuFractalDE.ts` | Canonical `float64` 6-DoF camera math (`5e-13 .. 50000`), 3-limb splitting, `[1800, 2400]` precision hysteresis, `Math.fround`-synced `evalFractalDE64`/`probeRay64`, unified 4-regime orbit (`resolveOrbitSession`), `computeFlyStep`/`computeStrafeStep`/`computeRollStep`/`computeDiveTarget`/`computeFitEscapeTarget`, and Lipschitz clearance cushioning. |
| `src/utils/viewHistory.ts` | Bounded `24`-entry deduped Undo/Redo camera history, `formatScaleReadout`, `cameraNeedsGlide`, and `#v=` base64url view serializer/validator (`slicer.axis` `0..3`). |
| `src/utils/gpuTier.ts` | Zero-extra-adapter `detectGpuTier(renderer)` (`mobile-low`, `mobile-high`, `desktop-high`) + `WeakMap`-cached 1-thread compute self-test `probeHardwareFmaKernel(device)` verifying RNE/RTZ `fma` & lean `SPLIT` exactness (`2500 ms` timeout). |
| `src/utils/dpr.ts` | Pure DPR & deep-zoom `df64` pixel-budget helpers (`getDprBounds`, `calculateTargetDpr`, `getDeepZoomDprBudget`), kept separate from `FractalCanvas.tsx` for clean `App.test.tsx` mocking. |
| `src/utils/fractalPipeline.ts` | Shared TSL uniform factory, color/accum/blit node materials, RT options, placeholder texture, and `halton` sequence shared by `FractalCanvas.tsx` and `screenshot.ts`. |
| `src/components/FractalCanvas.tsx` | Direct `depth: false` `WebGPURenderer` demand RAF loop, ping-pong `accumRT[0..1]`, scissor tiling (`K ∈ {1..32}`), coupled collinear zoom glide + Chasles arc orbit, zero-flash `flushPendingCanvasResize`, lazy `FMA` swap, `0`-RAF idle lock, and `device.lost` recovery (`MAX_INIT_RETRIES = 3`). |
| `src/hooks/usePerformanceAdaptation.ts` | Asymmetric EMA controller: Tier 0 + 4-tier interactive cascade (`DPR → Steps → Epsilon → Iterations`), sticky `forceInteractiveF32` valve (`< 10000×`), `'settled-slice'` `K` tile splitting + per-fractal tile memory, `manualSettledOverride`, and `resetKnobs()`. |
| `src/hooks/useFractalInteraction.ts` | Mouse, wheel, and touch handlers powered by `probeRay64`: pointer-centered Powers-of-Ten zoom, 1:1 pan with clearance cushion, unified 4-regime orbit, zero-ray Fly 360° Look, dive/surface/two-finger-tap gestures, and `touchcancel`/`blur` recovery. |
| `src/utils/screenshot.ts` | Offscreen `WebGPURenderer` tiled native-resolution JPEG wallpaper capture (`<= 3840px`, 4 Halton linear-HDR samples, synchronous post-blit `drawImage` readback). |
| `src/components/*.tsx` & `src/utils/theme.ts` | Copperplate Folio HUD: `InteractionInstructions` (Title Lockup A), `FractalSelector` + live geometric `FractalSpecimen` SVGs, `ParameterControls`, `SlicerControls` (`X/Y/Z/View`), `DebugPanel` (`FMA`/`SPLIT` + `F32`/`DF64`/`TF72` + overrides), `HelpDialog` (`<dialog closedby="any">`), `AnchorReticle`, and zero-dependency `Icons`. |
| `public/sw.js` & `src/utils/pwa.ts` | Silent offline Service Worker (`pwaAutoVersionPlugin` SHA-256 stamp, strict shell precache abort, `fractal-diver-*` cache pruning, `:3000`/`:3443` bypass) + `sessionStorage` view-preserving idle-wake reload hooks. |
| `src/seo.test.ts` & `src/harness.test.ts` | Enforces SEO/OG/Twitter/JSON-LD/GA4/manifest/icons, MIT license parity, banned bloat packages, fresh `dist/` bundle sanity ceilings (`~1200 KiB` JS guidance), blur-free live HUD guardrails, harness helpers, and `REPO-PORTABILITY-01`. |
| `scripts/` | Playwright Metal WebGPU harness (`lib/agent-harness.ts`), visual/catalog probe (`ui-probe.ts`), perf/bundle/DF64-smoke probe (`perf-probe.ts`), and SVG/ICO/PNG/OG card generator (`generate-icons.ts`). |

---

## 4. Non-Negotiable Engineering Guardrails

1. **Backtick-Only WGSL & Full-Line Comments (`wgslCompactPlugin`)**: Keep every WGSL fragment in `src/shaders/fractalEngine.ts` inside backtick template literals (never single/double quotes), keep `renderFractal` first, use **only** full-line `//` comments inside WGSL templates (never trailing inline `//` after WGSL code), and remember WGSL `select(falseVal, trueVal, cond)` is false-first.
2. **Dual-Regime `FMA` vs Lean `SPLIT` Safety**: Never assume hardware `fma()` is single-rounded — Adreno 750 Vulkan double-rounds `fma(a, b, -p)`. Default to lean 4/3-barrier `SPLIT` (`renderFractalDf64`) and activate 2-op `FMA` (`getRenderFractalDf64(true)`) only after `probeHardwareFmaKernel(device)` passes. Never alter `.fd-accent-pill` text (`F32`/`DF64`/`TF72`) — keep kernel diagnostics in `df64-kernel-badge`.
3. **Zero Pushback & Exact CPU↔GPU Parity**: Never add geometry-avoidance camera pushback. Keep `totalDist = 0.25`, unsliced `minHitDist = 0.38`, `Math.fround`-quantized params/slicer, `View` Peel (`axis === 3`), `focalLength` (`uniformParameters.x`), and `getItersPerOctave` aligned across WGSL and `cpuFractalDE.ts`. Slicer is strictly user-controlled (navigation never silently toggles it).
4. **Single-Pass Linear HDR & Sync Wallpaper Readback**: Emit linear HDR (`rawColor * 1.35`, clamp `4.0`) from WGSL; run offscreen `writeRT` passes in `NoToneMapping` + `LinearSRGBColorSpace`; blit once via `textureLoad` onto `ACESFilmicToneMapping` + `SRGBColorSpace` (no `renderOutput`). In `screenshot.ts`, call `ctx.drawImage(renderCanvas, ...)` **synchronously** immediately after the final blit (no post-blit `await`).
5. **Direct `WebGPURenderer`, DPR Separation & 0-Idle Lock**: Keep `App.tsx` importing DPR helpers from `src/utils/dpr.ts` (never `FractalCanvas.tsx`). Stop Three.js `_animation` RAF, reject WebGL fallback, dispose `accumRT`/materials/placeholder before guarding `_initialized !== false` for `renderer.dispose()`, and preserve `0` idle RAF ticks / `0` idle GPU submits once settled.
6. **Live HUD Compositor Hygiene & Bundle Sizing**: Never put `backdrop-filter` on always-visible HUD docks/bars/rails/panels (reserved strictly for `dialog::backdrop`, and never write bare `backdrop-filter` in `src/**/*.test.ts` so Tailwind v4 does not emit unused CSS). Treat `~1,200 KiB` JS as a soft sizing guideline (`1,500 KiB` JS / `48 KiB` CSS sanity ceiling in `src/seo.test.ts`).
7. **SEO, PWA & `REPO-PORTABILITY-01`**: Preserve `<main data-testid="app-container">`, `<header>` + single `<h1>`, `window.__FRACTAL_DIVER_DEBUG__`, canonical/OG/Twitter/JSON-LD/GA4 tags (no `viewport-fit=cover`), `favicon.svg`/`icon-maskable.svg` `< 45 KB`, `og-image.jpg` (`1200×630`) `< 300 KB`, and **zero** machine-local filesystem/home paths in tracked files.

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
- `npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json [--baseline <file>]` — Bundle budgets, 0-idle GPU/RAF lock, drag-start latency, 60-frame orbit+zoom & Fly-hold FPS, and live `dist/` `DF64` smoke check.
- `npm run preview:compress -- <file-or-dir...> [--replace]` — Pass-through check & progressive JPEG compression for any preview image exceeding `1.4 MB` (keeps smaller PNGs untouched).
- `npm run generate:icons -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/icons` — Regenerate favicons, PWA icons, and `public/og-image.jpg` (optional `--capture-live-og`).
