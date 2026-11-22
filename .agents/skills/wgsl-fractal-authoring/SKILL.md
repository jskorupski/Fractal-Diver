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
   - Implement both `get<Name>F32(...) -> vec2<f32>` (mode `0`, camera-relative) and `get<Name>Df64(...)` / `Tf(...)` (mode `1`, `df64` or 72-bit `tf`), returning `vec2<f32>(worldDistance, orbitTrapFactor)` (`0.0` cavities -> `baseColor`, `1.0` outer ridges -> `accentColor`).
   - Wire both into `getFractalData` (`uniformParameters.y/z/w` = `param1/param2/param3`; `.x` = `qualityOffset`).
2. **[`src/utils/cpuFractalDE.ts`](../../../src/utils/cpuFractalDE.ts)**:
   - Add matching float64 `eval*64` and `getItersPerOctave` slope so `probeRay64` pointer-zoom, 1:1 pan, and surface-anchored orbit match the GPU shader up to `1e13x`.
3. **[`src/constants/fractals.ts`](../../../src/constants/fractals.ts)**:
   - Register in `FRACTAL_NAMES` and `FRACTAL_CONFIGS` (`minInteractiveSteps`, `interactiveSteps`, `settledSteps`, pixel-bounded `maxInteractiveEpsilon <= 0.002`, `min/default/max` iterations with deep-zoom headroom, `1.0` sensitivities, palettes, slicer).
4. **[`src/components/ParameterControls.tsx`](../../../src/components/ParameterControls.tsx)**, **[`src/shaders/fractalEngine.test.ts`](../../../src/shaders/fractalEngine.test.ts)**, **[`src/constants/fractals.test.ts`](../../../src/constants/fractals.test.ts)**, and **[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md)**:
   - Update slider labels/bounds, transpiler tests (including `f32Mode` & `1e12x` deep-zoom tests), constants checks, and the architecture catalog table.

---

## 2. Mandatory Distance Estimator & Dual-Regime Safety Rules

- **Camera-Relative Dual Regime, Polar Safety & Deterministic Near-Lens Clip**: Never add geometry-avoidance camera pushback. Near-lens geometry starts at `totalDist = 0.25`; when `uniformSlicerEnabled < 0.5`, deterministic near-lens clipping passes cleanly through `minHitDist = 0.38` (`+max(0.05, dist)`) while keeping `stepCount > 0` separate from `stepIdx` (`12.0 * threshold` exhaustion fallback). Use `f32ComplexPowInt` / folded `atan2(rho, abs(z.z))` in `getMandelbulbF32` (never bare `acos(z.z / safeRadius)`) so polar spires keep full `f32` precision, keep `df64` interactive step budgets at `64`/`80`/`96` (`Mandelbox`/default/`Mandelbulb`), and wrap `dfQuickTwoSum`/`dfTwoSum`/`dfTwoProd` (`fma`) in `dfBarrier(..., uniformZeroGuard)` so `-ffast-math` cannot fold away error terms.
- **Hollow-Shell, Over-Relaxation & Step-Back**: Unsliced rays march `abs(signedDist)` with `omega = 1.35` (`0,1,4`) or `1.50` (`2,3,5`), disabled when `totalDist < 0.60`, `dist < threshold * 8.0`, or `relaxCooldown > 0`. On overshoot (`prevStepLength > (prevStepRadius + max(0.0, dist)) * 0.95 || prevSigned * signedDist < 0.0`), step back to `prevDist + 0.85 * prevStepRadius` while **preserving `(prevDist, prevSigned, hasPrev)`** and setting `relaxCooldown = 4`; gate secant crossings on `totalDist >= minHitDist` (advancing past `crossDist < minHitDist`). Keep `safeR = select(radius, max(0.25, radius), radius < 1.0)` in Mandelbulb & Julia.
- **Exterior Bounding-Sphere & Julia Clamps**: Multiply fractal-space bounds by `zoomScale = exp2(uniformLog2Zoom)`: `min(rawWorld, (pLen - 1.2) * zoomScale)` (Mandelbulb `pLen > 1.35`), `min(rawWorld, (pLen - 1.8) * zoomScale)` (Julia `pLen > 2.0`), and `clamp(rawWorld, -2.0 * zoomScale, 2.5 * zoomScale)` (Julia `pLen <= 2.0`).
- **No Fixed Spherical Escape & Rescaled Derivatives**: Escape only via `totalDist > mix(50.0, 100.0, uniformSettleTime) * max(1.0, zoomScale)`. Rescale `derivative`/`scaleFactor` with `POW2_NEG60` (`derivLog2`/`scaleLog2`, tracking `derivBias` in Mandelbulb and pre-rescaling `k > 1e15` in Apollonian), returning world distance via `exp2(log2Zoom - derivLog2)`. Restrict `coneRatio` early exit in `3, 5` to `dot(z, z) <= 4.0` (and `4` Mandelbox to `dot(z, z) <= 36.0 && i >= 5`).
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
```
