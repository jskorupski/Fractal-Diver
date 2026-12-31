# WebGPU Performance & Deep-Zoom Camera Guide

This guide explains how Fractal Diver stays smooth across phones, laptops, and desktop GPUs—and how its camera system handles smooth interaction across **13 orders of magnitude** without waiting on GPU readbacks.

> **Looking for exact thresholds and code identifiers?** See [`.agents/references/camera-and-perf-spec.md`](../.agents/references/camera-and-perf-spec.md). For fractal distance math and shader internals, read [`FRACTAL_MATH_AND_RENDERING.md`](./FRACTAL_MATH_AND_RENDERING.md).

---

## 1. One Renderer for Phones, Laptops, and Desktop GPUs

A mobile GPU on cellular power and a discrete desktop workstation differ by more than $10\times$ in shader throughput and memory bandwidth. Hard-coding one quality setting either freezes phones or underuses desktop monitors.

At WebGPU initialization, Fractal Diver inspects limits and features already present on the active adapter and device—without creating a second heavyweight GPU adapter—and assigns one of three profiles (`mobile-low`, `mobile-high`, or `desktop-high`). Each profile sets:

- **Target interactive frame time**: `30 FPS` (`33.3 ms`) on mobile/integrated profiles, `45 FPS` (`22.2 ms`) on high-core desktop GPUs.
- **Per-slice work budget** for background refinement (`22–28 ms`) so WebGPU frames never block browser scrolling, touch response, or trigger GPU watchdog timeouts.
- **Pixel-budgeted resolution caps** (including tighter deep-zoom budgets when emulated `df64` precision is active, and a `0.375×` mobile / `0.5×` desktop minimum interactive floor on high-DPI viewports so heavy scenes can always shed resolution during rapid drags).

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
- **Spike filtering & async GPU probing**: A short warmup plus a 2-frame heavy-stall guard ignores one-off OS/compositor hiccups before stepping quality down, while `gpuProbePending` prevents unprobed vsync ticks (`~16.7 ms` `rawDelta`) from clearing stall counters while async `queue.onSubmittedWorkDone()` timing is still in flight.
- **Cold-start sizing & zero-churn hot paths**: Heavy mobile worlds and any deep-zoom entry (including deep Mandelbulb while keeping macro `f32` Mandelbulb crisp at `1.0×`) start interaction at a lightweight resolution floor (`0.5×` interactive scale), `df64` materials allocate lazily with reused `1×1` warmup targets and concurrent startup accuracy + paired `FMA`-vs-`SPLIT` kernel probing, `WeakMap` caches skip redundant uniform matrix/color/config writes, `CameraSmoother` reuses frame scratch structs, and pointer-up static frames skip duplicate direct renders.
- **Least-destructive shedding ladder**: If smoothed frame times miss the target budget, the controller sheds **DPR resolution** in quantized `0.25×` steps first (stopping at `0.50×` before entering the emergency `0.375×` / `0.25×` rungs, draining 2 queued GPU frames and invalidating in-flight probes on resize so a single transient lag spike never cascades down, with a fast `1 s` emergency recovery holdoff below `0.50×`, hysteresis-cleared 1-rung-at-a-time upward recovery with `400 ms` settle cooldown, and `2 s–8 s` backoff at higher rungs so sharpness never pumps up and down rapidly), before trimming max grazing step counts, relaxing surface threshold $\epsilon$ cleanly toward pixel-bounded caps, and finally hitting per-fractal emergency iteration floors.
- **Sticky pixel-safe deep-zoom fallback valve**: On mobile tiers running lean bitwise `SPLIT` `df64`, interactive budgets tighten (`240k`/`320k` px with an emergency `0.1875×` DPR rung and `0.75×` step floor down to `36` steps). If `df64` shading still exceeds the frame budget across all 4 tiers, a temporary 15-second fallback lets drags render in relative `f32` below $10{,}000\times$ magnification—or up to $80{,}000\times$ at `<= 0.375×` DPR on `SPLIT` mobile GPUs for `f32`-stable worlds (strictly excluding **Julia Set**)—and restores full `df64` the instant you pause.

### Refining Silently & Halting at Rest
The moment you stop moving, the visual experience shifts seamlessly into maximum fidelity:
1. **Path-Independent Quality**: Settled quality targets (iterations, step count, epsilon) depend strictly on your GPU tier—not on whether the previous drag had to drop resolution temporarily.
2. **Scissor Tiling & Non-Vsync Pacing**: Instead of degrading image sharpness immediately on complex frames, heavy frames pre-split Sample 0 and slice the screen into horizontal WebGPU scissor bands (`2, 4, 8, 16, or 32` slices per sample) paced by `queue.onSubmittedWorkDone()` and woken via `MessageChannel` between `48 ms` `requestAnimationFrame` breathers (cancelled immediately on idle lock or new input), decaying `lastSettledTileCount` rapidly when slices finish comfortably under budget.
3. **Zero-Flash Swapchain Resize**: If settled resolution is sharper than interactive resolution, the swapchain stays at the crisp interactive buffer until the first full-frame settled sample (Sample 0) completes in an offscreen target, swapping onscreen in a single flicker-free blit.
4. **Progressive Halton Multi-Sampling & Zero-Idle Lock**: Subsequent passes jitter sub-pixel coordinates along a low-discrepancy Halton sequence into floating-point ping-pong targets (`AccumScheduler`) to antialias sub-pixel filaments and converge ambient occlusion. If settled refinement runs longer than 250 ms (common on mobile WebGPU GPUs), a compact indeterminate **Refining** Folio status chip fades in above the dock using CSS compositor animations until all GPU work finishes. Once converged, the chip unmounts and `requestAnimationFrame` stops completely—yielding **0% idle GPU usage** until you touch the controls again.
5. **Native-Resolution Wallpapers**: Exporting a snapshot dynamically loads `screenshot.ts`, spins up an isolated offscreen `WebGPURenderer` capped at `min(3840 px, maxTextureDimension2D)` (reusing the verified `FMA`/`SPLIT` kernel flag without launching a competing probe while pending), renders 4 tiled linear-HDR Halton samples (yielding via `MessageChannel` every 3 strips in `df64`, guarded by queue-sync and `toBlob` timeouts), matches Fly-mode focal length to the export aspect ratio, blits to ACES Filmic sRGB, copies synchronously into a downsampled JPEG matched to your display's physical aspect ratio (offering a fresh-gesture **Wallpaper Ready** save prompt on slow iOS Safari renders), and immediately releases temporary canvas backing stores on teardown.

---

## 3. Navigating Across 13 Orders of Magnitude

Standard 3D cameras break quickly on fractals: zooming into a microscopic spire with a fixed mouse speed stops working, and fixed-pivot trackballs lose track of surfaces once you step inside a hollow cavern.

### CPU `float64` Physics Parity (Zero GPU Readback Stalls)
GPU readbacks stall the WebGPU pipeline by tens of milliseconds. Instead, Fractal Diver mirrors all six fractal distance estimators—plus exact uniform quantization (`Math.fround`), slicer planes, `Invert Cut Side` sign flipping (`slicerInvert`), and View Peel geometry—directly on the CPU in IEEE-754 `float64` using precompiled `prepareFractalDE64` evaluators, `WeakMap`-cached camera state reads (`readCameraState`), and pre-throttled touch / `deltaMode === 2`-gated wheel event handling (with calibrated Firefox line-mode and `ctrlKey` trackpad pinch scaling, `ctrlKey` zoom blocking over HUD panels, isolated mouse/touch and active-button drag state, and deadzone-free pinch & 2-finger pan locks). That gives instantaneous distance rays for every click, wheel tick, pinch, or drag gesture.

### Pointer-Centered Zoom & Collision-Cushioned Pan
- **Powers-of-Ten Focusing**: Scrolling or pinching casts a CPU ray under your cursor (`probeRay64`), adjusts zoom speed dynamically to stay proportional to distance from the surface under your pointer (reusing `deCand` across slicer checks), steers gently toward off-center edges if you zoom near empty space, and smoothly cushions into the hardware precision floor at $10^{13}\times$.
- **Depth-Locked Panning**: Dragging to pan translates the eye in the camera plane locked to picked scene depth, applying a smooth Lipschitz wall cushion so panning glides around ribs instead of punching accidentally into walls.
- **Macro Recentering**: Zooming out toward overview magnification on finite worlds gently pulls the focus anchor back toward the center of the fractal sculpture.

### Context-Aware 4-Regime Auto-Orbit
When you drag to rotate in **Inspect** mode, `resolveOrbitSession` automatically picks the most natural pivot for where you are looking (while inside-only checks pass `{ isInsideOnly: true }` to skip unnecessary surround ray casts):
1. **Turntable (Macro Exterior)**: Smooth, bump-free orbit centered on the whole sculpture from outside.
2. **Surface (Close Exterior)**: Casts hole-safe framing rays around your crosshair so orbiting over narrow gaps pivots smoothly around the nearby surface instead of flinging into space behind it.
3. **Cavity (Inside Hollow Interiors)**: Measures surrounding wall clearances in all directions to anchor a room-scale pivot in front of the camera and glides smoothly along curved interior walls without clipping (`SlideOrbitCache`).
4. **Look (`Alt+Drag` / Fly Mode)**: Free 360° rotation directly around the camera eye.

To keep back-and-forth inspection predictable even in hole-filled fractals like the Apollonian Gasket, consecutive exterior (`Turntable` / `Surface`) drags reuse the same world orbit anchor until you pan, zoom, dive, change settings/slicer, or turn sharply off-center, and gentle grazing contact against nearby walls or slice planes recovers cleanly back toward that anchor when you reverse direction.

### Wide-Angle Fly Mode
Switching to **Fly** (`M`) widens the virtual camera lens (and automatically scales continuous shader detail via `focalOctaves` so nothing looks blurrier, re-syncing interior detection on mode switch), converts canvas drags into direct 360° Free-Look, cancels active thruster holds immediately on Fit/Undo/Redo/Reset/Zoom jumps, and turns `+`/`−` controls into **Fwd** / **Back** thrusters whose forward, backward (skipping redundant forward rays at macro scale `D >= homeD`), and strafe speeds pace smoothly to visible chamber depth rather than locking to close-wall focus scale (with matched `0.30×` surgical pacing under View Peel), with near-clip protection and seamless pass-through across hollow crusts and slicer cuts.

---

**Continue Reading:** [Fractal Math & Rendering →](./FRACTAL_MATH_AND_RENDERING.md) · [Architecture Guide →](./ARCHITECTURE.md)
