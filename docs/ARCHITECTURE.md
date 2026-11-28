# Fractal Diver — System Architecture

High-level architecture guide for **Fractal Diver**, a real-time 3D fractal explorer powered by **WebGPU**, **Three.js Shading Language (TSL / WGSL)**, and **React 19**.

### Deep-Dive Documentation Index
- **[docs/ENGINEERING_DEEP_DIVE.md](./ENGINEERING_DEEP_DIVE.md)** — Human-oriented companion guide covering the fractal mathematics, precision arithmetic, raymarching optimizations, and WebGPU tuning behind Fractal Diver.
- **[docs/SHADER_MATH.md](./SHADER_MATH.md)** — 3-limb eye splitting, dual-regime `f32`/`df64`/`72-bit tf` math, hoisted `zeroMask: u32`, runtime GPU `FMA` self-test vs lean 4/3-barrier `SPLIT`, hollow-shell raymarching, View Peel, continuous pixel-cone LOD, linear HDR, and `wgslCompactPlugin` rules.
- **[docs/CAMERA_AND_PERFORMANCE.md](./CAMERA_AND_PERFORMANCE.md)** — Canonical `CameraState64`, Powers-of-Ten zoom, unified 4-regime orbit, Inspect vs Fly wide-angle lens & 360° Free-Look, hardware tiering, DPR budgeting, 4-tier EMA + `forceInteractiveF32` controller, ping-pong `WebGPURenderer` lifecycle, and tiled wallpaper export.
- **[AGENTS.md](../AGENTS.md)** — Workspace map, non-negotiable guardrails, skill routing, and verification commands.

---

## 1. High-Level System Topology

```mermaid
flowchart TD
  UI["User Input & Copperplate Folio HUD\n(useFractalInteraction + src/interaction/*, CameraRail,\nStudioDock, ParameterControls Form/Light/Atmos, SlicerPanel, DebugPanel)"] --> App["src/App.tsx + Hooks\nuseFractalViews, useCameraNavigation, useViewPersistence (V2 #v=),\nGPU tier, FMA/SPLIT kernel, settled lock, debugBridge"]
  App -->|3-limb origin, focusDist, focalLength, params, slicer, renderConfig, K tiles| Canvas["src/components/FractalCanvas.tsx -> src/engine/fractalRenderSession.ts\nDirect WebGPURenderer (depth: false) + CameraSmoother + AccumScheduler\nping-pong accumRT + scissor tiling + single-pass ACES/sRGB blit"]
  Canvas -->|35 packed TSL uniforms + fullscreen quad| Shader["src/shaders/fractalEngine.ts <- src/shaders/assemble.ts\nModular math/core/fractals WGSL f32 / df64 (FMA or SPLIT) / tf72\ncontinuous coneOctaves + RenderConfig lighting/fog/AO/slicerInvert"]
  Canvas -->|"onFrameTime(delta, isMoving, meta)"| Pulse["useFrameTiming.ts handleFrameTime()\nFPS meter + settled-slice lock"]
  Pulse -->|EMA error & slice budget| Adapt["usePerformanceAdaptation.ts -> src/engine/performanceController.ts\n4-tier interactive + sticky forceInteractiveF32 + resetKnobs\nsettled-slice K tile split -> quality shedding"]
  Adapt -->|resScale, steps, eps, iters, K, f32Valve| App
  App -->|snapshot on click| Export["src/utils/screenshot.ts\nOffscreen WebGPURenderer <= 3840px\n4 Halton linear-HDR samples + sync ACES/sRGB readback"]
```

---

## 2. Fractal Catalog, `RenderConfig` & Parameter Mapping (`src/fractals/catalog.ts`, `src/renderConfig/types.ts`)

[`src/fractals/catalog.ts`](../src/fractals/catalog.ts) is the framework-free single source of truth for `FRACTAL_DEFINITIONS` (re-exported via [`src/constants/fractals.ts`](../src/constants/fractals.ts) and [`src/utils/theme.ts`](../src/utils/theme.ts)), unifying metadata, SVG specimen layers, bounded parameter domains, UI sliders, capabilities (`finite`, `deepZoomRegime`, `heavyF32PreSplit`, `df64TileFloor`, orbit shell traits), and `marchPolicy` — while [`src/renderConfig/types.ts`](../src/renderConfig/types.ts) provides typed `RenderConfig` defaults (`lighting`, `material`, `atmosphere`, `flags`) packed into GPU uniforms alongside `(focalLength, param1, param2, param3)` in `uniformParameters.(x, y, z, w)`:

| ID | Fractal | WGSL Functions (`F32` / `Df64`) | `param1` (`y`) | `param2` (`z`) | `param3` (`w`) | Default Zoom | Slicer Default | Int Steps (`min`–`default`) | `maxInteractiveEpsilon` | Settled Iters (`default`–`max`) |
| :-: | :--- | :--- | :--- | :--- | :--- | :-: | :-: | :-: | :-: | :--- |
| `0` | **Mandelbulb** | `getMandelbulbF32` / `Df64` | Power (`8.0`, `[1.5, 24.0]`) | 3D Tilt (`0.0`, `[-3.14, 3.14]`) | Julia Morph (`0.0`, `[-1.0, 1.0]`) | `1.2` | Off | `52–120` | `0.0011` | `10–22` |
| `1` | **Menger Sponge** | `getMengerSpongeF32` / `Tf` | Scale (`3.48`, `[3.0, 8.0]`) | Carve (`1.0`, `[0.0, 1.45]`) | Phase Shift (`0.0`, `[-0.5, 0.5]`) | `1.0` | Off | `64–120` | `0.0009` | `14–32` |
| `2` | **Julia Set** | `getJuliaF32` / `Df64` | C Depth (`0.1`, `[-0.45, 0.45]`) | C Real (`-0.8`, `[-0.9, 0.55]`) | C Imag (`0.156`, `[-0.5, 0.5]`) | `1.2` | On (Z=0) | `56–96` | `0.0006` | `120–168` |
| `3` | **Sierpinski** | `getSierpinskiF32` / `Df64` | Scale (`1.75`, `[1.25, 2.15]`) | Spiral Twist (`0.0`, `[-3.14, 3.14]`) | Apex Stretch (`1.0`, `[0.5, 1.35]`) | `1.0` | Off | `48–80` | `0.0011` | `20–48` |
| `4` | **Mandelbox** | `getMandelboxF32` / `Df64` | Scale (`2.0`, `[1.65, 3.8]`) | Min Radius (`0.135`, `[0.01, 1.1]`) | Fixed Radius (`1.0`, `[0.5, 1.65]`) | `0.15` | Off | `56–100` | `0.0011` | `36–80` |
| `5` | **Apollonian** | `getApollonianF32` / `Df64` | Scale (`1.0`, `[0.75, 1.85]`) | Lattice Twist (`0.0`, `[-1.0, 1.0]`) | Cell Shift (`0.0`, `[-1.0, 1.0]`) | `1.5` | On (Z=0) | `72–96` | `0.00085` | `14–48` |

Every parameter transformation is mirrored bit-for-bit across WGSL `f32`, WGSL `df64`/`72-bit tf`, and CPU `float64` (with `Math.fround` uniform quantization). See [docs/SHADER_MATH.md §4](./SHADER_MATH.md#4-continuous-pixel-cone-lod-derivative-rescaling--per-fractal-rules) for each fractal's exact formulas, bailouts, and clamps.

---

## 3. Copperplate Folio HUD, Navigation UX & Shareable State

- **Visual System (`src/index.css`, `src/utils/theme.ts`, `Icons.tsx`, `FractalSpecimen.tsx`)**:
  - Matte charcoal-ink vellum surfaces (`--fd-surface-dock` / `--fd-surface-panel`, strengthened on bright worlds like Apollonian) framed by sharp `2px–3px` double-hairline borders, pure-CSS corner registration brackets (`┌ ┐ └ ┘`), graduated ruler sliders with `45°`-rotated brass diamond thumbs, and Baskerville serif + Avenir Next humanist sans typography (monospace reserved strictly for numeric readouts, hex codes, telemetry, and `<kbd>` chips).
  - Zero-dependency inline SVG `<Icon />` paths (no `lucide-react`) and live palette-adaptive geometric `<FractalSpecimen />` SVG emblems across the dock trigger and `2×3` World Gallery (no static raster thumbnails).
  - **Title Lockup A (`InteractionInstructions.tsx`)**: Fixed brushed-brass octagram emblem always paired inline beside `<h1>Fractal <em>Diver</em></h1>`, over an adaptive world hairline and specimen caption (`01 · MANDELBULB`) with contextual `Peel` (`axis === 3`) / `Sliced` (`axis 0..2`) / `Lattice` / `Inside` / `Fly` states on a seamless corner scrim.
- **Dual-Zone Spatial Layout (`App.tsx`)**:
  - **Bottom Studio Dock**: `[ World Gallery ▾ | Undo | Redo | Slice | Sculpt ]` with `>= 44×44px` tap targets anchoring mutually-exclusive popovers (desktop), bottom sheets (mobile portrait), or right-edge drawers (mobile landscape).
  - **Right-Edge Vernier Camera Rail (`camera-rail`)**: Default **Inspect** mode (`+` / ticked `scale-readout` + `Max` / `−` / pure-camera `Fit` / calm `Fly` toggle) vs opt-in **Fly** mode (`M` or `fly-mode-btn`, `Esc` exit — brass-active `Fly`, swapping `+`/`−` in-place to tap/hold `▲ Fwd` / `▼ Back` thrusters, widening lens FOV, and switching drag to 360° Free-Look). Auto-hides on narrow/short viewports when a sheet opens (`<main data-panel-open="true">`).
  - **Top-Right Utility Bar**: Desktop `Share`, camera-only native-resolution Wallpaper button, `?` segmented `Mouse & Keys` / `Touch` `<dialog closedby="any">` Navigation Guide (`HelpDialog.tsx`), and `⋯` overflow (`Share View` on mobile, `Reset View`, `Engine Telemetry`, `Hide UI` `H`, GitHub link).
  - **Engine Telemetry (`DebugPanel.tsx`)**: Top-right popover / mobile bottom sheet polling at 2 Hz, showing FPS, frame ms, `FMA`/`SPLIT` kernel badge (`df64-kernel-badge`) beside unchanged `F32`/`DF64`/`TF72` `.fd-accent-pill`, DPR/Tiles/Tier/Buffer, Settle bar, and a 2-column `Interactive`/`Settled` deferred Enter/Blur override matrix (`Auto` → `resetKnobs()`).
- **Orthogonal Slicer, View Peel & Studio `RenderConfig` (`SlicerControls.tsx`, `ParameterControls.tsx`, `renderConfig/types.ts`)**: `X | Y | Z | View` (`axis 0..3`) plus Slicer `Invert` (`slicerInvert`) are strictly user-controlled — navigation never silently toggles Slicer. `ParameterPanel` hosts `.fd-seg` tabs (`Form` | `Light` | `Atmosphere`) over shared `DockPanelShell` and `VernierSlider` primitives with **Reset** (camera-preserving) and **Swap** colors: `Form` exposes 3 per-world sliders plus Primary/Accent wells; `Light` exposes `Key Intensity`, `Fill Intensity`, `Ambient`, `Specular`, `Spec Power`, `Rim Light`, and `Exposure`; `Atmosphere` exposes `Ambient Occlusion` toggle + `AO Strength`, `Distance Fog` toggle + `Fog Density` / `Fog Start`, and custom `Fog`/`Sky` color wells, while keeping mobile docks at 4 tap targets.
- **Compositor Performance Guardrails**: Live HUD docks, bars, rails, panels, and wallpaper overlays never use blur compositing (reserved strictly for `dialog::backdrop`, enforced in both `src/index.css` and fresh `dist/assets/*.css` by `src/seo.test.ts`). Fading fixed HUD wrappers use `contain: layout style` + `will-change: opacity`, and dragging sliders dissolves panel chrome around the active control.
- **Bounded History & V2 `#v=` Sharing (`viewHistory.ts`)**: `24`-entry deduped **Undo / Redo** camera stack (`⌘Z`/`⌘⇧Z`/`Backspace`/`Alt+←`/`→`) and V2-only (`v: 2`, sparse diff encoding) base64url `#v=` links (`MAX_VIEW_HASH_LENGTH = 2048`) keyed by fractal slug, preserving full 64-bit coordinates, clamped parameters, custom colors, `RenderConfig` overrides, and `slicer.axis` `0..3` with strict numeric/boolean/hex validation (`clampRenderConfig`, `HEX_COLOR_RE` `#rrggbb`-only) against malformed or malicious URLs while silently dropping unexpected/legacy hash formats.

---

## 4. Offline PWA & Build Pipeline

- **Production Bundle Sizing (`vite.config.ts`, `src/seo.test.ts`)**: Bare `three` aliases to `three/webgpu`; `/*#__PURE__*/` + `wgslCompactPlugin()` compact static backtick WGSL templates and tree-shake test-only entrypoints, targeting **~`1,200 KiB` JS** (soft sizing guideline, `1,500 KiB` sanity ceiling) and **`< 48 KiB` CSS**.
- **Silent Offline PWA (`public/sw.js`, `src/utils/pwa.ts`, `vite.config.ts`)**:
  - `pwaAutoVersionPlugin` stamps a SHA-256 build hash into `dist/sw.js`.
  - `public/sw.js` aborts installation if critical shell assets (`'/'`, `'/index.html'`, `/assets/*`) fail to precache, scopes `activate` cleanup strictly to `fractal-diver-*`, serves 3s Network-First HTML navigation + Cache-First hashed assets, and bypasses `:3000`/`:3443` dev servers plus `/cdn-cgi/*` & cross-origin traffic.
  - `src/utils/pwa.ts` registers silently with `updateViaCache: 'none'`, purges stale SW/caches on dev/LAN ports, and defers `>= 5 min` hidden idle-wake reloads during active wallpaper exports while preserving `(fractalType, view)` across reload via `sessionStorage` (`setPwaReloadHooks`).
- **Cloudflare Workers Static SPA (`wrangler.jsonc`, `public/_headers`)**: Serves `/`, `/index.html`, and `/sw.js` with `Cache-Control: no-cache, no-store, must-revalidate` and immutable caching on `/assets/*`.

---

## 5. Verification Architecture

- **Unit & Integration Tests (`npm test` / `npx vitest run --coverage`)**: Vitest 4 under `happy-dom` across `40` focused suites (`catalog`, `parity`, `renderConfig`, `precision`, `kinematics`, `gestureMachine`, `performanceController`, `cameraSmoother`, `viewportSizer`, `accumScheduler`, `fractalPipeline`, `gpuTier`, `dpr`, `theme`, `cpuFractalDE`, `viewHistory`, `debugBridge`, `useFractalInteraction`, `usePerformanceAdaptation`, `useShareView`, `useViewPersistence`, `FractalCanvas`, all HUD components, `screenshot`, `seo`, `pwa`, `sw`, `harness`, and `App` core/HUD/persistence).
- **Zero-Drift CPU & Compacted WGSL Verification (`src/shaders/fractalEngine.test.ts`)**: Transpiles live `(renderFractal as any).functionNode.code` in `f32Mode` (`compileWGSLModule`), verifies `df64`/`72-bit tf` precision & 3-way `f32`/`df64`/`float64` parity from `0.15×` to `10^12×`, enforces backtick-only WGSL literals, and executes all 4 `wgslCompactPlugin()` production shaders (`renderFractal`, `renderFractalF32`, `renderFractalDf64`, `renderFractalDf64Fma`).
- **Headless Chrome Metal WebGPU Probes (`scripts/`)**:
  - `npm run probe:ui` & `npm run probe:catalog` (`scripts/ui-probe.ts`, `scripts/lib/agent-harness.ts`): Drives `window.__FRACTAL_DIVER_DEBUG__` across desktop/mobile presets, classifies WebGPU/WGSL `console.warn` messages as fatal (`isWebGpuValidationWarning`), audits blackout pixels, layout geometry, contact sheets, and offline `#v=` PWA reloads.
  - `npm run probe:perf` (`scripts/perf-probe.ts`): Verifies `dist/` raw/gzip/Brotli bundle budgets, cold settle latency, `0` idle GPU submits / `0` idle RAF ticks, settled & mid-accumulation drag-start GPU latency, 60-frame orbit+zoom p50/p95 FPS, Fly-mode `▲` hold FPS/DPR stability, live production `dist/` `DF64` (`>= 2800×`) non-black & zero-warning rendering, and `--baseline` regression checks.
