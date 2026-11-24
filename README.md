# Fractal Diver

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

- **Powers-of-Ten Navigation (`10⁻⁴×` to `10¹³×`) & Unified Cavity / Surface Orbit**: Double-click or double-tap any surface feature to glide radially down toward it (or phase through outer walls into hollow chambers with zero camera pushback). Context-aware orbit adapts seamlessly across bump-free macro sculpture turntable (with circular-arc orbit smoothing), hole-safe surface anchoring (4-ray framing ring clamping so craters don't whip), clearance-bounded interior cavity orbit (true 3D parallax with $C^1$ soft wall-glide & near-clip bisection), and hairline crevice look-around—all driven by FOV/parallax-normalized sensitivity, horizon-stabilized yaw, clearance-cushioned 1:1 panning, progressive zoom-out recentering, per-fractal zoom-out framing ceilings (`getMaxFocusDist`), and an empty-void zoom-in guard so you never lose the fractal.
- **Interaction-Driven UI Fading**: Dragging, panning, pinching, or scrolling hides surrounding controls (`opacity-0 pointer-events-none`) while subtly ghosting the magnification readout; dragging any parameter or slicer slider dissolves its surrounding panel chrome so the live fractal dominates the viewport.
- **Step Inside Cavities & Slicer-as-Doorway**: Tap the compact **Step Inside** portal icon in the HUD capsule (or press `I` / `Shift+Double-Click` any wall or keyhole) to jump cleanly into open interior chambers (`Inside` badge lights up with zoom-persistent 3D cavity orbit; tapping again hops room-to-room). Stepping inside while **Slicer** is active uses the cross-section as a doorway—entering behind the cut plane and closing Slicer around you (`Step Back` restores it)—while `W`/`S` (`ArrowUp`/`ArrowDown`) fly through walls, `Q`/`E` barrel-roll in zero-G, and `Alt+Drag` performs stationary 360° look-in-place.
- **Minimal HUD & Navigation Guide Modal**: Keeps the header uncluttered without a wall of permanent hints; open the compact **?** Help guide in the top-right corner (or press `?`) at any time to browse touch/desktop shortcuts, or use **Step Back** (`Backspace` / `Alt+ArrowLeft`), `−` (**2-finger tap** / `Alt+Double-Click` / `-`/`[`), and Overview (`0`).
- **Shareable Deep-Zoom Links (`#v=`) & Offline PWA**: Copy or trigger native sharing for any view—preserving full 64-bit camera coordinates up to `10^13×`, curated parameter knobs, palette colors, and slicer plane—plus offline Service Worker precaching (with strict critical-shell integrity, scoped cache cleanup, and `sessionStorage` view preservation across idle-wake reloads) if installed to your home screen or desktop.
- **Real-Time CSG Slicer**: Slice through any fractal along **X**, **Y**, or **Z** with a live offset slider (`[-2, 2]`) to expose internal filigree and cross-sections.
- **Hardware-Tiered Adaptive Performance & 0% Idle Lock**: Sheds load smoothly during motion (DPR → step budget → pixel-bounded epsilon → iterations, plus an emergency interactive `f32` fallback valve below `3,600×`), then refines settled imagery via Halton jitter, hit-polarity 1-tap Interleaved Gradient Noise AO, and horizontal scissor tiling into ping-pong accumulation buffers before locking at **0 idle RAF ticks / 0 GPU submits**.
- **4K Ultra-HD Wallpaper Capture**: Renders settled 4-sample supersampled captures (up to `3840px`) through an offscreen `WebGPURenderer` with linear HDR accumulation, synchronous post-blit `ACESFilmicToneMapping` + `SRGBColorSpace` readback, and bicubic JPEG downsampling.

## Controls

| Action | Desktop (Mouse & Keyboard) | Mobile / Touch |
| :--- | :--- | :--- |
| **Orbit / Cavity 3D Rotate** | Left-click + drag (`Alt` + drag while Inside for 360° look in place) | 1-finger drag |
| **Pan Camera** | Right-click + drag or `Shift` + Left-click + drag | 2-finger drag |
| **Zoom In / Out** | Scroll wheel or trackpad pinch | 2-finger pinch |
| **Dive / Phase Through** | Double-click target (`>` `6px` drag ignored) | Double-tap target |
| **Step Inside / Next Chamber** | HUD portal button, `I`, or `Shift`+Double-Click (enters behind Slicer if active) | HUD portal button |
| **Free-Fly Forward / Back** | `W` / `S` or `ArrowUp` / `ArrowDown` (flies through walls) | Pinch / portal hops |
| **Barrel Roll** | `Q` / `E` keys | — |
| **Surface One Level** | HUD zoom-out `−` button, `Alt`+Double-Click, `-`, or `[` | HUD `−` button or **2-finger tap** |
| **Overview Framing** | HUD 4-corner overview button or `0` | HUD 4-corner overview button |
| **Step Back Waypoint** | **Step Back** button, `Backspace`, or `Alt+ArrowLeft` | **Step Back** button |
| **Navigation Guide** | Top-right **?** button or `?` key (`Esc` / backdrop tap closes) | Top-right **?** button |
| **Share Current View** | Top-right **Share** button (copies `#v=` link) | Top-right **Share** button (native sheet / copy popover) |
| **Slice Interior** | Toggle **Slicer** and pick **X / Y / Z** + offset | Tap **Slicer** and pick **X / Y / Z** + offset |
| **Tune Parameters & Colors** | Click **Settings** (sliders icon) | Tap **Settings** (sliders icon) |
| **Save 4K Wallpaper** | Click **Camera** icon | Tap **Camera** icon |
| **Reset View** | Click **Reset** icon | Tap **Reset** icon |
| **Telemetry & Quality Overrides** | Click **Bug** icon (top-right) for FPS / DPR / manual tuning | Tap **Bug** icon (top-right) |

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
