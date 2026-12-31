# Fractal Mathematics & WebGPU Rendering Guide

This guide introduces the mathematics and rendering techniques that power Fractal Diver. It is written for developers, graphics learners, and math enthusiasts who want to understand **how** real-time 3D fractals work from the ground up—starting from basic sphere tracing and building step-by-step to $10^{13}\times$ precision and real-time shader optimizations.

> **Looking for compact technical reference tables?** If you are writing shader code or using an AI coding assistant, see [`.agents/references/shader-math-spec.md`](../.agents/references/shader-math-spec.md).

---

## 1. Drawing Infinite Fractals Without Triangles

Traditional 3D graphics engines represent objects as meshes of flat triangles. A true 3D fractal has infinite surface detail at every magnification, so no triangle mesh can capture it—zooming in would quickly expose blocky polygon edges.

Instead, Fractal Diver represents every fractal implicitly with a **Distance Estimator (DE)**: a mathematical function $\text{DE}(p)$ that takes any 3D point $p$ in space and returns a guaranteed safe distance to the nearest part of the fractal surface.

To render each pixel on your screen cleanly from the camera:

```text
Camera Eye ──(step d0)──▶ p1 ──(step d1)──▶ p2 ──(step d2)──▶ Surface Hit!
                           (safe empty spheres guaranteed to contain no geometry)
```

1. **Cast a ray** forward from the camera through the pixel.
2. **Ask $\text{DE}(p)$** how far away the fractal is from the current point $p$.
3. **Advance along the ray** by that safe step distance—since $\text{DE}(p)$ guarantees nothing lies closer than that radius, the ray can safely skip empty space in large bounds.
4. **Stop when the distance shrinks below a tiny surface threshold** ($\epsilon$), compute surface curvature (normals) and lighting, and shade the pixel.

This algorithm is called **sphere tracing** (or raymarching). Because distance estimators evaluate pure formulas per pixel rather than reading stored vertices, zooming ten billion times tighter simply evaluates the same formula on smaller coordinates.

---

## 2. Six Worlds, Four Mathematical Families

The six fractals in Fractal Diver span four distinct mathematical families, which is why each behaves differently as you sculpt or zoom into it:

1. **Escape-Time Hypercomplex Polynomials (`Mandelbulb`, `Julia Set`)**
   - Just as the classic 2D Mandelbrot and Julia sets iterate $z \leftarrow z^2 + c$ in complex numbers, the **Mandelbulb** transforms 3D spherical coordinates by raising radius to an exponent (**Power**) and multiplying polar/azimuth angles, while the **Julia Set** iterates quaternion squaring around a fixed 4D seed vector sliced cleanly into 3D space.
   - Because points either stay trapped forever (forming the fractal interior) or escape to infinity, their distance estimates use a derivative-tracked **Hubbard–Douady potential** ($\frac{r \ln r}{|\nabla r|}$). Both worlds can also form hollow interior chambers that you can fly right into.
2. **Geometric Folding Iterated Function Systems (`Menger Sponge`, `Sierpinski Tetrahedron`)**
   - Instead of squaring polynomials, IFS fractals fold space across symmetry planes—absolute-value reflection planes for the cubic **Menger Sponge**, and diagonal planes ($x+y<0$, $x+z<0$, $y+z<0$) for the **Sierpinski Tetrahedron**—then scale and shift away from symmetry centers.
   - Because every fold preserves Euclidean geometry away from creases, both yield **exact** or nearly exact geometric distances right up to sharp edges.
3. **Hybrid Box & Sphere Folding (`Mandelbox`)**
   - The **Mandelbox** combines cube clamping (`clamp(z, -1, 1) * 2 - z`) with a conditional spherical inversion inside **Min Radius** and **Fixed Radius** shells before scaling. That mixture produces architectural beams, bridges, and vaulted canyons depending on **Scale** and **Min Radius**.
4. **Kleinian Sphere-Inversion Lattices (`Apollonian Gasket`)**
   - The **Apollonian Gasket** repeats infinite 3D lattice wrapping (`fract`/`mod`) paired with 3D sphere inversions, creating endless packed tangencies of spheres and arches stretching infinitely in all directions.

Every sculpting control in the **Form** tab feeds directly into these iteration transforms, bounded carefully so fractals morph coherently without blowing up numerically.

---

## 3. Breaking the 32-Bit Precision Wall ($1\times$ to $10^{13}\times$)

Most GPU shaders run exclusively in standard 32-bit floating-point (`f32`), which stores about **7 decimal digits** of precision (~24 mantissa bits). That creates two hard walls as you zoom deeper:

- **Wall 1 (~500× magnification)**: If the camera sits near `x = 1.0` and steps along tiny increments of `0.00001`, storing the camera position separately and subtracting it inside the shader loses low bits to floating-point rounding—causing geometry to jitter like shaking jelly blocks.
- **Wall 2 (~2,400× magnification)**: Even with relative subtraction fixed, steps smaller than `1e-7` collide with the spacing between consecutive 32-bit floats. Normals quantize into blocky cubes and rays stop moving cleanly.

Fractal Diver breaks past both walls—all the way to **$10^{13}\times$ magnification**—using a four-layer precision strategy:

### Step A: Camera-Relative Coordinates (`f32` Regime)
For overviews and moderate zooms (`< 2,400` demand), the CPU keeps the camera's true eye position in full 64-bit precision (`float64`), splits each coordinate into coarse and fine `f32` parts (`originHi + originLo`), and asks the GPU to evaluate points **centered on the eye**. Nearby surfaces sit near `(0, 0, 0)` where 32-bit floats have maximum density, giving crisp frames at high speed.

### Step B: Dual-Precision Hysteresis & Double-Float Math (`df64`)
When $\text{zoom} \cdot \max(1, |p_x|, |p_y|, |p_z|)$ crosses **`2,400`** (and dropping back only below **`1,800`** so boundaries never flicker), Fractal Diver switches seamlessly to **emulated double-float arithmetic (`df64`)**:
- Every deep-zoom coordinate is carried as a **pair of 32-bit floats** `(hi, lo)`, reconstructing **~48 bits (~14.5 decimal digits)** of mantissa using classic error-free floating-point transforms (Knuth's `TwoSum` and Dekker's `TwoProd`).
- Three `f32` limbs (`originHi`, `originLo`, `originSub`) travel from CPU to GPU so all 53 bits of the CPU's `float64` eye coordinate arrive losslessly.

### Step C: Guarding Against Fast-Math Compilers & Broken Hardware `FMA`
Emulated multi-precision arithmetic relies on statements like `(a + b) - a` returning exact rounding error residuals—not zero! Aggressive GPU shader compilers (such as macOS Metal's `-ffast-math` / `-ffinite-math-only` and fast transcendental lowering across Vulkan/DXC drivers) can fold unbarriered subtraction tails across limbs, contract initial `log`/`atan2` guesses differently across call sites, lose precision in `pow`/`exp2`/`log`, or strip `NaN` checks unless explicitly guarded:
- Fractal Diver loads an opaque zero guard from a uniform buffer (`zeroMask`) and XORs floating-point bits via `dfBarrier` at every error-free sum, product, split partial difference, modular fold remainder, and transcendental initial guess so compilers cannot reassociate or cancel rounding tails away, alongside IEEE-754 integer bitmask `NaN`/`Inf` checks, flush-to-zero-safe sign checks, and exact bit-constructed power-of-2 scaling in `dfExp`/`dfLog` verified directly on live WebGPU via `npm run probe:perf`.
- Even more subtly, hardware `fma(a, b, -p)` (Fused Multiply-Add) should compute exact product errors in 2 instructions—but several mobile Vulkan GPU drivers (verified on Qualcomm Adreno 750) **double-round** `fma()` inside WGSL, corrupting the low bits completely. At WebGPU startup, Fractal Diver dispatches a 1-thread compute self-test concurrently when booting in `f32`: double-rounding drivers immediately stay on the lean bitwise 12-bit split fallback (with hoisted scalar splits in `df3Mul*` / `tfMulF32`, pre-split `zx` in Julia, and a collapsed single-check `dfBoxFold1` in Mandelbox), while GPUs that pass exact accuracy run a brief paired `FMA`-vs-`SPLIT` timing micro-bench and select whichever verified kernel is faster (picking `SPLIT` when `>= 10%` faster, as observed on Apple Metal).

### Step D: 72-Bit Triple-Float Folding (`Menger Sponge`)
Even 48 bits (`df64`) lose modulo phase alignment on the Menger Sponge past $10^{10}\times$ magnification, because every folding layer multiplies coordinates by ~3.48×. For Menger deep zoom, Fractal Diver packs all three eye limbs into **72-bit triple-float (`tf`)** numbers before performing exact range-reduced modular folding (plus a 1-axis `TF72` slicer path that avoids expanding all three axes into `df3` coordinates)—keeping cubic arches razor-sharp all the way to $10^{13}\times$.

---

## 4. Making Real-Time Raymarching Fast & Artifacts-Free

High-precision distance math is expensive on mobile and integrated GPUs, so Fractal Diver pairs it with several raymarching refinements:

### Smooth Detail Blending (Zero LOD Popping)
A raymarcher only needs enough fractal iterations to resolve features visible inside a single pixel's viewing cone. As you zoom in or look at closer foreground edges, the required detail depth rises continuously (`coneOctaves`). Fractal Diver blends adjacent integer iteration counts smoothly with `smoothstep` and includes a lens-angle term (`focalOctaves`) so widening the camera to Fly mode keeps crisp detail everywhere without sudden "popping" transitions.

Crucially, settled and `f32` pixel-cone thresholds keep a **minimum virtual height anchor (`max(720, height * focal)`)** so overview shapes never swell during drags, while **low-DPR interactive `DF64` drags** (`uniformInteracting > 0.5 && uniformPrecisionMode == 1`) scale `pixelScale` down to `max(120, height * focal)` and bias `coneOctaveBase` by `clamp(log2(effectiveResFocal / 720), -2.5, 0)` so mobile `DF64` drags match actual rendered pixel resolution without wasting sub-Nyquist octaves.

### Adaptive Over-Relaxation, Bounding-Sphere Early-Out & Dynamic Slope Tracking
Before entering the raymarching loop, finite fractals (`0..4`) test the ray against a padded **bounding sphere** (`boundRadiusWgsl`), immediately returning sky on misses and tightening the escape horizon without changing any surface hit distance or step count. Exact distance functions (**Menger** and **Sierpinski**) allow standard sphere tracing with modest **over-relaxation** (`omega > 1`), stepping slightly farther than the safe radius and taking one step back if an overshoot happens—and Menger adds a monotonic early-out once remaining scale cuts cannot raise `d` further.

Polynomial and fold-based fractals (**Mandelbulb**, **Julia**, **Mandelbox**) are **conservative** estimators: deep in crevices, their estimator drops to `0.25–0.45×` true Euclidean distance, forcing rays to crawl in hundreds of tiny steps. Fractal Diver tracks the observed ray-to-surface slope $\frac{|d_{\text{prev}} - d|}{\Delta t}$ dynamically as the ray marches—gradually relaxing step size down toward a per-fractal safety floor (`minLip`) across long open corridors while snapping instantly back to safe `1.0×` steps on steepening corners. **Apollonian** uses `minLip = 1.0` with conservative twist/shift-damped raymarch stepping (`0.72×`) so unsigned sphere-inversion spire tips stay solid without step-phase slicing. Rays that run out of steps right after grazing a foreground edge check their closest recorded angular approach (`bestRatio`), closing tiny pinholes cleanly against the background.

### Sierpinski Conservative Early Escape, Tetrahedral Leaf SDF & Octave-Bandpass Color
Classic tetrahedral IFS loops keep transforming escaped points all the way out to radius $10{,}000$ (`dot(z, z) > 1e8`), burning up to ~80% of inner iterations on empty sky or grazing rays, and terminate in `length(z)` point-cloud approximations with raw binary fold-count coloring. Fractal Diver bounds the attractor with $r_{\text{attr}} = \sqrt{2 + \text{clamp}(\text{apexStretch}, 0.5, 1.5)^2} \le 2.062$ (using an intentional GPU LOD bailout of `256` interactive / `4096` settled / `1e8` zero-cone `bailR2` plus zero-iteration exterior skip at $|z| > 3$, versus the full CPU `float64` reference `1e12`), terminates non-escaped leaves on an exact flat-faceted **tetrahedral plane SDF** intersected with $r_{\text{attr}}$, fades iterations smoothly via incremental `log2S` and cone-gated `exp2`/`smoothstep` (shared across Menger, Sierpinski, and Mandelbox), and computes an **octave-bandpassed smooth fold/radial orbit trap** (`smoothstep` over fold planes weighted to screen-space features) so surfaces show crisp, speckle-free 3D facets across both macro overviews and deep zooms.

### Fast Drag Shading, Per-Fractal Specialization & Linear HDR
- **Per-Fractal Specialization, Dead-Helper Pruning & Register Reduction**: Rather than compiling all six distance estimators into one large megakernel per precision regime, the WGSL assembler strips unrelated fractal kernels, unused precision helpers (`hubbardDouadyDist*`, `makePointDf`, `dfSinCos`/`dfExp`/`dfLog`/`dfAtan2`/`dfComplexPowInt`), and unneeded over-relaxation stepper state (`localLip`/`prevStepRadius` omitted for Menger & Sierpinski; `wasOverRelaxed`/`relaxCooldown` omitted for Apollonian) per `fractalId` (`assembleFractalShader({ fractalId })`), while reusing `hitNormal` in place, unifying `loopIter`, tracking `derivSq` in both `f32` and `df64` Julia (with `r2 < 1e-36` underflow protection and hoisted `dfSplitScalar` / `dfMulPreSplit` / `dfSqrPreSplit` splitting `zx` once per iteration in `SPLIT` mode), deferring exterior `pLen` `sqrt` in Mandelbulb/Julia, fast-filtering `df64` Sierpinski fold-plane signs before `dfAdd`, gating Mandelbox `df3DotSelf` to the sphere-fold annulus, hoisting Menger `TF72` scale splits and monotonic early-out constants, and removing redundant `length`/`df3Length` calls—keeping mobile GPU register pressure minimal so wave occupancy stays high.
- **Motion vs. Rest Shading Parity**: During drags, escape-time fractals (**Julia Set**, **Mandelbulb**) keep interactive iteration floors and zoom-scaled `df64` ceilings (`uniformLog2Zoom` + `effectiveSettle`) aligned with settled baselines so deep spiral valleys retain 3D canyon structure instead of collapsing into flat interior slabs under mobile GPU load. Both interactive and settled passes use symmetric 4-tap tetrahedral surface normals (matching the normal cone to the hit cone during interactive `DF64` drags, and keeping `0.25×` at rest and in `f32`). To cut drag cost without flashing crevices bright white—or darkening flat slicer cut-faces—interactive `DF64` skips the extra `phase == 5` AO tap and substitutes a cut-face-aware zero-DE orbit-trap proxy (`mix(0.74, 0.96, clamp(hitOrbitTrap, 0.0, 1.0))` on open surfaces and cavities, and `mix(0.92, 1.0, clamp(hitOrbitTrap, 0.0, 1.0))` on flat slicer cut-faces facing empty cut-away air—covering both `phase == 6` analytic shortcuts and `phase == 4` cut-plane fallbacks); settled and `f32` passes keep 1-tap cavity AO—evaluating a deterministic midpoint probe (`0.045 * aoDistScale`) during `f32` drags and switching to Interleaved Gradient Noise (IGN) jittered probes once still to refine soft occlusion across accumulated frames.
- **Cross-Section Slicer & View Peel**: World `X / Y / Z` planes and camera-relative **View Peel** fast-forward rays right across empty cut space (`Slicer Ray-Skip`), skip per-step fractal DE evaluation whenever `phase == 0` samples fall inside the cut-away half-space (with `skippedSlicer` preventing skipped air from polluting `lastDist`/`bestRatio` exhaustion fallbacks), keep 72-bit precision in Menger's 1-axis `TF72` slicer by subtracting `slicerOffset` before adding the 3rd limb `oSubA` and ray offset, and shade flat cut interiors analytically without finite-difference probes (`phase == 6`).
- **Single-Pass Linear HDR → ACES Filmic**: Shaders write unclamped scene-referred linear HDR color into floating-point accumulation targets (intentionally keeping escaped sky rays at `skyColor` without fog blending) and apply Three.js `ACESFilmicToneMapping` + sRGB conversion once on final display, preserving bright specular highlights and smooth anti-aliasing.

---

**Continue Reading:** [GPU Performance & Camera Physics →](./GPU_PERFORMANCE_AND_CAMERA.md) · [Architecture Guide →](./ARCHITECTURE.md)
