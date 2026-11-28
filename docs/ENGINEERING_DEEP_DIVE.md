# Fractal Diver — Fractal Math & WebGPU Engineering Deep Dive

A human-oriented technical companion to the [README](../README.md) for graphics programmers, shader authors, and fractal mathematics enthusiasts. It explains the intuition, mathematical invariants, and WebGPU optimization trade-offs behind Fractal Diver's real-time renderer and camera physics.

> **Reference Specs**: For exact per-fractal constants, uniform tables, and state-machine thresholds, see [ARCHITECTURE.md](./ARCHITECTURE.md), [SHADER_MATH.md](./SHADER_MATH.md), and [CAMERA_AND_PERFORMANCE.md](./CAMERA_AND_PERFORMANCE.md).

---

## 1. Breaking the `float32` Wall: Precision to $10^{13}\times$

Standard GPU raymarching lives in IEEE-754 single precision (`binary32`), whose 24-bit mantissa (~7.2 decimal digits) begins stair-stepping surfaces around $10^3\times$–$10^4\times$ magnification and collapses completely once adjacent pixels span less than an ULP at world coordinates around unity. Rather than switching everything blindly to slow emulated 64-bit arithmetic, Fractal Diver spans **13 orders of magnitude** through a layered precision pipeline:

1. **Canonical `float64` Camera State & 3-Limb Eye Splitting**:
   The CPU maintains the eye position in full 53-bit `float64` alongside a unit orientation quaternion and signed log-scale `focusDist` (`D`). Before uploading uniforms, `splitVec3To3Limbs` decomposes each coordinate $p = p_{\text{hi}} + p_{\text{lo}} + p_{\text{sub}}$ into non-overlapping `f32` limbs so all 53 mantissa bits survive transport across standard WGSL `vec3<f32>` buffers.
2. **Dual-Regime Precision Switching with Hysteresis**:
   `computePrecisionMode` tracks $\text{precisionDemand} = \text{zoom} \cdot \max(1, |p_x|, |p_y|, |p_z|)$ and transitions between fast camera-relative `f32` (`originHi + (originLo + deltaFrac)`, cancelling floating-point subtraction loss) and full `df64` / `tf` using `[1800, 2400]` hysteresis so zooming near the boundary never flickers between kernels.
3. **72-Bit Triple-Float (`tf`) Modular Folding for Menger Sponge**:
   Pure double-float (`df64`, ~48 bits) still loses alignment past $10^{10}\times$ when coordinates pass through repeated modulo/box folds (`Menger Sponge`). For Menger, three `f32` limbs (~72 effective bits) flow into exact range-reduced modular folding (`tfMengerFoldCoord`), with `Phase Shift` folded directly into the base offset so deep-tunnel walls remain razor-sharp down to `MIN_FOCUS_DIST = 5e-13`.
4. **Hoisted Compiler Barriers & Runtime Hardware `FMA` Detection**:
   Shader compilers aggressively optimize error-free transforms like `(a + b) - a` back into `b` under fast-math rules unless guarded. Each `df64` evaluation hoists a single opaque `zeroMask: u32 = bitcast<u32>(abs(uniformZeroGuard))` loaded from a uniform buffer, turning every `dfBarrier` into a single XOR rather than per-op math. On top of that, hardware `fma(a, b, -p)` cannot be trusted blindly: some mobile Vulkan drivers (empirically verified on Qualcomm Adreno 750) double-round WGSL `fma()`, destroying exact 48-bit error residuals. At startup, `probeHardwareFmaKernel(device)` runs a 1-thread compute self-test checking IEEE-754 RNE/RTZ residual reconstruction across four non-trivial products: verified GPUs lazily swap to a 2-op hardware-`fma` pipeline (`getRenderFractalDf64(true)`), while double-rounding drivers safely stay on a lean 12-bit/12-bit bitwise `SPLIT` fallback (surfaced cleanly in the `DebugPanel` kernel badge).

---

## 2. Raymarching & Distance-Estimator Optimizations

Deep 3D fractals combine razor-thin filaments, non-Euclidean conservative distance estimators, hollow interiors, and expensive escape loops. Six core techniques keep frame times interactive without compromising converged quality:

1. **Continuous Pixel-Cone Detail (`coneOctaves`)**:
   Instead of stepping iteration counts discretely as zoom crosses integers (which causes jarring geometric "popping"), the shader computes a continuous octave count from `log2Zoom`, perspective `focalOctaves = log2(focalLength / 1.5)`, and ray distance `log2(5.0 / max(0.25, totalDist))`. Adjacent integer iterations blend via `smoothstep`, while an interior detail cone exit avoids evaluating unnecessarily deep folds once a feature shrinks sub-pixel. Crucially, `pixelScale = 1.0 / max(720.0, resolution.y * focalLength)` anchors epsilon floors to virtual display density so low-DPR drag frames never inflate surfaces into blobby geometry.
2. **Local Lipschitz Over-Relaxation & Closest-Approach Hole Closure**:
   Exact Euclidean SDFs (`Menger`, `Sierpinski`) march with pure sphere tracing + standard over-relaxation (`omega` up to `1.35`–`1.50`). Polynomial/conservative DEs (`Mandelbulb`, `Julia`, `Mandelbox`, `Apollonian`), whose gradient magnitude near surfaces drops to $|\nabla \text{DE}| \approx 0.25\text{–}0.36$, track the observed ray slope $|d_{\text{prev}} - d| / \Delta t$ dynamically, relaxing `localLip` down toward per-fractal floors (`0.38`–`0.45`, or fold-aware `minLip` on `Mandelbox`) and cutting step counts ~25–33% while snapping immediately back to `1.0` with a `0.85 * dPrev` recovery step on overshoot or steepening. Parallel tracking of `bestRatio = dist / threshold` closes grazing silhouette holes when a ray exhausts `maxSteps` mid-air behind a foreground lobe, without inventing false sky hits.
3. **Sierpinski Conservative Early-Escape Bailout**:
   Classic tetrahedral IFS implementations loop up to `dot(z, z) > 1e8` before escaping, wasting ~60–80% of inner iterations on exterior and grazing rays after leaving the attractor. Because all vertices of the folded Sierpinski tetrahedron after any fold lie within radius $r_{\text{attr}} = \sqrt{2 + \text{clamp}(\text{apexStretch}, 0.5, 1.5)^2} \le 2.062$, exiting early at $|z|^2 > 256$ interactively (`|z|^2 > 4096` settled) and subtracting $r_{\text{attr}}$ from $|z|$ on early exit yields a strictly conservative lower bound $(|z| - r_{\text{attr}}) / s^k$ with zero overestimation—while restoring exact `1e8` CPU parity whenever `coneWorld == 0.0`.
4. **Interactive vs. Settled Divergence (`effectiveSettle` & Fast Normals)**:
   During motion (`effectiveSettle = 0`), every non-`tf` fractal scales down `df64IterCapWgsl` alongside interactive cone parameters (`kConeSierp`, `kConeMbox`, `kEscape`) and switches from 4-tap tetrahedral normals to 3-tap forward-difference normals anchored to the hit distance (`hitCenterSigned`, saving 25% of shading taps). When the camera settles, full 4-tap tetrahedral normals, 1-tap Interleaved Gradient Noise (IGN) hit-polarity ambient occlusion, and Halton sub-pixel jitter converge cleanly.
5. **Analytic Slicer Cut-Face Shortcut (`phase == 6`) & View Peel**:
   Slicing along world `X/Y/Z` or camera-aligned **View Peel** (`axis == 3`) skips rays in the cut-away half-space right at ray start. When a ray lands on the slicing plane deep inside solid geometry (`rawDist < -2 * normalEpsWorld`), normal evaluation short-circuits analytically to the plane normal—eliminating 3–4 full fractal DE evaluations per flat cut-face pixel.
6. **Single-Pass Linear HDR → ACES Filmic Parity**:
   WGSL emits pure scene-referred linear HDR (`clamp(rawColor * exposure, 0, 4) * fogFactor`) into `NoToneMapping` floating-point ping-pong accumulation targets (`HalfFloatType`, or `FloatType` on `desktop-high` with `float32-filterable`). Once accumulated, a single full-screen `textureLoad` pass renders to `ACESFilmicToneMapping` + `SRGBColorSpace`—preserving anti-aliased highlights cleanly with zero double tone mapping.

---

## 3. GPU Tiering, Progressive Tiling & Zero-Idle Lifecycle

Mobile SoCs, integrated laptop GPUs, and discrete desktop GPUs vary by more than an order of magnitude in ALU throughput and memory bandwidth:

- **Zero-Probe Tiering (`detectGpuTier`)**: Using only already-initialized adapter limits, features, and pointer/core hints (never calling `requestAdapter()` twice), Fractal Diver classifies devices into `mobile-low`, `mobile-high`, or `desktop-high` (`allowInteractiveF32Fallback`, `useFloat32Accum`, Halton sample budgets, slice budgets, and DPR pixel budgets down to a `0.5×` interactive floor on large desktop/Retina viewports under load).
- **4-Tier Interactive Shedding + `forceInteractiveF32` Valve**: After a 3-frame warmup and 2-frame compositing spike filter (`> 350 ms`), interactive adaptation sheds work strictly in least-destructive order: quantized `0.25×` DPR steps → raymarch steps → pixel-bounded epsilon → emergency iteration floor. Below $10^4\times$ magnification on mobile tiers, exhausted budgets trip a 15-second sticky `forceInteractiveF32` valve so dragging through dense `df64` views stays fluid without oscillating every stroke.
- **Tier-Deterministic Progressive Refinement & Zero-Idle Lock**: On release, settled quality targets (iterations, epsilon, steps) are picked strictly once per tier rather than inheriting lag from drag history. Horizontal scissor tiling (`K ∈ {1, 2, 4, 8, 16, 32}`) splits heavy frames under `device.queue.onSubmittedWorkDone()` pacing so the UI never freezes or triggers WebGPU TDR timeouts, while swapchain resizes defer atomically until Sample 0 finishes—preventing blank frames. Once converged, `requestAnimationFrame` halts completely (`0` idle GPU submits, `0` idle RAF ticks).
- **Native-Resolution Wallpaper Export (`screenshot.ts`)**: Captures run on an isolated offscreen `WebGPURenderer` sized up to `3840 px` on the longest edge using 4 Halton linear-HDR scissor-tiled samples and an immediate synchronous `ctx.drawImage(renderCanvas, ...)` right after the final blit before the WebGPU swapchain texture expires.

---

## 4. CPU `float64` Physics Parity & Automated Verification

- **Bit-Matched Navigation & 4-Regime Auto-Orbit**: Pure-TS `float64` evaluators (`src/fractals/cpu/*`, `Math.fround`-quantizing shader uniforms) power pointer-centered zoom (`probeRay64`), depth-locked pan with clearance cushioning, and context-aware `turntable` / `surface` / `cavity` / `look` dragging plus wide-angle `Fly` mode (`0.90` desktop / `0.70` mobile portrait focal length) without shader readback stalls.
- **Zero-Drift WGSL CPU Transpilation & Hardware WebGPU Probes**: `npm test` runs an in-memory Pratt-parser WGSL-to-JS compiler (`src/shaders/fractalEngine.test.ts`, verifying `f32Mode` rounding, `df64`/`72-bit tf` math, conservative bailout bounds, and build-time `wgslCompactPlugin` compaction across all four assembled production shaders), while `scripts/ui-probe.ts` and `scripts/perf-probe.ts` drive live headless Chrome Metal WebGPU sessions against production builds to catch GPU shader warnings, blackouts, offline `#v=` reload bugs, and FPS/idle regressions.
