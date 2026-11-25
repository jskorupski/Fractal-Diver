<h1>
  <img src="public/favicon.svg" alt="Fractal Diver emblem" width="36" height="36" align="absmiddle" />
  Fractal Diver
</h1>

[![Fractal Diver — Real-Time 3D WebGPU Fractal Explorer](public/og-image.jpg)](https://fractal.skorupski.org)

**[Launch Live Explorer — fractal.skorupski.org](https://fractal.skorupski.org)** · [Six Worlds](#six-3d-worlds) · [Features](#what-you-can-do) · [Controls](#controls) · [Under the Hood](#under-the-hood) · [Local Development](#local-development)

> **Dive into the infinite.** Explore, fly inside, slice open, sculpt, and share six real-time 3D fractals at up to $10^{13}\times$ magnification right in your browser—no downloads or plugins required.

**Fractal Diver** turns mathematical formulas into tangible 3D worlds you can orbit like sculptures, dive into down to ten trillion times magnification, slice open like geological cross-sections, or fly straight through in wide-angle free-flight—running directly on your phone or desktop GPU with **WebGPU**.

---

## Six 3D Worlds

Switch between six distinct mathematical structures anytime from the bottom dock (or keys `1`–`6`). Each world includes three curated sculpting sliders tuned to stay detailed and cohesive across their full range, plus live **Primary** and **Accent** color pickers:

| World | What It Looks Like | Live Sculpting Sliders |
| :--- | :--- | :--- |
| **Mandelbulb** | Organic baroque coral domes and spiraled fractal spires | **Power** (`1.5..24.0`, default `8.0`) · **3D Tilt** (`-3.14..3.14`) · **Julia Morph** (`-1.0..1.0`) |
| **Menger Sponge** | Architectural cathedrals of infinitely nested square tunnels | **Scale** (`3.0..8.0`, default `3.48`) · **Carve** (`0.0..1.45`) · **Phase Shift** (`-0.5..0.5`) |
| **Julia Set** | Swirling 3D hypercomplex shells, ribbons, and lacy caverns | **C Depth** (`-0.45..0.45`, default `0.1`) · **C Real** (`-0.9..0.55`, default `-0.8`) · **C Imag** (`-0.5..0.5`, default `0.156`) |
| **Sierpinski Tetrahedron** | Crystalline pyramids folding into recursive triangular towers | **Scale** (`1.25..2.15`, default `1.75`) · **Spiral Twist** (`-3.14..3.14`) · **Apex Stretch** (`0.5..1.35`) |
| **Mandelbox** | Monumental brutalist canyons, bridges, and folded vaults | **Scale** (`1.65..3.8`, default `2.0`) · **Min Radius** (`0.01..1.1`, default `0.135`) · **Fixed Radius** (`0.5..1.65`) |
| **Apollonian Gasket** | Endless foam lattices of tangent packed spheres and arches | **Scale** (`0.75..1.85`, default `1.0`) · **Lattice Twist** (`-1.0..1.0`) · **Cell Shift** (`-1.0..1.0`) |

---

## What You Can Do

- **Zoom Ten Trillion Times Deep ($10^{13}\times$)**: Scroll, pinch, or tap `+` / `−` to zoom smoothly toward whatever is under your pointer, or double-click / double-tap any ridge to dive right up to it. Fractal Diver automatically keeps the camera responsive whether you are admiring the whole sculpture from afar or inspecting microscopic filaments.
- **Inspect or Fly Inside**:
  - **Inspect Mode (Default)**: Drag to orbit naturally around outer sculptures, anchored surface formations, or enclosed rooms without accidentally slamming through walls.
  - **Fly Mode (`M` or the right-rail Fly button)**: Smoothly widens your camera into an explorer's wide-angle lens, turns drag into **360° Free-Look**, and swaps `+` / `−` into continuous **Fwd (`▲`)** and **Back (`▼`)** thrusters so you can cruise smoothly through arches, tunnels, hollow shells, and sliced interiors on both touchscreens and desktops.
- **Cross-Section Slicer & View Peel (`X`)**: Cut cleanly along world **X**, **Y**, or **Z** planes to inspect internal symmetry, or switch to **View** Peel to shave away front layers right along your line of sight at any magnification.
- **Sculpt Shapes & Colors Live (`P`)**: Morph fractal geometry in real time with calibrated sliders and live color palettes. While you drag any slider, the panel dissolves out of the way so you see the full fractal unobstructed; every world's specimen emblem in the gallery adapts live to your colors.
- **Undo / Redo, Shareable Deep-Zoom Links & 4K Wallpapers**:
  - Step backward and forward through your journey with full **Undo / Redo** history (`⌘Z` / `⌘⇧Z`).
  - Tap **Share** to copy or send a `#v=` link that restores your exact 64-bit coordinates (all the way to $10^{13}\times$), sculpted parameters, colors, and slice plane on any WebGPU device.
  - Tap the top-right **Camera** button to render and save a crisp, supersampled **4K JPEG wallpaper** (up to `3840 px`).
  - **Installable Offline App (PWA)**: Add Fractal Diver to your phone's home screen or desktop to launch and explore offline.

---

## Controls

| Action | Desktop (Mouse & Keyboard) | Mobile / Touch |
| :--- | :--- | :--- |
| **Orbit / 360° Look** | Left-click + drag (Orbits in Inspect · Looks 360° in Fly; `Alt` + drag looks inside cavities) | 1-finger drag (Orbits in Inspect · Looks 360° in Fly) |
| **Pan / Strafe** | Right-click + drag, `Shift` + drag, or `A`/`D` (`←`/`→`) | 2-finger drag |
| **Zoom In / Out** | Scroll wheel, trackpad pinch, right-rail `+` / `−`, or `+`/`=`/`]` and `-`/`[` | 2-finger pinch, right-rail `+` / `−`, or **2-finger tap** (step out) |
| **Dive to Detail** | Double-click any feature (stays outside walls in Inspect) | Double-tap any feature |
| **Toggle Fly Mode** | Right-rail **Fly** button or `M` (`Esc` returns to Inspect) | Right-rail **Fly** button |
| **Fly Forward / Back** | **Fwd (`▲`)** / **Back (`▼`)** in Fly mode (tap/hold) or `W`/`S` (`↑`/`↓`) anytime | **Fwd (`▲`)** / **Back (`▼`)** in Fly mode (tap to step · hold to glide) |
| **Fit View** | Right-rail **Fit** button, `F`, or `0` (keeps your Slicer setting) | Right-rail **Fit** button |
| **Barrel Roll** | `Q` / `E` keys | — |
| **Switch World** | Bottom dock World Gallery or keys `1`–`6` | Bottom dock World Gallery |
| **Undo / Redo View** | Bottom dock **Undo** / **Redo**, `⌘Z` / `⌘⇧Z`, `Backspace`, or `Alt+←`/`→` | Bottom dock **Undo** / **Redo** |
| **Slice & View Peel** | **Slice** (`X`) → power switch, **X / Y / Z / View**, & Offset / Peel Depth | **Slice** → instant bottom sheet |
| **Sculpt Parameters & Colors** | **Sculpt** (`P`) → calibrated sliders, color wells, swap, & Reset | **Sculpt** → bottom sheet |
| **Save 4K Wallpaper** | Top-right camera button | Top-right camera button |
| **Share Current View** | Top-right **Share** button (copies `#v=` link) | **⋯** menu → **Share View** |
| **Navigation Guide** | Top-right **?** button or `?` key | Top-right **?** button |
| **Reset View / Hide UI / Telemetry** | **⋯** menu (`Shift+R` Reset · `H` Hide UI · `Alt+D` Telemetry) | **⋯** menu |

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

For developers and graphics engineers curious about how the renderer, precision math, and adaptive controller work:

### 1. Dual-Regime `f32` / `df64` / 72-Bit `tf` WGSL Raymarcher (`src/shaders/fractalEngine.ts`)
- **Camera-Relative 3-Limb Eye Splitting**: Standard 32-bit floats break down around `2,000×` zoom. Fractal Diver keeps the canonical camera in IEEE-754 `float64`, splits eye coordinates into 3 non-overlapping `f32` limbs (`splitVec3To3Limbs`), and switches seamlessly across `[1800, 2400]` hysteresis from camera-relative `f32` (`renderFractalF32`) to emulated double-float (`df64`) — plus **72-bit triple-float (`tf`)** modular folding for Menger Sponge — all while keeping ray stepping relative to the eye.
- **Runtime GPU `FMA` Self-Test vs. Lean `SPLIT` (`src/utils/gpuTier.ts`)**: Error-free `dfTwoProd` needs single-rounded `fma(a, b, -p)`, yet some mobile Vulkan drivers (e.g., Qualcomm Adreno 750) double-round WGSL `fma()`. At WebGPU init, a 1-thread compute self-test (`probeHardwareFmaKernel`, `WeakMap`-cached per `GPUDevice`) verifies both IEEE-754 RNE/RTZ `fma` residuals and our lean bitwise-split fallback (`& 0xfffff000u`). Verified GPUs lazily unlock the 2-op hardware-`fma` kernel (`renderFractalDf64Fma`), while double-rounding GPUs run a lean 4/3-barrier `SPLIT` kernel with hoisted `zeroMask: u32` XOR fast-math barriers and QD `sloppyAdd`, surfacing `FMA` vs `SPLIT` in **Engine Telemetry** (`Alt+D`).
- **Continuous Detail & Clean Optics**: Continuous pixel-cone `coneOctaves` iteration blending eliminates LOD popping; deterministic `< 0.38` near-lens clipping, hollow-shell `abs(signedDist)` marching with `omega` over-relaxation + secant refinement, polar-safe complex-power Mandelbulb (`dfSqrt`-free `intPow == 8`), camera-aligned `View` Peel ray-skipping, hit-polarity 1-tap Interleaved Gradient Noise AO, and linear HDR (`rawColor * 1.35`) feed single-pass Three.js `ACESFilmicToneMapping`.

### 2. Non-Blocking Ping-Pong Accumulation & Adaptive Performance (`FractalCanvas.tsx`, `usePerformanceAdaptation.ts`)
- **Direct Demand-Driven `WebGPURenderer`**: Renders a `depth: false` fullscreen quad into `HalfFloatType` (or `FloatType` on `float32-filterable` desktop GPUs) ping-pong `RenderTarget`s with zero wasted frames — once Halton jittered accumulation converges, the RAF loop halts completely (**0 idle RAF ticks, 0 idle GPU submits**).
- **Hardware-Tiered 4-Tier Cascade**: Classifies `mobile-low`, `mobile-high`, and `desktop-high` with zero extra `requestAdapter()` calls. During motion, sheds load smoothly (`DPR → Steps → Pixel-Bounded Epsilon → Emergency Iterations`), with a sticky `15s` interactive `f32` fallback valve below `10,000×` on mobile tiers and mobile-tuned `df64` DPR budgets (`0.25×` interactive floor, `1.25×` settled Retina cap). When settled, splits heavy frames into horizontal scissor bands (`K ∈ {1..32}`) synchronized on `onSubmittedWorkDone()`, deferring swapchain resize until Sample 0 completes for zero flicker.
- **4K Wallpaper Export (`src/utils/screenshot.ts`)**: Offscreen `WebGPURenderer` accumulating 4 Halton linear-HDR samples in tiled scissor strips with synchronous post-blit ACES/sRGB `drawImage` readback and bicubic JPEG downsampling.

### 3. CPU `float64` Physics Parity & Zero-Drift Verification
- **Exact CPU Mirrors (`src/utils/cpuFractalDE.ts`, `src/hooks/useFractalInteraction.ts`)**: All six distance estimators, sculpted parameters (`Math.fround`-quantized), and Slicer / View Peel planes run in `float64` on CPU for sub-microsecond `probeRay64` picking, unified 4-regime auto-orbit (`turntable` / `surface` / `cavity` / `look`), Lipschitz clearance cushioning, and wide-angle Fly collision pacing.
- **WGSL CPU Transpiler & Metal WebGPU Probes**: Vitest compiles the live WGSL shader string to JS in `f32Mode` (`src/shaders/fractalEngine.test.ts`), verifying 3-way `f32`/`df64`/`float64` parity and executing all 4 build-compacted production shaders (`wgslCompactPlugin`). Playwright headless Chrome Metal WebGPU probes (`scripts/ui-probe.ts`, `scripts/perf-probe.ts`) validate non-blackout pixels, layout geometry, offline `#v=` PWA restoration, `0`-idle GPU lock, drag-start latency, interactive FPS, and live `dist/` `DF64` rendering.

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
| `npx vitest run --coverage` | Run the full test suite with V8 code coverage |
| `npm run lint` | Run strict TypeScript type checking (`tsc --noEmit`) |
| `npm run build` | Build the production bundle into `dist/` (strict `< 1,200 KiB` JS / `< 44 KiB` CSS) |
| `npm run preview` | Build and preview locally via Cloudflare Wrangler |
| `npm run probe:ui -- --out-dir <dir>` | Headless WebGPU visual probe, blackout check, offline `#v=` PWA check, & layout audit (`dist/` required) |
| `npm run probe:catalog -- --out-dir <dir>` | Render all 6 fractals in one contact sheet (`dist/` required) |
| `npm run probe:perf -- --out <file>` | Benchmark bundle size, `0`-idle GPU/RAF lock, drag-start latency, FPS, & live `DF64` smoke (`dist/` required) |
| `npm run generate:icons -- --out-dir <dir>` | Regenerate SVG/ICO/PNG favicons, PWA icons, and `public/og-image.jpg` |
| `npm run deploy` | Build and deploy static assets to Cloudflare Workers |

### Documentation Map

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — System topology, fractal parameter catalog, HUD & PWA architecture, and verification strategy.
- **[docs/SHADER_MATH.md](docs/SHADER_MATH.md)** — Dual-regime `f32`/`df64`/`72-bit tf` math, runtime `FMA` vs Lean `SPLIT`, raymarching, LOD, and WGSL compaction rules.
- **[docs/CAMERA_AND_PERFORMANCE.md](docs/CAMERA_AND_PERFORMANCE.md)** — Canonical `CameraState64`, 4-regime orbit, Inspect vs Fly physics, hardware tiering, EMA adaptation, ping-pong lifecycle, and 4K export.
- **[AGENTS.md](AGENTS.md)** — Concise contributor & AI-agent workspace map, guardrails, and skill routing.

## License

Released under the [MIT License](LICENSE).

Created by **James Skorupski**.
