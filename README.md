<h1>
  <img src="public/favicon.svg" alt="Fractal Diver emblem" width="36" height="36" align="absmiddle" />
  Fractal Diver
</h1>

[![Fractal Diver — Real-Time 3D WebGPU Fractal Explorer](public/og-image.jpg)](https://fractal.skorupski.org)

**[Launch Live Explorer — fractal.skorupski.org](https://fractal.skorupski.org)** · [Six 3D Worlds](#six-3d-worlds) · [Controls](#controls) · [How It Works](#how-it-works) · [Local Development](#local-development) · [Architecture Docs](docs/ARCHITECTURE.md)

> **Dive into the infinite.** Explore, dive inside, slice, and share six real-time 3D fractals at up to $10^{13}\times$ magnification directly in your browser—no downloads or plugins required.

**Fractal Diver** is an interactive WebGPU fractal explorer driven by custom dual-regime (`f32` / `df64` / 72-bit `tf`) WGSL raymarching shaders. It pairs smooth interactive navigation with non-blocking ping-pong accumulation when settled, crisp high-magnification rendering on both phones and desktops, and shareable deep-zoom URLs that work even offline.

---

## Six 3D Worlds

Every fractal exposes three curated geometric sliders bounded to stay rich, coherent, and free of exploding or blank regions, plus live Primary & Accent palette pickers:

| Fractal | Mathematical Family | Curated Live Parameters |
| :--- | :--- | :--- |
| **Mandelbulb** | Triplex power iteration (`z -> z^p + c`) | **Power** (`1.5..24.0`, default `8.0`) · **3D Tilt** (`-3.14..3.14`, default `0`) · **Julia Morph** (`-1.0..1.0`, default `0`) |
| **Menger Sponge** | Recursive orthogonal cross-channel IFS | **Scale** (`3.0..8.0`, default `3.48`) · **Carve** (`0.0..1.45`, default `1.0`) · **Phase Shift** (`-0.5..0.5`, default `0`) |
| **Julia Set** | 3D hypercomplex quadratic attractor | **C Depth** (`-0.45..0.45`, default `0.1`) · **C Real** (`-0.9..0.55`, default `-0.8`) · **C Imag** (`-0.5..0.5`, default `0.156`) |
| **Sierpinski Tetrahedron** | Kaleidoscopic IFS (`KIFS`) | **Scale** (`1.25..2.15`, default `1.75`) · **Spiral Twist** (`-3.14..3.14`, default `0`) · **Apex Stretch** (`0.5..1.35`, default `1.0`) |
| **Mandelbox** | Box-fold + spherical inversion | **Scale** (`1.65..3.8`, default `2.0`) · **Min Radius** (`0.01..1.1`, default `0.135`) · **Fixed Radius** (`0.5..1.65`, default `1.0`) |
| **Apollonian Gasket** | Periodic Kleinian sphere inversion | **Scale** (`0.75..1.85`, default `1.0`) · **Lattice Twist** (`-1.0..1.0`, default `0`) · **Cell Shift** (`-1.0..1.0`, default `0`) |

## Features

- **Powers-of-Ten Inspect Mode (`10⁻⁴×` to `10¹³×`) & Unified Cavity / Surface Orbit**: By default, Fractal Diver opens in calm **Inspect** mode—drag to orbit, scroll/pinch or tap `+`/`−` to magnify continuously toward surfaces without ever accidentally punching through walls, and double-click or double-tap any feature to dive smoothly straight toward it. Context-aware orbit adapts seamlessly across bump-free macro sculpture turntable, hole-safe surface anchoring, clearance-bounded cavity orbit, and hairline crevices—with FOV/parallax-normalized sensitivity, horizon-stabilized yaw, clearance-cushioned 1:1 panning, progressive zoom-out recentering, per-fractal zoom-out framing ceilings (`getMaxFocusDist`), and an empty-void zoom-in guard.
- **Interaction-Driven UI Fading**: Dragging, panning, pinching, or scrolling hides surrounding controls (`opacity-0 pointer-events-none`) while subtly ghosting the right-rail magnification readout; dragging any parameter or slicer slider dissolves its surrounding panel chrome so the live fractal dominates the viewport.
- **Opt-In Fly Mode & 6-DoF Interior Exploration**: Toggle **Fly** at the bottom of the right-edge Camera Rail (or press `M`; `Esc` returns to Inspect) to smoothly widen the lens into an aspect-aware wide-angle explorer view (`~58°` vFOV on desktop, `~2×` wider horizontal field on portrait phones), swap `+`/`−` into continuous **Fwd** (`▲`) / **Back** (`▼`) thrusters with automatic crevice slowdown and open-space cruise acceleration, and switch canvas drag into 1:1 stationary **360° Free-Look**—letting both touch and desktop explorers cruise naturally through arches, tunnels, crusts, and live `View` Peel cross-sections while pinching/scrolling to resize scale. Desktop users can also use `W`/`A`/`S`/`D` (or Arrow keys) and `Q`/`E` barrel roll at any time, and **Fit** (`F` / `0`) cleanly re-frames the camera across all 6 worlds without ever toggling Slicer.
- **Engraved Dual-Zone Studio Dock, Dynamic Specimen SVGs & Undo/Redo History**: Frames the viewport with classic scientific-folio typography (a fixed brushed-brass octagram emblem always paired inline beside the Baskerville `Fractal` *`Diver`* wordmark over a warm humanist sans world caption), sharp double-hairline dividers, corner registration brackets, graduated ruler sliders with diamond thumbs, and palette-adaptive Copperplate geometric SVG specimen plates that update live as you sculpt colors. Open the **?** Navigation Guide (or press `?`) at any time, step back and forward with full **Undo / Redo** (`⌘Z` / `⌘⇧Z`, `Backspace`, `Alt+←` / `Alt+→`), or switch cleanly between Inspect (`+` / `−`) and Fly (`▲ Fwd` / `▼ Back`) on the right-edge vernier Camera Rail.
- **Shareable Deep-Zoom Links (`#v=`) & Offline PWA**: Copy or trigger native sharing for any view—preserving full 64-bit camera coordinates up to `10^13×`, curated parameter knobs, palette colors, and slicer / View Peel plane—plus offline Service Worker precaching (with strict critical-shell integrity, scoped cache cleanup, and `sessionStorage` view preservation across idle-wake reloads) if installed to your home screen or desktop.
- **Real-Time CSG Slicer & Camera-Aligned View Peel (`X | Y | Z | View`)**: Cut cleanly along world **X**, **Y**, or **Z** planes (`[-2, 2]`), or switch to **View** Peel to shave away front layers perpendicular to your camera's sightline at any magnification up to `10¹³×`—exposing crisp internal cross-sections while orbiting, zooming, or flying through without ever silently changing Slicer state.
- **Hardware-Tiered Adaptive Performance & 0% Idle Lock**: Sheds load smoothly during motion (DPR → step budget → pixel-bounded epsilon → iterations, plus an emergency interactive `f32` fallback valve below `3,600×`), then refines settled imagery via Halton jitter, hit-polarity 1-tap Interleaved Gradient Noise AO, and horizontal scissor tiling into ping-pong accumulation buffers before locking at **0 idle RAF ticks / 0 GPU submits**.
- **4K Ultra-HD Wallpaper Capture**: Renders settled 4-sample supersampled captures (up to `3840px`) through an offscreen `WebGPURenderer` with linear HDR accumulation, synchronous post-blit `ACESFilmicToneMapping` + `SRGBColorSpace` readback, and bicubic JPEG downsampling.

## Controls

| Action | Desktop (Mouse & Keyboard) | Mobile / Touch |
| :--- | :--- | :--- |
| **Orbit / 360° Look** | Left-click + drag (Orbits in Inspect · Looks 360° in Fly; `Alt` + drag looks inside cavities) | 1-finger drag (Orbits in Inspect · Looks 360° in Fly) |
| **Pan / Strafe** | Right-click + drag, `Shift` + drag, or `A`/`D` (`←`/`→`) | 2-finger drag |
| **Zoom In / Out (Resize)** | Scroll wheel, trackpad pinch, right-rail `+` / `−`, or `+`/`=`/`]` and `-`/`[` | 2-finger pinch, right-rail `+` / `−`, or **2-finger tap** (step out 1×) |
| **Dive to Detail** | Double-click surface (`>` `6px` drag ignored; stays outside walls in Inspect) | Double-tap surface |
| **Toggle Fly Mode** | Right-rail **Fly** button or `M` (`Esc` returns to Inspect) | Right-rail **Fly** button |
| **Fly Forward / Back** | **Fwd** (`▲`) / **Back** (`▼`) in Fly mode (tap/hold) or `W`/`S` (`↑`/`↓`) anytime | **Fwd** (`▲`) / **Back** (`▼`) in Fly mode (tap to step · hold to glide) |
| **Fit View** | Right-rail **Fit** button, `F`, or `0` (pure camera; keeps Slicer) | Right-rail **Fit** button |
| **Barrel Roll** | `Q` / `E` keys | — |
| **Switch World** | World gallery in bottom dock or keys `1`–`6` | World gallery sheet in bottom dock |
| **Undo / Redo View** | Bottom dock **Undo** / **Redo**, `⌘Z` / `⌘⇧Z`, `Backspace`, or `Alt+←`/`→` | Bottom dock **Undo** / **Redo** buttons |
| **Navigation Guide** | Top-right **?** button or `?` key (`Esc` / backdrop tap closes) | Top-right **?** button |
| **Share Current View** | Top-right **Share** button (copies `#v=` link) | **⋯** menu → **Share View** (native sheet / copy popover) |
| **Slice & View Peel** | **Slice** button (`X`) → power toggle, **X / Y / Z / View**, & Offset / Peel Depth | **Slice** button → instant bottom sheet |
| **Sculpt Parameters & Colors** | **Sculpt** button (`P`) → calibrated sliders, palette wells, swap, & Reset | **Sculpt** button → bottom sheet |
| **Save 4K Wallpaper** | Top-right camera button | Top-right camera button |
| **Reset View / Hide UI** | **⋯** menu (`Shift+R` Reset View · `H` Hide UI) | **⋯** menu |
| **Telemetry & Quality Overrides** | **⋯** menu → **Engine Telemetry** (`Alt+D`) for FPS / DPR / manual tuning | **⋯** menu → **Engine Telemetry** |

## Browser Requirements

Fractal Diver requires **WebGPU** hardware acceleration:

- **Chrome / Edge 113+** (macOS, Windows, ChromeOS, Android with compatible GPU drivers)
- **Safari 18+** (macOS Sequoia+, iOS / iPadOS 18+)
- **Firefox** (builds with WebGPU enabled)

> [!NOTE]
> Browsers restrict `navigator.gpu` (**WebGPU**) to Secure Contexts (`https://...` or `http://localhost`). When testing a local server from another laptop or phone over Wi-Fi, serve over HTTPS—see the [LAN preview workflow](.agents/skills/lan-webgpu-preview-and-deploy/SKILL.md).

## How It Works

For curious engineers, here is how the precision math, rendering loop, and adaptive controller fit together:

- **Dual-Regime `f32` / `df64` / 72-bit `tf` WGSL Raymarcher (`src/shaders/fractalEngine.ts`)**: Splits IEEE-754 `float64` camera coordinates into 3 `f32` limbs (`splitVec3To3Limbs`), switching smoothly across `[1800, 2400]` demand hysteresis from pure camera-relative `f32` (`renderFractalF32`) to Dekker/Knuth `df64` + 72-bit triple-float (`tf`) modular Menger folding (`renderFractal` / `renderFractalDf64`). Pairs continuous `coneOctaves` detail blending (`0` LOD popping), deterministic `< 0.38` near-lens interior clipping, `omega` over-relaxation with step-scaled secant refinement, `df64`-tightened 4-tap tetrahedral normals, hit-polarity 1-tap IGN AO, 120-octave scale-invariant canyon fog, and linear HDR (`rawColor * 1.35`) feeding single-pass `ACESFilmicToneMapping`.
- **Direct Ping-Pong Progressive Accumulation & 0-Idle Lock (`src/components/FractalCanvas.tsx`, `src/hooks/usePerformanceAdaptation.ts`)**: Runs a `depth: false` `WebGPURenderer` quad loop (`setDrawingBufferSize`, `onPrecisionModeChange`, `resetKnobs`), allocates `HalfFloatType` (or `FloatType` on capable desktop GPUs) ping-pong `RenderTarget`s, defers swapchain DPR resizes until Sample 0 completes (`flushPendingCanvasResize`, eliminating blankout flicker), splits slow frames into horizontal scissor bands (`K in {1..32}`) synchronized on `onSubmittedWorkDone()`, and halts `requestAnimationFrame` completely once converged.
- **CPU Float64 Physics Parity (`src/utils/cpuFractalDE.ts`, `src/hooks/useFractalInteraction.ts`)**: Mirrors all six fractal distance estimators and `Math.fround`-quantized parameter/slicer values in full 53-bit `float64` for sub-microsecond `probeRay64` depth picking, Lipschitz clearance cushioning, forward-framing interior cavity validation, zoom-out recentering, and anchor resolution.
- **Zero-Drift Testing & Headless Metal Probing**: An in-memory WGSL-to-JS transpiler (`src/shaders/fractalEngine.test.ts` with `f32Mode`) verifies DE invariants and 3-way `f32`/`df64`/`float64` parity on CPU in Vitest, alongside Playwright Chromium Metal WebGPU probes (`scripts/ui-probe.ts`, `scripts/perf-probe.ts`) covering visual blackouts, layout geometry, offline `#v=` PWA restoration, idle GPU/RAF sleep, and interactive FPS.

See the [Architecture Guide](docs/ARCHITECTURE.md) for equations, shader invariants, and per-fractal calibration tables.

## Local Development

### Prerequisites

- **Node.js** 22+
- A **WebGPU-capable** browser (for interactive local preview)

### Quick Start

```bash
git clone https://github.com/jskorupski/Fractal-Diver.git
cd Fractal-Diver
npm install
npm run dev
```

Open [`http://localhost:3000`](http://localhost:3000) in a WebGPU-capable browser.

### Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the Vite development server on port `3000` |
| `npm test` | Run all Vitest unit, SEO, PWA, harness, and CPU WGSL shader tests |
| `npx vitest run --coverage` | Run the unit test suite with V8 code coverage reporting |
| `npm run lint` | Run strict TypeScript type checking across `src/` and `scripts/` |
| `npm run build` | Build the production bundle into `dist/` |
| `npm run preview` | Build and preview locally via Cloudflare Wrangler |
| `npm run probe:ui -- --out-dir <dir>` | Capture settled headless WebGPU screenshots, blackout stats, offline PWA `#v=` check, and layout audits (`dist/` required) |
| `npm run probe:catalog -- --out-dir <dir>` | Render and visually verify every registered fractal in one contact sheet (`dist/` required) |
| `npm run probe:perf -- --out <file>` | Benchmark `dist/` bundle totals, `0`-RAF idle lock, and 60-frame orbit+zoom p50/p95 FPS (`dist/` required) |
| `npm run generate:icons -- --out-dir <dir>` | Regenerate SVG/ICO/PNG favicons, PWA icons, and `public/og-image.jpg` |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

Contributor and coding-agent conventions are documented in [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

Released under the [MIT License](LICENSE).

Created by **James Skorupski**.
