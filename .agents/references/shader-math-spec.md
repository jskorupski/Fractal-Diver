# WGSL Dual-Regime Shader & Precision Math Spec (Agent Reference)

> Sources: [`src/shaders/`](../../src/shaders/) (`math/`, `core/`, `fractals/`, `assemble.ts`, `fractalEngine.ts`), [`src/math/precision.ts`](../../src/math/precision.ts), [`src/renderConfig/types.ts`](../../src/renderConfig/types.ts), [`src/utils/gpuTier.ts`](../../src/utils/gpuTier.ts), [`src/shaders/fractalEngine.test.ts`](../../src/shaders/fractalEngine.test.ts).

## 1. Camera-Relative Coordinates, 3-Limb Packing & Precision Hysteresis

```wgsl
let uvCoords = (jitteredUv - 0.5) * vec2<f32>(resolution.x / resolution.y, 1.0);
let focalLength = select(1.5, clamp(uniformParameters.x, 0.5, 3.0), uniformParameters.x > 0.1);
let focalOctaves = log2(focalLength / 1.5);
let rayDirection = uniformRotation * normalize(vec3<f32>(uvCoords, focalLength));
let deltaFrac = rayDirection * (totalDist * uniformWorldScale);
```

- `totalDist = 5.0` at `(0, 0)` hits `position + forward * focusDist` (`focusDist = 5.0 / zoom = 5.0 * uniformWorldScale`).
- `splitVec3To3Limbs` splits `float64` eye coordinates into `(uniformOriginHi, uniformOriginLo, uniformOriginSub)`.
  - **Mode `0` (`renderFractalF32` / `getFractalDataF32`)**: `pt = originHi + (originLo + deltaFrac)`.
  - **Mode `1` (`renderFractalDf64` / `getRenderFractalDf64(useFma)`)**: Adds `deltaFrac` onto 2-limb `df3` (`makePointDf`, sunk past unsliced Menger `tf` branch) or 3-limb `tf` (`getMengerSpongeTf`, `tfMengerFoldCoord`).
- `computePrecisionMode` switches `0 ↔ 1` with `[1800, 2400]` hysteresis on `zoom * max(1, |p.x|, |p.y|, |p.z|)`. CPU `evalFractalDE64Scalars` quantizes `p1`, `p2`, `p3`, `slicerOffset` via `Math.fround(...)`.
- `zeroMask: u32 = bitcast<u32>(abs(uniformZeroGuard))` is hoisted once per `df64` call; `dfBarrier(x, g)` uses XOR; `dfTwoSum` uses `4` barriers; `dfAdd`/`df3Add` use QD `sloppyAdd` (`7` barriers); `df3DotSelf` uses `dfSqr` (`dfTwoSqr`).
- **`FMA` vs Lean `SPLIT`**: `probeHardwareFmaKernel(device)` (`WeakMap`-cached, `validation` scope, `2500 ms` timeout, `FMA_PROBE_WGSL`) verifies RNE/RTZ `|p + r - exact64| <= 1e-12 && |r| > 1e-12` across 4 pairs. Verified GPUs lazily swap to `getRenderFractalDf64(true)`; Adreno-like double-rounding GPUs stay on lean 4/3-barrier bitwise `& 0xfffff000u` `SPLIT` (`'split'` / diagnostic suffixes in `df64-kernel-badge`).
- **Precision Noise Floors**: `epsFloorFrac`: `4 * maxOriginAbs * 1.1920929e-7` (`f32`), `6 * maxOriginAbs * 7.105427e-15` (`df64`), `1e-15` (Menger `tf`). `df64MinConeWorld`: `12 * maxOriginAbs * 3.5527137e-15 * zoomScale` (excludes `Menger 1` & `Sierpinski 3`).

## 2. Raymarcher, Near-Clip, Slicer & Over-Relaxation

- **Start / Near-Clip / Exhaustion / Horizon**: Initialize `totalDist = 0.25`. Unsliced `minHitDist = 0.38` (`0.0` sliced); sub-clip hits step `+max(0.05, dist)` without sample stippling, tracking `stepCount` separately from `stepIdx`. Exhaustion accepts `lastValidDist` if `lastDist < mix(5.0, 12.0, effectiveSettle) * threshold`, else falls back strictly after the step-back guard to closest grazing approach `bestRatio < 5.0` (restoring `stepCount = bestStepCount`). Escape horizon: `totalDist > mix(50.0, 100.0, clampedSettle) * max(1.0, zoomScale)`.
- **Slicer Ray-Skip (`axis 0..2` & View Peel `axis == 3`)**: View Peel sets `peelDepthWorld = max(0.42, 5.0 + uniformSlicerOffset * 2.5)`, `peelWorld = dot(evalDelta, camForward) * zoomScale - peelDepthWorld`; `slicerInvert = (uniformRenderFlags & 4) != 0`. In `phase == 0`, skips `getFractalData*` when `isViewPeel && -peelWorld > threshold * 2.0`; if starting in cut-away half-space, advances approaching rays to `safeT` (or exits).
- **Hollow-Shell Interior & Local Lipschitz Stepper**: Unsliced rays march `abs(signedDist)`. Exact SDFs (`1, 3`) use `minLip = 1.0` (`baseOmega = 1.35` Menger, `1.50` Sierpinski). Conservative DEs (`0, 2, 4, 5`) use `baseOmega = 1.25`, dynamically tracking `|prevRawRadius - dist| / prevStepLength * 1.35` down to `minLip` (`0.38` Julia, `0.45` Mandelbulb/Apollonian, `clamp(((|s|-1)/(|s|+1)) * 1.35, 0.45, 1.0)` Mandelbox). Step-back (`prevDist + 0.85 * prevRawRadius`, `localLip = 1.0`, `relaxCooldown = 4`) preserves `(prevDist, prevSigned, hasPrev)`. Secant root refinement runs only on non-over-relaxed crossings when `totalDist >= minHitDist`.
- **Smooth Pixel-Cone LOD**: `pixelScale = 1.0 / max(720.0, resolution.y * focalLength)`; `coneOctaves = max(0.0, uniformLog2Zoom + focalOctaves + log2(5.0 / max(0.25, totalDist)))`; `iterFloat = clamp(baseIter + coneOctaves * itersPerOctave, 1.0, maxIterCap)` blended via `smoothstep`. Interior floor fix for `hubbardDouadyDist`: `safeR = select(r, max(0.25, r), r < 1.0)` prevents negative-`log(r)` stall when `max(1.0001, r)` fails inside `< 1.0`.

## 3. Per-Fractal Math & Caps (`src/shaders/fractals/*`)

| ID | Kernel Invariants & Bailout/Clamps | `df64` Step Caps (Int / Set) | `df64` `maxIterCap` & Cone Rules |
| :-: | :--- | :-: | :--- |
| `0` | Polar-safe `f32ComplexPowInt` / `< 1e-18` `atan2(rho, abs(z.z))`; `dfSqrt`-free `intPow == 8`; YZ tilt; `Morph` `cMix` + `derivBias`; `r > 2` `kEscape`; clamp `pLen > 2.2` → `max(-2z, min(raw, (pLen - 2.05)z))`, else `clamp(-2z, 2.5z)`. | `64` / `180` | `s = 3 / max(0.85, log2(max(1.5, p1)))`; `sCap = clamp(42*s, 42, 96)`; `mix(clamp(20 + log2Zoom * 0.55 * s, 28, sCap), sCap, effectiveSettle)` |
| `1` | `effCarve = clamp(p2, 0, max(0.5, safeScale - 2))`; `Phase Shift` in `0.5 + p3` of `tfMengerFoldCoord`; `df64FloorFrac = 1e-15`; excluded from `df64MinConeWorld`. | `80` / `240` | `kConeDf = mix(4.5, 8.0, effectiveSettle)`; `mix(clamp(10 + log2Zoom * 0.65, 24, 36), 36, effectiveSettle)` |
| `2` | Seed `(p2, p3, p1)`; `dfSqrt`-free `getJuliaDf64` (`568` iter loop, `392` `f32`); `r2 > 4` `kEscape`; `pLen > 2` → `max(-2z, min(raw, (pLen - 1.8)z))`; `itersPerOctave = 10.0` (CPU max `560`); `f32` `settledSteps = 320`. | `72` / `192` | `mix(clamp(192 + log2Zoom * 10, 280, 560), 560, effectiveSettle)` (`384` `f32`) |
| `3` | `(1,1,1)/sqrt(3)` Rodrigues twist + Z `offZ = (s-1)*clamp(p3, 0.5, 1.5)`; zero-iter `dot(z, z) > 9.0` sky skip + conservative bailout `bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 12.0), coneWorld > 0.0)` (`effLen = max(0, rawLen - sqrt(2 + apex^2))` on early bailout); `coneRatio` check at `i >= 4 && dot(z, z) <= 4`. | `64` / `240` | `kConeSierp`/`kConeSierpDf = mix(5.0, 24.0, effectiveSettle)`; `s = 1 / max(0.32, log2(max(1.25, p1)))`; `sCap = clamp(64*s, 64, 160)`; `mix(clamp(24 + log2Zoom * s, 32, sCap), sCap, effectiveSettle)` |
| `4` | Bailout `1e4` + `!didIter` fallback `lenD - 20 * zoomScale`; `fixR2 = max(minR2, fixR2)`; `coneRatio` at `i >= 5 && dot(z, z) <= 16`; `kConeMbox = mix(16, 96)` (`f32`) / `mix(12, 48)` (`df64`). | `64` / `180` | `mix(clamp(32 + log2Zoom * 0.95, 36, 76), 80, effectiveSettle)` |
| `5` | Post-inv YZ twist; X/Z periodic `Cell Shift`; pre-rescale `k > 1e15`; period-2 early exit (`!hasTwist && !hasShift && i < n - 1 && maxFolded < 0.9995 && maxInv < 0.9995`). | `80` / `180` | `mix(clamp(12 + log2Zoom * 0.8, 28, 48), 56, effectiveSettle)` |

- Every fractal's `df64IterCapWgsl` **must** scale with both `uniformLog2Zoom` and `effectiveSettle` (enforced by `src/shaders/fractalEngine.test.ts`).

## 4. Normals, HDR & `wgslCompactPlugin` Rules

- **Normals & AO (`core/shading.ts`)**: `phase == 6` analytic slicer cut-face shortcut if `rawDist < -2 * normalEpsWorld`; interactive (`fastNormal`) uses 3 forward taps (`+ex/y/z`); settled uses 4 tetrahedral taps + 1-tap hit-polarity IGN AO (`ddWorld = max(0, data.x * hitSign)`).
- **Linear HDR → ACES Blit**: WGSL outputs linear `clamp(rawColor * exposure, 0, 4) * fogFactor`; offscreen `writeRT` uses `NoToneMapping` + `LinearSRGBColorSpace`; blit uses `textureLoad` onto `ACESFilmicToneMapping` + `SRGBColorSpace` (`7` packed `RenderConfig` uniforms + `uniformRenderFlags` `1=AO | 2=Fog | 4=SlicerInvert`).
- **Compaction & Transpiler**: Every WGSL literal across `src/shaders/**/*.ts` uses backticks only (`renderFractal` first in `fractalEngine.ts`), full-line `//` comments only (never trailing inline `//`), and false-first `select(falseVal, trueVal, cond)`. Update both `fractalEngine.test.ts` (`compileWGSLModule`) and `.agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs` when adding WGSL syntax/intrinsics.
