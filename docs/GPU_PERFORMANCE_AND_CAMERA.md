# WebGPU Performance & Deep-Zoom Camera Guide

This guide explains how Fractal Diver stays smooth across phones, laptops, and desktop GPUs—and how its camera system handles smooth interaction across **13 orders of magnitude** without waiting on GPU readbacks.

> **Looking for exact thresholds and code identifiers?** See [`.agents/references/camera-and-perf-spec.md`](../.agents/references/camera-and-perf-spec.md). For fractal distance math and shader internals, read [`FRACTAL_MATH_AND_RENDERING.md`](./FRACTAL_MATH_AND_RENDERING.md).

---

## 1. One Renderer for Phones, Laptops, and Desktop GPUs

A mobile GPU on cellular power and a discrete desktop workstation differ by more than $10\times$ in shader throughput and memory bandwidth. Hard-coding one quality setting either freezes phones or underuses desktop monitors.

At WebGPU initialization, Fractal Diver inspects limits and features already present on the active adapter and device—without creating a second heavyweight GPU adapter—and assigns one of three profiles (`mobile-low`, `mobile-high`, or `desktop-high`). Each profile sets:

- **Target interactive frame time**: `30 FPS` (`33.3 ms`) on mobile/integrated profiles, `45 FPS` (`22.2 ms`) on high-core desktop GPUs.
- **Per-slice work budget** for background refinement (`22–28 ms`) so WebGPU frames never block browser scrolling, touch response, or trigger GPU watchdog timeouts.
- **Pixel-budgeted resolution caps** (including tighter deep-zoom budgets when emulated `df64` precision is active, and a `0.5×` minimum interactive floor on high-DPI viewports so heavy scenes can always shed resolution during rapid drags).

---

## 2. Smooth in Motion, Razor-Sharp at Rest

Rendering runs in two distinct phases governed by a closed-loop performance controller:

```text
  Pointer / Wheel / Slider Active                  User Releases Input
┌─────────────────────────────────┐             ┌────────────────────────────────────┐
│ Interactive Mode                │────────────▶│ Settled Progressive Accumulation    │
│ • Single sample per frame       │             │ • Picks tier-deterministic quality  │
│ • 4-tier non-destructive shed:  │             │ • Subdivides into scissor tiles K   │
│   1. Resolution scale (DPR)     │◀────────────│ • Accumulates Halton jitter passes │
│   2. Grazing step budget        │ New gesture │ • Halts 100% (0 idle GPU/RAF)      │
│   3. Epsilon surface threshold  │             └────────────────────────────────────┘
│   4. Emergency iter floor       │
└─────────────────────────────────┘
```

### Staying Smooth During Interaction
When you orbit, zoom, fly, or drag a sculpting slider, keeping frame pacing responsive comes first:
- **Spike filtering & warmup**: A short warmup plus a 2-frame heavy-stall guard ignores one-off OS/compositor hiccups before stepping quality down.
- **Cold-start sizing & async GPU timing**: Heavy mobile worlds start interaction at a lightweight resolution floor (`0.5×` interactive scale) and track real async WebGPU submit completion during drags so constrained mobile GPUs never spend seconds stuck at full retina resolution on their first gesture.
- **Least-destructive shedding ladder**: If smoothed frame times miss the target budget, the controller sheds **DPR resolution** in quantized `0.25×` steps first (with an intermediate `0.375×` deep-zoom rung between `0.50×` and `0.25×`, hysteresis, and exponential recovery holdoffs so sharpness never pumps up and down rapidly), before trimming max grazing step counts, relaxing surface threshold $\epsilon$ cleanly toward pixel-bounded caps, and finally hitting per-fractal emergency iteration floors.
- **Sticky deep-zoom fallback valve**: On mobile tiers below $10{,}000\times$ magnification, if double-float (`df64`) shading exceeds the frame budget across all 4 tiers, a temporary 15-second fallback lets drags render using relative `f32` until you pause—keeping deep exploration fluid.

### Refining Silently & Halting at Rest
The moment you stop moving, the visual experience shifts seamlessly into maximum fidelity:
1. **Path-Independent Quality**: Settled quality targets (iterations, step count, epsilon) depend strictly on your GPU tier—not on whether the previous drag had to drop resolution temporarily.
2. **Scissor Tiling Before Quality Loss**: Instead of degrading image sharpness immediately on complex frames, heavy frames pre-split Sample 0 and slice the screen into horizontal WebGPU scissor bands (`2, 4, 8, 16, or 32` slices per sample) paced by `queue.onSubmittedWorkDone()`, keeping each GPU submission short.
3. **Zero-Flash Swapchain Resize**: If settled resolution is sharper than interactive resolution, the swapchain stays at the crisp interactive buffer until the first full-frame settled sample (Sample 0) completes in an offscreen target, swapping onscreen in a single flicker-free blit.
4. **Progressive Halton Multi-Sampling & Zero-Idle Lock**: Subsequent passes jitter sub-pixel coordinates along a low-discrepancy Halton sequence into floating-point ping-pong targets (`AccumScheduler`) to antialias sub-pixel filaments and converge ambient occlusion. If settled refinement runs longer than 250 ms (common on mobile WebGPU GPUs), a compact indeterminate **Refining** Folio status chip fades in above the dock using CSS compositor animations until all GPU work finishes. Once converged, the chip unmounts and `requestAnimationFrame` stops completely—yielding **0% idle GPU usage** until you touch the controls again.
5. **Native-Resolution Wallpapers**: Exporting a snapshot spins up an isolated offscreen `WebGPURenderer` up to `3840 px`, renders 4 tiled linear-HDR Halton samples, blits to ACES Filmic sRGB, and copies synchronously into a downsampled JPEG matched to your display's physical aspect ratio.

---

## 3. Navigating Across 13 Orders of Magnitude

Standard 3D cameras break quickly on fractals: zooming into a microscopic spire with a fixed mouse speed stops working, and fixed-pivot trackballs lose track of surfaces once you step inside a hollow cavern.

### CPU `float64` Physics Parity (Zero GPU Readback Stalls)
GPU readbacks stall the WebGPU pipeline by tens of milliseconds. Instead, Fractal Diver mirrors all six fractal distance estimators—plus exact uniform quantization (`Math.fround`), slicer planes, and View Peel geometry—directly on the CPU in IEEE-754 `float64`. That gives instantaneous distance rays for every click, wheel tick, pinch, or drag gesture.

### Pointer-Centered Zoom & Collision-Cushioned Pan
- **Powers-of-Ten Focusing**: Scrolling or pinching casts a CPU ray under your cursor (`probeRay64`), adjusts zoom speed dynamically to stay proportional to distance from the surface under your pointer, steers gently toward off-center edges if you zoom near empty space, and smoothly cushions into the hardware precision floor at $10^{13}\times$.
- **Depth-Locked Panning**: Dragging to pan translates the eye in the camera plane locked to picked scene depth, applying a smooth Lipschitz wall cushion so panning glides around ribs instead of punching accidentally into walls.
- **Macro Recentering**: Zooming out toward overview magnification on finite worlds gently pulls the focus anchor back toward the center of the fractal sculpture.

### Context-Aware 4-Regime Auto-Orbit
When you drag to rotate in **Inspect** mode, `resolveOrbitSession` automatically picks the most natural pivot for where you are looking:
1. **Turntable (Macro Exterior)**: Smooth, bump-free orbit centered on the whole sculpture from outside.
2. **Surface (Close Exterior)**: Casts hole-safe framing rays around your crosshair so orbiting over narrow gaps pivots smoothly around the nearby surface instead of flinging into space behind it.
3. **Cavity (Inside Hollow Interiors)**: Measures surrounding wall clearances in all directions to anchor a room-scale pivot in front of the camera and glides smoothly along curved interior walls without clipping.
4. **Look (`Alt+Drag` / Fly Mode)**: Free 360° rotation directly around the camera eye.

To keep back-and-forth inspection predictable even in hole-filled fractals like the Apollonian Gasket, consecutive exterior (`Turntable` / `Surface`) drags reuse the same world orbit anchor until you pan, zoom, dive, change settings/slicer, or turn sharply off-center, and gentle grazing contact against nearby walls or slice planes recovers cleanly back toward that anchor when you reverse direction.

### Wide-Angle Fly Mode
Switching to **Fly** (`M`) widens the virtual camera lens (and automatically scales continuous shader detail via `focalOctaves` so nothing looks blurrier), converts canvas drags into direct 360° Free-Look, and turns `+`/`−` controls into **Fwd** / **Back** thrusters whose forward, backward, and strafe speeds pace smoothly to visible chamber depth rather than locking to close-wall focus scale, with near-clip protection and seamless pass-through across hollow crusts and slicer cuts.

---

**Continue Reading:** [Fractal Math & Rendering →](./FRACTAL_MATH_AND_RENDERING.md) · [Architecture Guide →](./ARCHITECTURE.md)
