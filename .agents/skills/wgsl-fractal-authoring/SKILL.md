---
name: wgsl-fractal-authoring
description: >-
  Author, modify, and debug dual-regime f32/df64/72-bit tf WGSL 3D fractal distance estimators,
  continuous pixel-cone LOD, over-relaxed raymarching loops, surface normals, 1-tap IGN AO,
  CSG slicing, and CPU WGSL unit tests in Fractal Diver. Use when adding a new fractal type,
  changing src/shaders/fractalEngine.ts, tuning fractal parameters in src/constants/fractals.ts, or
  diagnosing rendering artifacts such as clipping, precision drift, overshooting, blackouts, or GPU slowdowns.
---

# WGSL Fractal Authoring & Dual-Regime Shader Debugging

Follow this workflow whenever modifying `src/shaders/fractalEngine.ts`, `src/utils/cpuFractalDE.ts`, or `src/constants/fractals.ts`.

---

## 1. Checklist for Adding or Modifying a Fractal

1. **[`src/shaders/fractalEngine.ts`](../../../src/shaders/fractalEngine.ts)**:
   - Keep `export const renderFractal = wgslFn(...)` **first** with its exact 28-parameter signature (`struct df3`, `struct tf`, and helpers after).
   - **Mandatory Backtick-Only WGSL Fragments (`wgslCompactPlugin`)**: Keep **every** WGSL declaration, expression, and snippet in `src/shaders/fractalEngine.ts` inside backtick template literals (`` `...` ``), NEVER single- or double-quoted strings. `vite.config.ts` `wgslCompactPlugin` only compacts backtick literals — putting even a single WGSL identifier (e.g. `maxIterCap` or `df64FloorFrac`) in single quotes silently emits undeclared identifiers in production `dist/` while passing uncompacted dev tests! Enforced by the compacted-WGSL static scope + `f32Mode` audit in `src/shaders/fractalEngine.test.ts` and the live `dist/` DF64 smoke check in `scripts/perf-probe.ts`.
   - Implement both `get<Name>F32(...) -> vec2<f32>` (mode `0`, camera-relative) and `get<Name>Df64(...)` / `Tf(...)` (mode `1`, `df64` or 72-bit `tf`), returning `vec2<f32>(worldDistance, orbitTrapFactor)` (`0.0` cavities -> `baseColor`, `1.0` outer ridges -> `accentColor`).
   - Wire `params.x` = `focalLength` (`<= 0.1` defaults to `1.5`, smoothly widening in Fly mode to `0.90` desktop / `0.70` portrait mobile with hoisted `focalOctaves = log2(focalLength / 1.5)` folded into `coneOctaves`) and all three curated knobs (`params.y/z/w` = `param1/param2/param3`) identically across `getFractalDataF32` and `getFractalDataDf64`. Keep `makePointDf` sunk past the unsliced `fractalType == 1` Menger `tf` path and keep View Peel / World Slicer ray-skip `safeGap` tightened to `max(0.0005, 2.0 * effectiveEpsilon * tPlane / max(0.05, dir))`.
2. **[`src/utils/cpuFractalDE.ts`](../../../src/utils/cpuFractalDE.ts)**:
   - Add matching float64 `eval*64` (including all 3 knobs, quantizing `p1`/`p2`/`p3`/`slicerOffset` via `Math.fround` for exact `>= 1e6x` CPU↔GPU uniform parity) and `getItersPerOctave` slope so `probeRay64` pointer-zoom, 1:1 pan, Dive/Surface/Recentering, and surface-anchored orbit match the GPU shader up to `1e13x`.
3. **[`src/constants/fractals.ts`](../../../src/constants/fractals.ts)**:
   - Register in `FRACTAL_NAMES`, `FRACTAL_CONFIGS` (`minInteractiveSteps`, `interactiveSteps`, `settledSteps`, pixel-bounded `maxInteractiveEpsilon <= 0.002`, `min/default/max` iterations with deep-zoom headroom, `1.0` sensitivities, palettes, slicer), and `FRACTAL_PARAM_SPECS` (single source of truth for bounded slider labels/ranges/steps and derived `FRACTAL_PARAM_BOUNDS`).
4. **[`src/components/ParameterControls.tsx`](../../../src/components/ParameterControls.tsx)**, **[`src/shaders/fractalEngine.test.ts`](../../../src/shaders/fractalEngine.test.ts)**, **[`src/constants/fractals.test.ts`](../../../src/constants/fractals.test.ts)**, **[`src/utils/cpuFractalDE.test.ts`](../../../src/utils/cpuFractalDE.test.ts)**, **[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md)**, and **[`README.md`](../../../README.md)**:
   - Verify data-driven UI sliders render from `FRACTAL_PARAM_SPECS`, update CPU transpiler & 8-corner boundedness tests (`f32Mode`, `1e12x`, and 3-way `f32`/`df64`/`float64` non-default param parity), rely on `clampFractalParams` / silent drops in `src/utils/viewHistory.ts` for out-of-range hashes, and keep docs/tables in sync.

---

## 2. Mandatory Distance Estimator & Dual-Regime Safety Rules

- **Camera-Relative Dual Regime, Polar Safety & Deterministic Near-Lens Clip**: Never add geometry-avoidance camera pushback. Near-lens geometry starts at `totalDist = 0.25` (plus exact Slicer Plane Ray-Skip when `uniformSlicerEnabled > 0.5` and `startPlaneFrac < 0.0`); when `uniformSlicerEnabled < 0.5`, deterministic near-lens clipping passes cleanly through `minHitDist = 0.38` (`+max(0.05, dist)`) while keeping `stepCount > 0` separate from `stepIdx` and recording step-exhaustion fallback via `lastDist = 1e30`, `hasValidLastDist`, and `lastValidDist` (`mix(5.0, 12.0, effectiveSettle) * threshold` — tight `5.0x` interactively, `12.0x` settled). Use `f32ComplexPowInt` / folded `atan2(rho, abs(z.z))` with a unified `< 1e-18` origin guard in `getMandelbulbF32`/`getMandelbulbDf64` (never bare `acos(z.z / safeRadius)`) so polar spires keep full precision, keep `df64` interactive/settled step caps at `64`/`80` -> `136`/`160`/`180`/`240` (`Mandelbox` `4`, `Julia` `2` `64`/`160` & `f32` `settledSteps = 320`, `Apollonian` `5` settled `160`, `Mandelbulb` `0` `64`/`180` with `maxIterCap = mix(24.0, 38.0, effectiveSettle)` and `dfSqrt`-free `intPow == 8` fast path, default `80`/`240`), set non-Menger `df64FloorFrac` to `6.0 * maxOriginAbs * 7.105427e-15` (`1e-15` for Menger `tf`), restrict `df64MinConeWorld` (`12.0x`) to chaotic `df64` (excluding Menger `1` & Sierpinski `3`), keep Julia (`2`) `getItersPerOctave = 5.5` (`cpuFractalDE.ts` `getMaxCpuIters = 192`) and `df64` `maxIterCap = mix(160.0, 248.0, effectiveSettle)`, Sierpinski `kConeSierpDf = mix(10.0, 24.0, effectiveSettle)` / `maxIterCap` in `[64, 128]`, Mandelbox `df64` `maxIterCap` floored at `clamp(uniformLog2Zoom + 8.0, 32.0, 48.0)`, and guard `dfQuickTwoSum`/`dfTwoSum` (4 barriers)/QD `sloppyAdd` `dfAdd`/`df3Add`/runtime-probed `dfTwoProd`/`dfTwoSqr` (default lean 4/3-barrier bitwise-split `& 0xfffff000u` in `renderFractal`/`renderFractalDf64`, or 2-op hardware `fma(a, b, -p)` via `getRenderFractalDf64(true)` only after `probeHardwareFmaKernel(device)` verifies exact `p + r == a * b` reconstruction on the active GPU) with hoisted `zeroMask: u32 = bitcast<u32>(abs(zeroGuard))` XOR `dfBarrier` plus `df3DotSelf` (`dfSqr`) so `-ffast-math` cannot fold away error terms.
- **Hollow-Shell, Over-Relaxation, Hit-Polarity AO & Single-Pass Linear HDR**: Unsliced rays march `abs(signedDist)` with `omega = 1.35` (`0,1,4`) or `1.50` (`2,3,5`), disabled when `totalDist < 0.60`, `dist < threshold * 12.0`, or `relaxCooldown > 0`. On overshoot (`prevStepLength > (prevStepRadius + max(0.0, dist)) * 0.95 || prevSigned * signedDist < 0.0`), step back to `prevDist + 0.85 * prevStepRadius` while **preserving `(prevDist, prevSigned, hasPrev)`** and setting `relaxCooldown = 4`; gate secant crossings on `totalDist >= minHitDist && abs(prevSigned) < max(0.2, (totalDist - prevDist) * 2.0)` (advancing past `crossDist < minHitDist`). Keep `safeR = select(radius, max(0.25, radius), radius < 1.0)` and gate `kEscape` early exits on `radius > 2.0` (`r2Approx > 4.0` in `getJuliaDf64`, reusing `zx2`/`zy2`/`zz2` squares with exact `* 2.0` shifts in a `dfSqrt`-free loop) in Mandelbulb & Julia. Keep `dfComplexPowInt` & Apollonian (`5`) power-of-2 fold shifts in `getApollonianDf64` and exact period-2 cycle early exit (`!hasTwist && !hasShift && i < n - 1 && maxFolded < 0.9995 && maxInv < 0.9995`). Evaluate 1-tap IGN AO using hit polarity (`ddWorld = max(0.0, data.x * hitSign)`) so hollow-shell interiors don't invert occlusion, and emit linear HDR (`clamp(rawColor * 1.35, vec3(0.0), vec3(4.0)) * fogFactor`, with no manual shader ACES curve) so Three.js applies `ACESFilmicToneMapping` once on blit/display.
- **Exterior Bounding-Sphere & Critical-Point Clamps**: Multiply fractal-space bounds by `zoomScale = exp2(uniformLog2Zoom)`: `max(-2.0 * zoomScale, min(rawWorld, (pLen - 2.05) * zoomScale))` (`pLen > 2.2`) / `clamp(rawWorld, -2.0 * zoomScale, 2.5 * zoomScale)` (`pLen <= 2.2`) in `mandelbulbFinalDist`, and `max(-2.0 * zoomScale, min(rawWorld, (pLen - 1.8) * zoomScale))` (`pLen > 2.0`) / `clamp(rawWorld, -2.0 * zoomScale, 2.5 * zoomScale)` (`pLen <= 2.0`) in `juliaFinalDist`; keep Mandelbox bailout at `1e4` with `!didIter` outer-sphere (`lenD - 20.0 * exp2(log2Zoom)`) fallback in `f32`/`df64`/`evalMandelbox64`.
- **Curated Parametric Transformations**: Keep `get*F32`, `get*Df64`, and CPU `eval*64` (quantizing `p1`/`p2`/`p3`/`slicerOffset` via `Math.fround`) aligned bit-for-bit across Mandelbulb (`Power`, `3D Tilt` YZ rotation, `Julia Morph` `cMix` + `derivBias`), Menger (`Scale`, `Carve`, `Phase Shift`), Julia (`C Depth/Real/Imag`, `C Imag` step `0.001`), Sierpinski (`Scale`, Rodrigues `Spiral Twist`, `Apex Stretch`), Mandelbox (`Scale`, `Min Radius`, `Fixed Radius`), and Apollonian (`Scale`, `Lattice Twist` YZ rotation, `Cell Shift`).
- **No Fixed Spherical Escape, Deep Fog & Rescaled Derivatives**: Escape only via `totalDist > mix(50.0, 100.0, uniformSettleTime) * max(1.0, zoomScale)` with deep-zoom fog `fogDist = totalDist / max(1.0, exp2(min(120.0, uniformLog2Zoom) * 0.88))`. Rescale `derivative`/`scaleFactor` with `POW2_NEG60` (`derivLog2`/`scaleLog2`, tracking `derivBias` in Mandelbulb and pre-rescaling `k > 1e15` in Apollonian), returning world distance via `exp2(log2Zoom - derivLog2)`. Restrict `coneRatio` early exit in Sierpinski (`3`) to `i >= 4 && dot(z, z) <= 4.0` and Mandelbox (`4`) to `i >= 5 && dot(z, z) <= 16.0` (Apollonian (`5`) uses no `coneRatio` early exit).
- **WGSL `select` Order**: `select(falseValue, trueValue, condition)` is false-first (the reverse of TSL's `select(cond, trueValue, falseValue)`).

---

## 3. CPU WGSL Transpiler Compatibility (`compileWGSLModule`)

Both [`src/shaders/fractalEngine.test.ts`](../../../src/shaders/fractalEngine.test.ts) and [scripts/probe-raymarch.mjs](./scripts/probe-raymarch.mjs) compile live `(renderFractal as any).functionNode.code` onto JS `Vec`/`mat3x3` with `{ f32Mode: true }` (`Math.fround`). Whenever adding new WGSL syntax or intrinsics (`struct`, `bitcast<T>`, `fma`, `trunc`, `floor`, `exp2`, `cross`, `u32`, multi-char swizzles), add matching support to **both** transpilers.

---

## 4. Verification Workflow

```bash
node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs
npm run lint && npm test
npm run build && npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe
npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
```
