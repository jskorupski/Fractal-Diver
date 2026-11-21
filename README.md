# Fractal Diver

[![Fractal Diver — Real-Time 3D WebGPU Fractal Explorer](public/og-image.jpg)](https://fractal.skorupski.org)

**[Launch Live Explorer — fractal.skorupski.org](https://fractal.skorupski.org)** · [Fractals](#six-3d-worlds) · [Controls](#controls) · [How It Works](#how-it-works) · [Local Development](#local-development) · [Architecture Docs](docs/ARCHITECTURE.md)

> **Dive into the infinite.** Explore and slice six real-time 3D fractals directly in your browser—no downloads or plugins required.

**Fractal Diver** is an interactive WebGPU fractal explorer driven by custom WGSL raymarching shaders. It balances responsive frame rates during camera flight with crisp multi-pass refinement the moment you stop, so deep zooms remain smooth on both desktops and phones.

---

## Six 3D Worlds

| Fractal | Mathematical Family | Character & Live Parameters |
| :--- | :--- | :--- |
| **Mandelbulb** | Triplex power iteration (`z -> z^p + c`) | Organic bulbs and deep filigree canyons · Tunable `Power` |
| **Menger Sponge** | Recursive orthogonal cross-channel IFS | Infinite cubic architecture and light wells · Tunable `Scale` |
| **Julia Set** | 3D hypercomplex quadratic attractor | Sculpted spirals and flowing tendrils · Tunable `C Real` & `C Imag` |
| **Sierpinski Tetrahedron** | Kaleidoscopic IFS (`KIFS`) | Self-similar tetrahedral crystalline lattices · Tunable `Scale` |
| **Mandelbox** | Box-fold + spherical inversion | Interlocking vaults, columns, and nested spheres · Tunable `Scale`, `Min Radius`, `Fixed Radius` |
| **Apollonian Gasket** | Periodic Kleinian sphere inversion | Infinite sphere-packing foam extending through 3D space · Tunable `Scale` |

## Features

- **Seamless Interior Diving & Deep-Zoom Physics**: Signed fractals march interiors as double-sided hollow shells with a near-lens clipping window—fly straight through outer walls into hollow chambers without camera pushback, while logarithmic zoom and rotation scaling keep fine micro-details controllable.
- **Real-Time CSG Slicer**: Slice through any fractal along the **X**, **Y**, or **Z** axis with a live offset slider using Constructive Solid Geometry (`CSG`) half-space subtraction to expose hidden cross-sections.
- **Live Shader & Palette Studio**: Adjust geometric constants and primary/accent color palettes interactively while inspecting visual structure.
- **Adaptive Performance & Idle Refinement**: Targets smooth **30 FPS** motion during drags and scrolls, then progressively sharpens surface edges, detail depth, and distance Ambient Occlusion when idle before locking the render loop at **0% GPU** once converged.
- **4K Ultra-HD Wallpaper Export**: Capture settled scenes via an offscreen `WebGPURenderer` pass with up to `2×` supersampling (capped at `3840px`), `ACESFilmicToneMapping`, and high-smoothing JPEG export.
- **Touch, Mouse & Offline Browser Install**: Responsive pointer and multi-touch gestures across phones, tablets, and desktops, with a Web App Manifest and offline Service Worker if you choose to install it from your browser menu.

## Controls

| Action | Desktop (Mouse & Keyboard) | Mobile / Touch |
| :--- | :--- | :--- |
| **Orbit / Rotate** | Left-click + drag | 1-finger drag |
| **Pan Camera** | Right-click + drag or `Shift` + Left-click + drag | 2-finger drag |
| **Zoom In / Out** | Scroll wheel or trackpad pinch | 2-finger pinch |
| **Switch Fractal** | Select from bottom fractal menu | Tap bottom fractal menu |
| **Slice Interior** | Toggle **Slicer** and pick **X / Y / Z** + offset | Tap **Slicer** and pick **X / Y / Z** + offset |
| **Tune Parameters & Colors** | Click **Settings** (sliders icon) | Tap **Settings** (sliders icon) |
| **Save 4K Wallpaper** | Click **Camera** icon | Tap **Camera** icon |
| **Reset View** | Click **Reset** | Tap **Reset** icon |
| **Telemetry & Quality Overrides** | Click **Bug** icon (top-right) for FPS / DPR / manual tuning | Tap **Bug** icon (top-right) |

## Browser Requirements

Fractal Diver requires **WebGPU** hardware acceleration:

- **Chrome / Edge 113+** (macOS, Windows, ChromeOS, Android with compatible GPU drivers)
- **Safari 18+** (macOS Sequoia+, iOS / iPadOS 18+)
- **Firefox** (builds with WebGPU enabled)

> [!NOTE]
> Browsers restrict `navigator.gpu` (**WebGPU**) to Secure Contexts (`https://...` or `http://localhost`). When testing a local server from another laptop or phone over Wi-Fi, serve over HTTPS—see the [LAN preview workflow](.agents/skills/lan-webgpu-preview-and-deploy/SKILL.md).

## How It Works

For curious engineers, here is how the rendering and adaptation loop fits together under the hood:

- **Pure WGSL Raymarching Pipeline (`src/shaders/fractalEngine.ts`)**: Sub-pixel cone clamping prevents sparkling aliasing noise on razor-thin ridges, while 4-tap tetrahedral surface normals, hybrid distance + crevasse Ambient Occlusion, studio two-point lighting, and ACES filmic tonemapping run inside a single `three/tsl` `wgslFn` shader.
- **4-Tier Non-Destructive Adaptive Controller (`src/hooks/usePerformanceAdaptation.ts`, `src/utils/dpr.ts`)**: Asymmetric Exponential Moving Average (`EMA`) frame-time control sheds load strictly in priority order (**Dynamic DPR (`0.25×` steps) → grazing-ray step cap → pixel-bounded epsilon → emergency iteration floor**) so 3D geometry never pops during normal exploration.
- **On-Demand WebGPU Lifecycle (`src/components/FractalCanvas.tsx`)**: Drives `React 19`, `Three.js` `WebGPURenderer` (deduplicated to `three/webgpu`), `ResizeObserver`-backed physical pixel uniforms, exponential camera damping (`SLERP`), and `device.lost` recovery with a demand-scheduled `requestAnimationFrame` loop that stops completely when settled (`0` idle RAF ticks).
- **Zero-Drift Testing & Visual/Perf Probing**: An in-memory WGSL-to-JS Pratt-parser transpiler (`src/shaders/fractalEngine.test.ts`) executes live shaders on CPU in Vitest, paired with Playwright headless Chrome Metal WebGPU probes (`scripts/ui-probe.ts`, `scripts/perf-probe.ts`) for visual blackout, layout, offline PWA, and frame-time verification.

See the [Architecture Guide](docs/ARCHITECTURE.md) for coordinate transforms, equations, and per-fractal calibration tables.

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
| `npm test` | Run all Vitest unit, SEO, harness, and CPU WGSL shader tests |
| `npx vitest run --coverage` | Run the unit test suite with V8 code coverage reporting |
| `npm run lint` | Run strict TypeScript type checking across `src/` and `scripts/` |
| `npm run build` | Build the production bundle into `dist/` |
| `npm run preview` | Build and preview locally via Cloudflare Wrangler |
| `npm run probe:ui -- --out-dir <dir>` | Capture settled headless WebGPU screenshots, blackout stats, and layout audits (`dist/` required) |
| `npm run probe:catalog -- --out-dir <dir>` | Render and visually verify every registered fractal in one contact sheet (`dist/` required) |
| `npm run probe:perf -- --out <file>` | Benchmark `dist/` bundle totals, `0`-RAF idle lock, and 60-frame orbit+zoom p50/p95 FPS (`dist/` required) |
| `npm run generate:icons -- --out-dir <dir>` | Regenerate SVG/ICO/PNG favicons, PWA icons, and `public/og-image.jpg` |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

Contributor and coding-agent conventions are documented in [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

Released under the [MIT License](LICENSE).

Created by **James Skorupski**.
