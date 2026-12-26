# Fractal Diver — Architecture Spec (Agent Reference)

> Reader/contributor guide: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Dual-regime shader spec: [`shader-math-spec.md`](./shader-math-spec.md). Camera/perf spec: [`camera-and-perf-spec.md`](./camera-and-perf-spec.md).

## 1. System Topology

```mermaid
flowchart TD
  UI["Copperplate Folio HUD + useFractalInteraction -> src/interaction/*\nReact.memo panels, React.lazy Debug/Help, cached FolioColorPicker rect"] --> App["src/App.tsx + Memoized Hooks\nuseFractalViews, useCameraNavigation, useViewPersistence (V2 #v=), debugBridge"]
  App -->|3-limb origin, focusDist, focalLength, params, slicer, renderConfig, K| Canvas["src/components/FractalCanvas.tsx -> src/engine/fractalRenderSession.ts\nWebGPURenderer (depth: false), WeakMap caches, MessageChannel tiles, inline ACES/sRGB NodeMaterial"]
  Canvas -->|34 TSL sharedUniformGroup + fullscreen triangle| Shader["src/shaders/fractalEngine.ts <- src/shaders/assemble.ts\nPer-fractal specialization + dead-helper/stepper pruning + includeTestHelpers:false + wgslCompactPlugin"]
  Canvas -->|onFrameTime| Pulse["useFrameTiming.ts"]
  Pulse --> Adapt["usePerformanceAdaptation.ts -> src/engine/performanceController.ts\n4-tier interactive + gpuProbePending + forceInteractiveF32 + settled-slice K split"]
  Adapt --> App
  App -->|dynamic import + useFma| Export["src/utils/screenshot.ts\nOffscreen <= 3840px, 4 Halton linear-HDR + MessageChannel + sync drawImage"]
```

## 2. Single-Source Fractal Catalog & `RenderConfig`

- [`src/fractals/catalog.ts`](../../src/fractals/catalog.ts): `FRACTAL_DEFINITIONS` (`0..5`, zero `three`/`react` imports); derived compatibility views in [`src/constants/fractals.ts`](../../src/constants/fractals.ts) and [`src/utils/theme.ts`](../../src/utils/theme.ts).
- [`src/renderConfig/types.ts`](../../src/renderConfig/types.ts): `DEFAULT_RENDER_CONFIG`, `RENDER_CONFIG_BOUNDS`, `clampRenderConfig`, `diffRenderConfig`, packed into GPU uniforms alongside `(focalLength, param1, param2, param3)` in `uniformParameters.(x, y, z, w)`.

| ID | Fractal (`slug`) | WGSL Fns (`F32` / `Df64`) | `param1` (`y`) | `param2` (`z`) | `param3` (`w`) | Default Zoom / Slicer | Int Steps (`min`–`def`) | `maxInteractiveEpsilon` | Settled Iters (`def`–`max`) |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :-: | :-: | :-: |
| `0` | **Mandelbulb** (`mandelbulb`) | `getMandelbulbF32` / `Df64` | Power (`8.0`, `[1.5, 24.0]`) | 3D Tilt (`0.0`, `[-3.14, 3.14]`) | Julia Morph (`0.0`, `[-1.0, 1.0]`) | `1.2` / Off | `52–120` | `0.0011` | `10–22` |
| `1` | **Menger Sponge** (`menger`) | `getMengerSpongeF32` / `Tf` | Scale (`3.48`, `[3.0, 8.0]`) | Carve (`1.0`, `[0.0, 1.45]`) | Phase Shift (`0.0`, `[-0.5, 0.5]`) | `1.0` / Off | `64–120` | `0.0009` | `14–32` |
| `2` | **Julia Set** (`julia`) | `getJuliaF32` / `Df64` | C Depth (`0.1`, `[-0.45, 0.45]`) | C Real (`-0.8`, `[-0.9, 0.55]`) | C Imag (`0.156`, `[-0.5, 0.5]`) | `1.2` / On (Z=0) | `56–96` | `0.0006` | `120–168` |
| `3` | **Sierpinski** (`sierpinski`) | `getSierpinskiF32` / `Df64` | Scale (`1.75`, `[1.25, 2.15]`) | Spiral Twist (`0.0`, `[-3.14, 3.14]`) | Apex Stretch (`1.0`, `[0.5, 1.35]`) | `1.0` / Off | `48–80` | `0.0011` | `20–32` |
| `4` | **Mandelbox** (`mandelbox`) | `getMandelboxF32` / `Df64` | Scale (`2.0`, `[1.65, 3.8]`) | Min Radius (`0.135`, `[0.01, 1.1]`) | Fixed Radius (`1.0`, `[0.5, 1.65]`) | `0.15` / Off | `56–100` | `0.0011` | `36–80` |
| `5` | **Apollonian** (`apollonian`) | `getApollonianF32` / `Df64` | Scale (`1.0`, `[0.75, 1.85]`) | Lattice Twist (`0.0`, `[-1.0, 1.0]`) | Cell Shift (`0.0`, `[-1.0, 1.0]`) | `1.5` / On (Z=0) | `72–96` | `0.00085` | `14–48` |

## 3. HUD, Slicer & V2 `#v=` Invariants

- **Spatial Layout & Landmarks**: `<main data-testid="app-container">` (`data-panel-open="true"` hides mobile rail), `<header>` + single `<h1>` (`InteractionInstructions.tsx`, dynamic world/mode caption wrapped in `data-nosnippet`, contrast-strengthened scrim without `backdrop-filter`), accessible canvas summary `<p id="fractal-diver-description" className="sr-only">` linked via `<canvas aria-describedby>` (with HTML5 fallback text & `data-nosnippet` on WebGPU status/error overlays), bottom dock (`World Gallery ▾ | Undo | Redo | Slice | Sculpt` with `>= 44×44px` tap targets & `data-nosnippet`), transient `RefiningStatusChip.tsx` (`data-testid="refining-status-chip"`, compositor-only reticle + indeterminate `<progress>` driven by `onSettledRenderActiveChange` after `REFINING_SHOW_DELAY_MS = 250`, unmounted at idle/lock/drag), right `camera-rail` (`Inspect` `+`/`scale-readout`+`Max`/`−`/`Fit`/`Fly` ↔ `Fly` `▲ Fwd`/`▼ Back`/`Fit`/`Fly` active, compact mobile `8.5px` readout fitting `1.0×10¹²`, `data-nosnippet`), top-right utility bar (`Share` w/ deferred `replaceState` & query preservation, camera export, `?` `<dialog closedby="any">` `React.lazy` `HelpDialog.tsx` w/ non-truncating stacked mobile rows, `⋯` ARIA `menu` overflow w/ arrow/Home/End/Tab nav, `React.lazy` `DebugPanel.tsx` locked-pause telemetry + full world label + `df64-kernel-badge` + `Escape` close, `data-nosnippet`), `index.html` (`<= 160`-char SERP meta/social descriptions, `WebApplication` + `WebSite` JSON-LD).
- **Studio Panels**: Memoized `SlicerControls.tsx` (`X | Y | Z | View` `axis 0..3`, strictly user-controlled) + `ParameterControls.tsx` (`.fd-sculpt-panel`: left-docked on desktop `>= 1024px` to keep the center fractal unobstructed, centered 0-scroll dock on mobile/tablet/landscape; WAI-ARIA `tablist`/`tabpanel` `.fd-seg` tabs `Form` | `Color` | `Light` | `Atmos` w/ roving `tabIndex` & Arrow/Home/End nav, `DockPanelShell`, `VernierSlider`, always-open `FolioColorPicker.tsx` w/ `pointerdown`-cached `svRectRef` + `resize`/`.fd-panel-scroll` invalidation + `src/utils/color.ts` in `Color` tab with `Prim`/`Swap`/`Acc`/`Fog`/`Sky` strip, 2D S×V + Hue range + 7 curated/default swatches + `#RRGGBB` input, `Key` | `Fine` sub-toggle inside `Light`, undoable camera-preserving `Reset` resetting `qualityOffset`, `AO` & `Distance Fog` switches inside `Atmos`; slider/color drags set `opacity-0` on surrounding chrome).
- **Compositor Hygiene**: Never apply `backdrop-filter` / `backdrop-blur-*` on always-visible HUD elements (reserved strictly for `dialog::backdrop`, enforced in `src/index.css` and fresh `dist/assets/*.css` by `src/seo.test.ts`); fading fixed wrappers keep `contain: layout style` + `will-change: opacity`.
- **History & V2 `#v=` URL**: `24`-entry deduped `viewHistory.ts` (`encodeViewHash` / `decodeViewHash`), V2-only (`v: 2`, `MAX_VIEW_HASH_LENGTH = 2048`), strict `#rrggbb` `HEX_COLOR_RE` + `clampRenderConfig` bounds/prototype-pollution validation; malformed or legacy hashes silently return `null`.

## 4. PWA, Build Sizing & Verification Suites

- **Bundle & Build (`vite.config.ts`, `wrangler.jsonc`, `public/_headers`)**: Bare `three` → `three/webgpu`; `wgslCompactPlugin()`, `/*#__PURE__*/`, `ErrorBoundary`-wrapped `<FractalCanvas>` + `React.lazy` `DebugPanel`/`HelpDialog`, and dynamic `import('../utils/screenshot')` (with stale-chunk recovery notice) keep JS `<= 1,500 KiB` (~`1,200 KiB` target) and CSS `< 48 KiB`. `pwaAutoVersionPlugin` stamps SHA-256 into `dist/sw.js`; `public/sw.js` fetches `/assets/*` with `{ cache: 'default' }` (`'no-cache'` for `/` & manifest), aborts on critical precache failure, restricts `'/'` cache writes to `text/html` on `/` or `/index.html`, blocks SPA `text/html`/MIME mismatches under `/assets/*`, prunes `fractal-diver-*`, and bypasses `:3000`/`:3443` & `/cdn-cgi/*`; `public/_headers` sets HSTS and 7-day icon cache headers; `src/utils/pwa.ts` registers via `requestIdleCallback` and defers idle-wake reloads during screenshot export using `sessionStorage`.
- **Tests & Hardware Probes**: `npm test` runs `44` Vitest suites (`fractalEngine.test.ts` transpiles live WGSL in `f32Mode` & runs all 4 `wgslCompactPlugin()` shaders up to `1e12×`; `seo.test.ts` checks SEO/`WebSite` JSON-LD/icons/`REPO-PORTABILITY-01`/blur/bundle ceilings); `npm run probe:ui`, `npm run probe:catalog`, and `npm run probe:perf` (including `df64-kernel-badge` + 6-fractal WebGPU `gpuPrecisionAudit` across `SPLIT`/`FMA` and transcendentals) drive `window.__FRACTAL_DIVER_DEBUG__` in headless Chrome WebGPU against fresh `dist/`.
