<h1>
  <img src="public/icon-192.png" alt="Fractal Diver emblem" width="36" height="36" align="absmiddle" />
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
- **Live Geometry, Color, Lighting & Atmosphere**: Open the **Sculpt** studio (`Form | Color | Light | Atmos`) to reshape formulas and customize looks in real time without scrolling:
  - **Form**: 3 curated world-specific sculpting sliders + camera-preserving **Reset**.
  - **Color**: Always-open inline color studio (**Prim | Swap | Acc | Fog | Sky**) with a 2D saturation/brightness plane, Hue slider, curated swatches, and `#RRGGBB` input (each world's geometric emblem updates dynamically with your colors).
  - **Light**: Split into **Key** (**Key Intensity**, **Fill Intensity**, **Ambient**, **Exposure**) and **Fine** (**Specular**, **Spec Power**, **Rim Light**) sub-views.
  - **Atmos**: **Ambient Occlusion** toggle + **AO Strength**, and **Distance Fog** toggle + **Fog Density** / **Fog Start**.
  Dragging any slider dissolves the surrounding panel chrome so the live fractal stays unobstructed.
- **Undo / Redo, V2 Shareable Links & Native Wallpapers**: Step backward and forward through your exploration history, share exact deep-zoom discoveries with a compact V2 `#v=` link (preserving coordinates, navigation mode, sculpted shape, lighting/atmosphere settings, colors, and slice plane/invert), or save supersampled **JPEG wallpapers** matched to your screen's native resolution (with an on-screen save prompt on iOS Safari after long renders).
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
| **Sculpt, Light & Atmosphere** | **Sculpt** (`P`) | **Sculpt** |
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

Fractal Diver is built with **WebGPU**, **Three.js Shading Language (TSL / WGSL)**, **React 19**, and **TypeScript**:

- **Multi-Precision GPU Raymarching**: Smoothly transitions from fast single-precision raymarching at overview scales to compiler-hardened emulated double- and triple-precision arithmetic for crisp deep exploration up to ten trillion times magnification across desktop and mobile GPUs, compiling specialized per-fractal WGSL shaders with dead-helper pruning and finite-domain bounding-sphere sky skips.
- **Adaptive Performance & Zero-Idle Refinement**: Dynamically scales interactive render resolution and raymarching detail for smooth responsiveness on phones and desktops, lazily compiles deep-zoom pipelines and optional dialogs on demand, progressively paces settled frames across horizontal tiles with a subtle refinement indicator on slower passes, and halts background GPU work (**0% idle usage**) once converged.
- **Responsive Navigation Physics**: Mirrors all six fractal formulas in precompiled 64-bit precision on the CPU for instant surface picking, geometry-aware orbiting, and smooth collision-cushioned flight without waiting on GPU readbacks.

To explore how the fractal distance estimators, precision arithmetic, GPU tiering, and camera physics work under the hood, start with our technical guides: **[Fractal Math & Rendering](docs/FRACTAL_MATH_AND_RENDERING.md)** and **[GPU Performance & Camera Physics](docs/GPU_PERFORMANCE_AND_CAMERA.md)**.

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
| `npm run probe:perf -- --out <file>` | Benchmark bundle size, idle GPU lock, interactive FPS, and 6-fractal `DF64`/`TF72` WebGPU precision (`dist/` required) |
| `npm run generate:icons -- --out-dir <dir>` | Regenerate favicons, PWA icons, and `public/og-image.jpg` |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

### Documentation

**Guides (`docs/`):**
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Project tour, module layout, Sculpt studio/sharing overview, and contributor guide.
- **[docs/FRACTAL_MATH_AND_RENDERING.md](docs/FRACTAL_MATH_AND_RENDERING.md)** — Step-by-step guide to 3D fractal distance estimation, deep-zoom precision up to $10^{13}\times$, and raymarching techniques.
- **[docs/GPU_PERFORMANCE_AND_CAMERA.md](docs/GPU_PERFORMANCE_AND_CAMERA.md)** — Guide to adaptive WebGPU scheduling, progressive tiling, zero-idle convergence, and deep-zoom camera physics.

**AI Agent Specs (`AGENTS.md`, `.agents/`):**
- **[AGENTS.md](AGENTS.md)** — Compact workspace guide, engineering guardrails, and routing to `.agents/references/` specs and `.agents/skills/` workflows.

## License

Released under the [MIT License](LICENSE).

Created by **James Skorupski**, built in collaboration with **Google Gemini**.
