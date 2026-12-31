# Fractal Diver — Architecture & Contributor Guide

Welcome to the codebase tour for **Fractal Diver**, a real-time 3D WebGPU fractal explorer built with React 19, TypeScript, Three.js (`three/webgpu` & TSL/WGSL), and Tailwind CSS v4.

> **Companion Guides**: Read [Fractal Math & Rendering](./FRACTAL_MATH_AND_RENDERING.md) to learn how distance estimation, deep-zoom precision, and raymarching work, and [GPU Performance & Camera Physics](./GPU_PERFORMANCE_AND_CAMERA.md) to learn how WebGPU scheduling and navigation stay fluid across devices.
> **AI Coding Agents**: Dense code-level reference specs, exact line invariants, and workflow runbooks live in [`AGENTS.md`](../AGENTS.md) and [`.agents/references/`](../.agents/references/architecture-spec.md).

---

## 1. High-Level Mental Model

Every frame in Fractal Diver is coordinated across four clear layers:

```mermaid
flowchart LR
  UI["HUD & Controls\n(React Components + Gestures)"] --> Camera["CPU Camera & Physics\n(float64 Mirror + History)"]
  Camera --> Engine["WebGPU Engine Session\n(Adaptive Loop + Progressive Tiles)"]
  Engine --> Shader["Modular WGSL Shaders\n(3-Limb Eye + Fractal DE + HDR)"]
```

1. **React HUD & Gesture State (`src/components/`, `src/hooks/`, `src/interaction/`)**: Captures pre-throttled pointer, wheel (`deltaMode === 2`-gated layout bounds), pinch, keyboard, and Sculpt/Slicer slider inputs into framework-free interaction kinematics, backed by memoized hooks/panels, cached `FolioColorPicker` drag geometry, and `React.lazy` `DebugPanel`/`HelpDialog` overlays.
2. **64-Bit CPU Camera & Physics (`src/camera/`, `src/fractals/cpu/`, `src/math/`)**: Stores the eye coordinate, quaternion orientation, and focal scale in IEEE-754 `float64` (with `WeakMap`-cached `readCameraState` snapshots). Precomputes quantized fractal evaluators (`prepareFractalDE64`) and fast inside-only orbit checks (`isInsideOnly`) so zoom picking, pan cushioning, orbiting, and Fly thrusters run instantaneously without stalling the GPU pipeline.
3. **WebGPU Engine & Adaptive Controller (`src/engine/`, `src/utils/`)**: Manages the `WebGPURenderer` canvas, lazy `df64` pipeline allocation, concurrent `1×` hardware-`FMA` probing, `WeakMap`-cached uniform/signature packing, ping-pong floating-point accumulation targets, `MessageChannel`-paced horizontal scissor tiling, hardware tier classification, adaptive resolution/budget scaling, and dynamically imported offscreen tiled JPEG wallpaper exports (`src/utils/screenshot.ts`).
4. **Composable WGSL Shaders (`src/shaders/`, `src/fractals/catalog.ts`, `src/renderConfig/`)**: Generates per-fractal specialized single-precision (`f32`), double-float (`df64`, with startup hardware-`FMA` vs. bitwise-`SPLIT` selection), and 72-bit triple-float (`tf`, Menger Sponge) shaders—pruning unused helpers and specializing exact vs. conservative steppers—from shared math, slicing, raymarching, shading, and per-fractal modules.

---

## 2. Codebase Directory Tour

| Directory / File | Purpose |
| :--- | :--- |
| `src/fractals/catalog.ts` | Single source of truth defining all 6 fractals (`0..5`): metadata, SVG emblem layers, sculpting parameter bounds/defaults, mathematical capabilities, and adaptive performance presets. Zero Three.js or React dependencies. |
| `src/renderConfig/types.ts` | Typed per-view appearance settings (`lighting`, `material`, `atmosphere`, `flags`), safe bounds clamping, and compact sparse diff helpers for shareable URLs. |
| `src/shaders/` | Modular WGSL shader source (`math/`, `core/`, `fractals/`, pure-TS `assemble.ts` with per-fractal dead-helper pruning & stepper specialization) compiled and symbol-compacted at build time via `wgslCompactPlugin` (`vite.config.ts`). |
| `src/fractals/cpu/`, `src/camera/`, `src/math/` | Pure TypeScript `float64` distance evaluators (`prepareFractalDE64`), 3-limb precision splitting, ray probing, 4-regime auto-orbit (`isInsideOnly`, `SlideOrbitCache`), clearance cushioning, and Fly/Strafe navigation (`src/utils/cpuFractalDE.ts`). |
| `src/interaction/` | Framework-free drag/pinch/wheel kinematics (`kinematics.ts`) and state machines (`gestureMachine.ts`). |
| `src/engine/` | Decoupled WebGPU lifecycle (`fractalRenderSession.ts`, `pipelineManager.ts`, `accumScheduler.ts`, `cameraSmoother.ts`, `viewportSizer.ts`, `performanceController.ts`). |
| `src/components/` & `src/hooks/` | Thin React composition (`App.tsx`) with memoized hooks and Copperplate Folio UI components (`UtilityBar`, `CameraRail`, `StudioDock`, `RefiningStatusChip`, `ParameterControls`, `FolioColorPicker`, `SlicerControls`, plus `React.lazy` `DebugPanel` & `HelpDialog`). |
| `src/utils/viewHistory.ts` | 24-entry deduplicated Undo/Redo waypoint history plus strict V2 (`#v=`) URL serialization and sanitization. |
| `scripts/` | Headless Chromium Metal WebGPU automation (`ui-probe.ts`, `perf-probe.ts`) and SVG/ICO/OG card generator (`generate-icons.ts`). |

---

## 3. Sculpting Studio, Cross-Section Slicer & Share Links

- **Six Fractal Worlds (`src/fractals/catalog.ts`)**: Each world exposes three sculpted geometry sliders calibrated over coherent ranges alongside adaptive **Primary** and **Accent** colors (and an adaptive live SVG specimen emblem).
- **Four-Tab Sculpt Panel (`src/components/ParameterControls.tsx`)**:
  - **Form**: Per-world geometry sliders (`param1`–`param3`) and undoable, camera-preserving **Reset** (which keeps your current **Invert** slice side).
  - **Color**: Always-open inline color studio (`FolioColorPicker.tsx` w/ 2D S×V plane, Hue slider, curated swatches & `#RRGGBB` input) switched via the compact **Prim | ⇄ | Acc | Fog | Sky** target strip, plus one-click **Swap** between Primary and Accent.
  - **Light**: **Key | Fine** sub-toggle dividing **Key** (**Key Intensity**, **Fill Intensity**, **Ambient**, **Exposure**) from **Fine** (**Specular**, **Spec Power**, **Rim Light**) so every tab stays scroll-free.
  - **Atmos**: **Ambient Occlusion** switch + **AO Strength**, and **Distance Fog** switch + **Fog Density** / **Fog Start**.
  - Adapts across screens: left-docked on desktop (`>= 1024px`) so the center fractal remains unobstructed, and sized compactly across phones, landscape phones, and tablets without vertical scrolling; dragging any slider or color control fades surrounding panel chrome smoothly to `opacity: 0`.
- **Cross-Section Slicer & View Peel (`src/components/SlicerControls.tsx`)**: World `X`, `Y`, `Z` cut planes (`axis 0..2`) and camera-aligned **View Peel** (`axis 3`) plus **Invert** (`slicerInvert`), strictly under explicit user control.
- **Safe V2 Shareable `#v=` Links (`src/utils/viewHistory.ts`)**: Encodes compact V2 diffs (`#v=...`) preserving 64-bit camera pose, optional Fly mode (`m: 1`), parameters, colors, non-default `RenderConfig`, and slice state (including `slicerInvert`). On parse, every field is strictly type-checked, clamped against `RENDER_CONFIG_BOUNDS` and `#rrggbb` hex validation, guarded against prototype pollution (`__proto__`) or oversized strings (`MAX_VIEW_HASH_LENGTH = 2048`), and legacy/unrecognized hashes are ignored cleanly.

---

## 4. How to Add a New Fractal

Because Fractal Diver derives UI controls, shader dispatching, and CPU physics from shared registries, adding a new world follows four clean steps:

1. **Register Metadata & Policy (`src/fractals/catalog.ts`)**: Add a `FractalDefinition` entry specifying its slug, specimen SVG layers, 3 `FractalParamSpec` bounds/defaults, palette colors, capabilities (`finite`, `deepZoomRegime`, orbit traits), and performance/marching budgets.
2. **Author the WGSL Kernels (`src/shaders/fractals/<slug>.ts`)**: Implement both `f32` and `df64` (or `tf`) distance functions returning `vec2<f32>(worldDistance, orbitTrap)` inside backtick template literals (using full-line `//` comments only so Vite's `wgslCompactPlugin` strips comments and compacts symbols cleanly), plus `effectiveSettle`-aware `df64IterCapWgsl`, and register the module in `src/shaders/fractals/index.ts`.
3. **Mirror in CPU `float64` (`src/fractals/cpu/<slug>.ts`)**: Add the matching `float64` distance evaluator (with `Math.fround` uniform quantization) and wire it into `src/fractals/cpu/index.ts` so pointer zoom, panning, and cavity orbiting stay synced with the GPU.
4. **Verify & Document**: Add test cases in `src/fractals/catalog.test.ts`, `src/shaders/fractalEngine.test.ts`, and `src/utils/cpuFractalDE.test.ts`, run the WebGPU probes, and update docs (`README.md`, `.agents/references/`).

---

## 5. Testing, Offline PWA & Verification

- **Unit & Parity Tests (`npm test`)**: Vitest runs 64 suites covering catalog invariants, deterministic cross-subsystem fuzzing (`campaign.fuzz.test.ts`), CPU `float64` physics, camera/interaction kinematics, React UI/persistence, SEO/PWA headers/bundle budgets, and an in-memory WGSL-to-JS CPU transpiler (`src/shaders/fractalEngine.test.ts`) that executes all four compacted production shaders up to $10^{12}\times$ magnification.
- **Hardware WebGPU Probes (`npm run probe:ui`, `npm run probe:catalog`, `npm run probe:perf`)**: Launches headless Chrome WebGPU against a fresh production `dist/` build to audit layout geometry (including `world-gallery-panel`, `overflow-open`, `help-dialog`, and `--verify-regressions`), blackouts, WebGPU console validation warnings, offline Service Worker V2 `#v=` restoration (`slicerInvert` + `m: 1` Fly mode), 0-idle GPU/RAF locking, live interactive FPS, and hardware-accurate 6-fractal `DF64`/`TF72` WebGPU precision (`gpuPrecisionAudit`).
- **Offline PWA & WebGPU Fallback (`public/sw.js`, `src/utils/pwa.ts`, `public/_headers`, `public/manifest.webmanifest`)**: Stamps a SHA-256 build cache key at build time (`vite.config.ts`, failing loudly if SW markers are missing), defines `"id": "/"` in `manifest.webmanifest`, registers during idle time via `requestIdleCallback` with double-reload protection (`isReloading`), validates MIME types during `install` (`text/html` rejected except `/` and `/index.html`), precaches immutable `/assets/*` with `{ cache: 'default' }` (`'no-cache'` for `/` and manifest), guards `'/'` cache writes against version skew (`htmlMatchesShellAssets`), sets HSTS and 7-day icon cache headers, bypasses local dev ports (`:3000`, `:3443`), and preserves camera state across idle-wake updates via `sessionStorage` with `ErrorBoundary` reload recovery and contextual WebGPU-unavailable hints (disabling wallpaper export when fatal).
