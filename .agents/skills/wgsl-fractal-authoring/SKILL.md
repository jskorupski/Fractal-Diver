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

Follow this workflow whenever modifying modular shaders under [`src/shaders/`](../../../src/shaders/), pure CPU DE evaluators under [`src/fractals/cpu/`](../../../src/fractals/cpu/) (re-exported via [`src/utils/cpuFractalDE.ts`](../../../src/utils/cpuFractalDE.ts)), [`src/fractals/catalog.ts`](../../../src/fractals/catalog.ts), or [`src/renderConfig/types.ts`](../../../src/renderConfig/types.ts).

> **Math & Formula Reference**: Read [`shader-math-spec.md`](../../references/shader-math-spec.md) for all exact dual-regime equations, `dfBarrier`/`zeroMask` fast-math guards, runtime `FMA` vs Lean `SPLIT` internals, per-fractal bailouts/clamps, `RenderConfig` packed uniforms, and `df64` step/iteration caps.

---

## 1. Checklist for Adding or Modifying a Fractal

1. **[`src/fractals/catalog.ts`](../../../src/fractals/catalog.ts)**:
   - Register one cohesive `FractalDefinition` in `FRACTAL_DEFINITIONS` (deriving `FRACTAL_NAMES`, `FRACTAL_CONFIGS`, `FRACTAL_PARAM_SPECS` compatibility views, `FRACTAL_VISUAL_META`, `FractalSpecimen` SVG layers, `DebugPanel` `DF64`/`TF72` capability, finite/enclosure/turntable orbit traits, and `perfProfile` tile/step defaults automatically).
2. **[`src/shaders/fractals/`](../../../src/shaders/fractals/) & [`src/shaders/assemble.ts`](../../../src/shaders/assemble.ts)**:
   - Add `src/shaders/fractals/<slug>.ts` implementing `FractalShaderModule` (`get<Name>F32` + `get<Name>Df64`/`Tf`, optional `boundRadiusWgsl`, `f32RayPrecompWgsl`/`df64RayPrecompWgsl`, `itersPerOctaveWgsl`, `df64IterCapWgsl` scaling on `effectiveSettle` for every non-TF fractal, dispatch calls) and append it to `FRACTAL_SHADER_MODULES` in `src/shaders/fractals/index.ts`. Note `assemble.ts` prunes dead helpers per `fractalId` (`hubbardDouadyDist*`, `WGSL_F32_MATH`, `makePointDf`, `dfSinCos`/`dfExp`/`dfLog`/`dfAtan2`/`dfComplexPowInt`, `tf72`) and `core/raymarcher.ts` specializes `stepperMode` (`0` conservative, `1` exact `Menger`/`Sierpinski` omitting `localLip`/`prevStepRadius`, `2` `Apollonian` omitting `wasOverRelaxed`/`relaxCooldown`).
   - Keep `export const renderFractal = /*#__PURE__*/ (() => wgslFn(assembleDualShader()))();` **first** in [`src/shaders/fractalEngine.ts`](../../../src/shaders/fractalEngine.ts) (`renderFractalF32`, `renderFractalDf64` using the same pure IIFE wrapper to eliminate eager assembly, plus `getRenderFractalDf64(useFma)` and cached per-fractal `getRenderFractalF32ForType` / `getRenderFractalDf64ForType` after).
   - **Mandatory Backtick-Only WGSL & Full-Line `//` Comments (`wgslCompactPlugin`)**: Keep **every** WGSL declaration, expression, and snippet across `src/shaders/**/*.ts` inside backtick template literals (`` `...` ``) — NEVER single- or double-quoted strings — and write WGSL comments on their own dedicated `// ...` lines (never trailing inline `//` after WGSL code). `vite.config.ts` `wgslCompactPlugin` auto-collects private WGSL symbols across all non-test `src/shaders/**/*.ts` files, compacts backtick literals, and strips full-line `//` comments.
   - Return `vec2<f32>(worldDistance, orbitTrapFactor)` (`0.0` cavities → `baseColor`, `1.0` ridges → `accentColor`), wire `params.x` = `focalLength` (`<= 0.1` defaults to `1.5`, with hoisted `focalOctaves = log2(focalLength / 1.5)` in `coneOctaves`) and `params.y/z/w` = `param1/param2/param3` identically across `F32` and `Df64`, and remember WGSL `select(falseValue, trueValue, condition)` is **false-first**.
3. **[`src/fractals/cpu/`](../../../src/fractals/cpu/)**:
   - Add `src/fractals/cpu/<slug>.ts` mirroring the formula in `float64` (`Math.fround`-quantizing `p1`/`p2`/`p3`/`slicerOffset`, matching `getItersPerOctave` and `getMaxCpuIters`), and wire it into `src/fractals/cpu/index.ts` (including `prepareFractalDE64` precomputation).
4. **Tests & Docs**:
   - Update [`src/shaders/fractalEngine.test.ts`](../../../src/shaders/fractalEngine.test.ts), [`src/fractals/catalog.test.ts`](../../../src/fractals/catalog.test.ts), [`src/utils/cpuFractalDE.test.ts`](../../../src/utils/cpuFractalDE.test.ts), [`shader-math-spec.md`](../../references/shader-math-spec.md), [`architecture-spec.md`](../../references/architecture-spec.md), [`docs/FRACTAL_MATH_AND_RENDERING.md`](../../../docs/FRACTAL_MATH_AND_RENDERING.md), [`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md), and [`README.md`](../../../README.md).

---

## 2. High-Risk Pitfalls to Guard Against

- **Fast-Math & Double-Rounding GPUs**: Never remove hoisted `zeroMask: u32` XOR `dfBarrier` guards from `dfQuickTwoSum*` (`b - v`), `dfTwoSum*` (`e2 = b - v` and `e1 + e2`), `SPLIT`/`FMA` `dfTwoProd`/`dfTwoSqr` (`al`, `bl`, final tail, `fma(..., -p)`), `df3Mul*`/`tfMulF32` (hoisted scalar splits), `tfMengerFoldCoord`, `hubbardDouadyDist`, `originLo + deltaFrac`, or initial `log(m.x)`/`atan2(ys.x, xs.x)` guesses. Never switch default `renderFractalDf64` to hardware `fma()` — Adreno 750 Vulkan double-rounds `fma(a, b, -p)` and relies on `probeHardwareFmaKernel(device)` (`src/utils/gpuTier.ts`) to gate `getRenderFractalDf64(true)`. Keep IEEE-754 bitcast `0x7f800000u` NaN/Inf escape checks (immune to `-ffinite-math-only`), FTZ-safe direct `0.0` sign comparisons, `r2 < 1e-36` guard in Julia `F32` `derivSq`, finite `min(20.0, ...)` log-domain `kEscape`/`coneRatio` clamps, exact bitcast `(k + 127) << 23u` power-of-2 scaling in `dfExp`/`dfLog`, and explicit `i32(... / 2)` integer shifts/truncation for CPU transpiler parity.
- **Near-Lens Clip, Local Lipschitz Stepping & Closest-Approach Closure**:
  - Keep `totalDist = 0.25`, finite-domain bounding-sphere sky-miss/exit-tightening (`0..4`), World X/Y/Z (`-planeWorld > threshold * 4.0`) + View Peel (`-planeWorld > threshold * 2.0`) `phase == 0` empty-halfspace skips, 1-axis Menger `TF72` CSG slicer (`WGSL_SLICER_CSG_TF_1AXIS`), unsliced `minHitDist = 0.38`, `stepCount` separate from `loopIter`, `lastValidDist` fallback (`mix(5.0, 12.0, effectiveSettle)` — never shrink interactive `exhaustMult` below `5.0`, or canyon holes reopen), overshoot step-back preserving `(prevDist, prevSigned, hasPrev)`, polynomial interior clamp `select(r, max(0.25, r), r < 1.0)` + `r > 2.0` `kEscape`, and hit-polarity IGN AO (`ddWorld = max(0.0, data.x * hitSign)`).
  - Keep `minLip = 1.0` on exact Euclidean SDFs (`Menger 1`, `Sierpinski 3`) and `Apollonian 5` (`baseOmega = 0.72 / (1 + 0.65*|twist| + 0.55*|cellShift|)` with `activeOmega = min(baseOmega, 1.0)` so unsigned spire tips never punch through / zebra-slice while keeping canonical `0.25` DE), `minLip >= 0.45` on `Mandelbulb 0` (lower causes punch-throughs); use `0.38` on `Julia 2` and scale-aware `[0.45, 1.0]` on `Mandelbox 4` (never replace Mandelbox's scalar `dr` with diagonal/Jacobian derivatives — box-fold `|z_i| = 1` creases cause punch-throughs).
  - Always update closest-approach `bestRatio` strictly **after** the over-relaxation step-back guard and gated on `totalDist >= minHitDist && dist >= 0.0`, restoring `stepCount = bestStepCount` on `bestRatio < 5.0` fallback so grazing pixels match foreground shading while escaped sky rays remain black.
  - Preserve interactive quality floors in `FRACTAL_CONFIGS` (`minInteractiveIterations` / `maxInteractiveEpsilon` across `0..5`; Julia `minInteractiveIterations >= 96`, `defaultInteractiveIterations >= 152`, `maxInteractiveEpsilon <= 0.0011`, `interactiveDfSteps = 72`; Mandelbulb `minInteractiveIterations >= 12`, `defaultInteractiveIterations >= 14`), keep every fractal's `df64IterCapWgsl` scaled by both `uniformLog2Zoom` and `effectiveSettle` (including Sierpinski's tetrahedral leaf SDF `f32TetLeaf`/`dfTetLeaf`, `kConeSierp = mix(2.0, 4.0)` `coneWorld > 0` conservative early-escape `bailR2` of `256.0` interactive / `4096.0` settled / `1e8` exact parity, and `dot(z, z) > 9.0` zero-iteration exterior sky skip), and keep `resFocalFloor = select(720.0, 120.0, isInteractiveDf64)` with `pixelScale = 1.0 / max(resFocalFloor, resolution.y * focalLength)` and `resOctaveBias = select(0.0, clamp(log2(effectiveResFocal / 720.0), -2.5, 0.0), isInteractiveDf64)` so settled and `f32` renders keep the crisp `720.0` anchor while low-DPR interactive `DF64` drags scale cone epsilon and octaves to actual rendered resolution.
  - Keep analytic slicer cut-face normal shortcut (`phase == 6`, only when `data.x < -normalEpsWorld * 2.0`), in-place `hitNormal` symmetric 4-tap tetrahedral normals (`1..4`) with `hitNormalConeWorld` (`max(hitConeWorld * select(0.25, 1.0, isInteractiveDf64), df64MinConeWorld)`), and AO intact: interactive `DF64` skips `phase == 5` using the cut-face-aware zero-DE orbit-trap proxy (`isCutFace = phase == 6 || (hitOnSlicePlane && abs(dot(hitNormal, sliceNormalVec)) > 0.995)` → `mix(0.92, 1.0, trapClamped)` on flat cut-faces vs `mix(0.74, 0.96, trapClamped)` on open surfaces/cavities), while settled and `f32` keep 1-tap AO (`phase == 5`, deterministic `0.045 * aoDistScale` while dragging in `f32` and IGN jitter while settling) so interactive and settled lighting match cleanly without darkening pops, washout, or facet flips.
- **Exterior Bounding-Sphere Clamps & Rescaled Derivatives**: Always clamp Hubbard-Douady DEs (`Mandelbulb`, `Julia`) in world units (`* zoomScale`), preserve Mandelbox `1e4` bailout + `!didIter` outer-sphere fallback, rescale derivatives with `POW2_NEG60` (`derivLog2`), and never add a fixed spherical raymarch escape radius.
- **Linear HDR Parity**: Emit `clamp(rawColor * uniformColorOpts.x, vec3(0.0), vec3(4.0)) * fogFactor` with **no** manual shader ACES curve; `WebGPURenderer` stays in `NoToneMapping` + `LinearSRGBColorSpace` and `interactiveMat`/`blitMat` apply inline `acesFilmicToneMapping(rgb, 1.0)` → `workingToColorSpace(..., SRGBColorSpace)`.

---

## 3. CPU WGSL Transpiler Compatibility (`compileWGSLModule`)

Both [`src/shaders/fractalEngine.test.ts`](../../../src/shaders/fractalEngine.test.ts) and [scripts/probe-raymarch.mjs](./scripts/probe-raymarch.mjs) transpile live `(renderFractal as any).functionNode.code` onto JS `Vec`/`mat3x3` in `f32Mode` (`Math.fround`), and `fractalEngine.test.ts` runs `wgslCompactPlugin()` across all 4 production shaders (`renderFractal`, `renderFractalF32`, `renderFractalDf64`, `renderFractalDf64Fma`). Whenever adding new WGSL syntax or intrinsics, update **both** transpilers.

---

## 4. Verification Workflow

```bash
node .agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs
npm run lint && npm test
npm run build && npm run probe:catalog -- --out-dir <appDataDir>/brain/<conversation-id>/scratch/catalog-probe
npm run probe:perf -- --out <appDataDir>/brain/<conversation-id>/scratch/perf-report.json
```
