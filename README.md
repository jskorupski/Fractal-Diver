<h1>
  <img src="public/favicon.svg" alt="Fractal Diver emblem" width="36" height="36" align="absmiddle" />
  Fractal Diver
</h1>

[![Fractal Diver — Real-Time 3D WebGPU Fractal Explorer](public/og-image.jpg)](https://fractal.skorupski.org)

**[Launch Live Explorer — fractal.skorupski.org](https://fractal.skorupski.org)** · [Six Worlds](#six-3d-worlds) · [Features](#features) · [Controls](#controls) · [Under the Hood](#under-the-hood) · [Local Development](#local-development)

> **Dive into the infinite.** Explore, fly inside, slice open, sculpt, and share six real-time 3D fractals at up to ten trillion times magnification directly in your browser—no downloads or plugins required.

**Fractal Diver** turns mathematical formulas into interactive 3D worlds you can orbit like sculptures, zoom into across thirteen orders of magnitude, slice open like cross-sections, or fly straight through in wide-angle free-flight—rendered in real time on your phone or desktop GPU with **WebGPU**.

---

## Six 3D Worlds

Switch between six distinct mathematical structures anytime from the bottom dock (or keys `1`–`6`). Every world includes three live sculpting controls tuned to stay rich and coherent across their full range, along with live **Primary** and **Accent** color palettes:

| World | Character | Sculpting Controls |
| :--- | :--- | :--- |
| **Mandelbulb** | Organic coral domes and spiraled fractal spires | Power · 3D Tilt · Julia Morph |
| **Menger Sponge** | Architectural cathedrals of infinitely nested tunnels | Scale · Carve · Phase Shift |
| **Julia Set** | Swirling 3D hypercomplex shells, ribbons, and caverns | C Depth · C Real · C Imag |
| **Sierpinski Tetrahedron** | Crystalline pyramids folding into recursive towers | Scale · Spiral Twist · Apex Stretch |
| **Mandelbox** | Monumental brutalist canyons, bridges, and folded vaults | Scale · Min Radius · Fixed Radius |
| **Apollonian Gasket** | Endless foam lattices of tangent packed spheres and arches | Scale · Lattice Twist · Cell Shift |

---

## Features

- **Deep Zoom to $10^{13}\times$**: Zoom smoothly toward whatever is under your pointer or double-click / double-tap any feature to dive straight up to it, with automatic scale pacing from full-sculpture overviews down to microscopic filaments.
- **Inspect Mode & Wide-Angle Fly Mode**: Start in **Inspect** mode to orbit outer forms, surface formations, and interior rooms cleanly without accidentally clipping through walls. Switch to **Fly** mode anytime (`M` or the right-rail Fly button) for a wide-angle explorer lens, **360° Free-Look**, and continuous **Fwd / Back** thrusters to cruise through arches, tunnels, and hollow interiors on both touchscreens and desktops.
- **Cross-Section Slicer, View Peel & Invert**: Cut cleanly along world **X**, **Y**, or **Z** planes to inspect internal symmetry, flip cut halves via **Invert**, or switch to **View Peel** to shave away front layers right along your line of sight at any magnification.
- **Live Geometry, Studio Lighting & Atmosphere**: Reshape each fractal, tune key/fill lighting, specular/rim, exposure, canyon fog, and ambient occlusion inside the `Form | Light | Atmosphere` studio tabs, and customize palettes in real time. Dragging any slider dissolves the surrounding panel chrome so the live fractal dominates the viewport, and each world's geometric emblem adapts live to your chosen colors.
- **Undo / Redo, V2 Shareable Links & Native Wallpapers**: Step backward and forward through your exploration history, share exact deep-zoom discoveries with a compact V2 `#v=` link (preserving coordinates, sculpted shape, lighting/atmosphere settings, colors, and slice plane), or save supersampled **JPEG wallpapers** matched to your screen's native resolution.
- **Works Offline (PWA)**: Install Fractal Diver to your home screen or desktop to launch and explore offline.

---

## Controls

| Action | Desktop (Mouse & Keyboard) | Mobile / Touch |
| :--- | :--- | :--- |
| **Orbit / 360° Look** | Left-click + drag (`Alt` + drag looks inside cavities) | 1-finger drag |
| **Pan / Strafe** | Right-click + drag, `Shift` + drag, or `A`/`D` (`←`/`→`) | 2-finger drag |
| **Zoom In / Out** | Scroll wheel, trackpad pinch, right-rail `+` / `−`, or `+`/`-` keys | 2-finger pinch, right-rail `+` / `−`, or 2-finger tap |
| **Dive to Detail** | Double-click surface | Double-tap surface |
| **Toggle Fly Mode** | Right-rail **Fly** button or `M` (`Esc` exits) | Right-rail **Fly** button |
| **Fly Forward / Back** | **Fwd (`▲`)** / **Back (`▼`)** in Fly mode or `W`/`S` (`↑`/`↓`) | **Fwd (`▲`)** / **Back (`▼`)** in Fly mode (tap or hold) |
| **Fit View** | Right-rail **Fit** button, `F`, or `0` | Right-rail **Fit** button |
| **Barrel Roll** | `Q` / `E` keys | — |
| **Switch World** | Bottom dock World Gallery or keys `1`–`6` | Bottom dock World Gallery |
| **Undo / Redo View** | Bottom dock **Undo** / **Redo**, `⌘Z` / `⌘⇧Z`, or `Backspace` | Bottom dock **Undo** / **Redo** |
| **Slice & View Peel** | **Slice** (`X`) | **Slice** |
| **Sculpt & Colors** | **Sculpt** (`P`) | **Sculpt** |
| **Save Wallpaper** | Top-right camera button | Top-right camera button |
| **Share Current View** | Top-right **Share** button | **⋯** menu → **Share View** |
| **Navigation Guide** | Top-right **?** button or `?` key | Top-right **?** button |
| **Reset / Hide UI / Telemetry** | **⋯** menu (`Shift+R` Reset · `H` Hide UI · `Alt+D` Telemetry) | **⋯** menu |

---

## Browser Requirements

Fractal Diver requires **WebGPU** hardware acceleration:

- **Chrome / Edge 113+** (macOS, Windows, ChromeOS, Android with compatible GPU drivers)
- **Safari 18+** (macOS Sequoia+, iOS / iPadOS 18+)
- **Firefox** (builds with WebGPU enabled)

> [!NOTE]
> Browsers restrict `navigator.gpu` (**WebGPU**) to Secure Contexts (`https://...` or `http://localhost`). To test a local dev server from a phone or another laptop over Wi-Fi, serve over HTTPS—see the [LAN preview workflow](.agents/skills/lan-webgpu-preview-and-deploy/SKILL.md).

---

## Under the Hood

For curious engineers and contributors, here is a high-level overview of the architecture (see [Documentation](#documentation) below for full formulas, constants, and design invariants):

- **Dual-Precision Modular WGSL Raymarching (`src/shaders/`, `src/fractals/catalog.ts`)**: Standard 32-bit floats break down around a few thousand times magnification. Fractal Diver maintains canonical 64-bit camera coordinates on the CPU, splits the eye origin into three `f32` limbs, and switches seamlessly from camera-relative `f32` into emulated double-float (`df64`)—plus 72-bit triple-float (`tf`) modular folding for the Menger Sponge. Composable shader fragments (`math/`, `core/`, `fractals/`, `assemble.ts`) drive 35 packed uniforms (including configurable `RenderConfig` lighting, atmosphere, and slicer flags) with build-time symbol compaction (`wgslCompactPlugin`). At WebGPU startup, a 1-thread compute self-test (`src/utils/gpuTier.ts`) verifies whether the active GPU preserves single-rounded IEEE-754 `fma` residuals, automatically selecting a 2-op hardware-`fma` kernel on verified GPUs or a lean bitwise-split fallback on drivers that double-round `fma`.
- **Adaptive Stepping & Optical Continuity**: Continuous pixel-cone iteration blending eliminates LOD popping across zoom scales. For conservative distance estimators (Mandelbulb, Julia, Mandelbox, Apollonian), a local Lipschitz slope tracker and closest-approach grazing fallback safely accelerate steps across canyons and tight folds without altering the distance estimators, paired with hollow-shell interior marching, 3-tap interactive / 4-tap settled tetrahedral normals, analytic cut-face normals, stochastic ambient occlusion, and single-pass ACES Filmic HDR tone mapping.
- **Progressive Accumulation & Adaptive Performance (`src/engine/`, `FractalCanvas.tsx`, `usePerformanceAdaptation.ts`)**: A framework-free WebGPU session (`FractalRenderSession`, `AccumScheduler`, `CameraSmoother`, `PerformanceController`) classifies mobile and desktop GPU tiers, smoothly scales interactive resolution and raymarch budgets during motion, refines settled frames with Halton jitter and horizontal scissor tiling into ping-pong buffers, and halts `requestAnimationFrame` completely (**0% idle GPU usage**) once converged.
- **CPU `float64` Physics Parity & Automated Probes (`src/camera/`, `src/interaction/`, `scripts/`)**: All six distance estimators (`src/fractals/cpu/*`) and slice planes are mirrored in `float64` on CPU for instant depth picking, context-aware 4-regime orbit, clearance-cushioned panning, and wide-angle flight. Vitest verifies the live WGSL shader via an in-memory WGSL-to-JS CPU transpiler (`src/shaders/fractalEngine.test.ts`), alongside Playwright headless WebGPU probes for visual regression, offline V2 `#v=` PWA reload, idle GPU lock, and interactive frame timing.

---

## Local Development

### Prerequisites

- **Node.js** 22+
- A **WebGPU-capable** browser (for interactive preview)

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
| `npx vitest run --coverage` | Run the test suite with V8 code coverage |
| `npm run lint` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run build` | Build the production bundle into `dist/` |
| `npm run preview` | Build and preview locally via Cloudflare Wrangler |
| `npm run probe:ui -- --out-dir <dir>` | Headless WebGPU visual, layout, and offline PWA probe (`dist/` required) |
| `npm run probe:catalog -- --out-dir <dir>` | Render all 6 fractals in one contact sheet (`dist/` required) |
| `npm run probe:perf -- --out <file>` | Benchmark bundle size, idle GPU lock, interactive FPS, and `DF64` rendering (`dist/` required) |
| `npm run generate:icons -- --out-dir <dir>` | Regenerate favicons, PWA icons, and `public/og-image.jpg` |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

### Documentation

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — System topology, fractal parameter catalog, HUD & PWA architecture, and verification strategy.
- **[docs/SHADER_MATH.md](docs/SHADER_MATH.md)** — Dual-regime `f32`/`df64`/`72-bit tf` math, runtime `FMA` vs. lean `SPLIT`, raymarching, LOD, and WGSL compaction rules.
- **[docs/CAMERA_AND_PERFORMANCE.md](docs/CAMERA_AND_PERFORMANCE.md)** — Canonical `CameraState64`, 4-regime orbit, Inspect vs. Fly physics, hardware tiering, adaptive control, ping-pong lifecycle, and native wallpaper export.
- **[AGENTS.md](AGENTS.md)** — Concise contributor & AI-agent workspace guide and skill routing.

## License

Released under the [MIT License](LICENSE).

Created by **James Skorupski**, built in collaboration with **Google Gemini**.
