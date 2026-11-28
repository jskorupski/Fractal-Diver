# Raymarching Math & Shader Invariants Reference

Technical reference for [`src/shaders/`](../../../../src/shaders/) (`math/`, `core/`, `fractals/`, `assemble.ts`, `fractalEngine.ts`) and [`src/math/precision.ts`](../../../../src/math/precision.ts).

---

## 1. Camera-Relative Space, 3-Limb Eye Splitting & Dual-Regime Precision

```wgsl
let uvCoords = (jitteredUv - 0.5) * vec2<f32>(resolution.x / resolution.y, 1.0);
let focalLength = select(1.5, clamp(uniformParameters.x, 0.5, 3.0), uniformParameters.x > 0.1);
let focalOctaves = log2(focalLength / 1.5);
let rayDirection = uniformRotation * normalize(vec3<f32>(uvCoords, focalLength));
// Per step along the ray (local camera units -> world fractal displacement):
let deltaFrac = rayDirection * (totalDist * uniformWorldScale);
```

- At `totalDist = 5.0` along the center ray (`uvCoords = (0, 0)`), the focus point sits at `position + forward * focusDist` (`focusDist = 5.0 * uniformWorldScale = 5.0 / zoom`).
- Eye coordinates (`float64`) are split into three `f32` limbs `(uniformOriginHi, uniformOriginLo, uniformOriginSub)` via `splitVec3To3Limbs` ([`src/math/precision.ts`](../../../../src/math/precision.ts)):
  - **Mode `0` (`renderFractalF32` / `getFractalDataF32`)**: Evaluates `pt = originHi + (originLo + deltaFrac)` in fast single-precision camera-relative space (`zero uniformOffset` cancellation).
  - **Mode `1` (`renderFractalDf64` / `getRenderFractalDf64(useFma)`)**: Triggered by `[1800, 2400]` demand hysteresis on `zoom * max(1, |pos.x|, |pos.y|, |pos.z|)`. Forms exact `df3` points via `makePointDf` (bypassed on unsliced Menger `tf`), executes Dekker/Knuth `dfTwoSum` + runtime-verified hardware `fma(a, b, -p)` or lean 4/3-barrier bitwise-split (`& 0xfffff000u`) `dfTwoProd`/`dfTwoSqr` guarded by `bitcast` `dfBarrier(..., uniformZeroGuard)` against `-ffast-math` reassociation, and evaluates 72-bit triple-float (`tfMengerFoldCoord`) modular Menger folding up to `10^13x`.
- World distances are scaled back to local raymarch units via `exp2(uniformLog2Zoom - derivLog2)` after periodic `POW2_NEG60` derivative/scale rescaling.

---

## 2. Near-Clipping Window & Hollow-Shell Interior Math

### Why `safeR = max(1.0001, radius)` Failed at Deep Zoom
For points inside the Mandelbulb or Julia (`0 < radius < 1.0`), $\ln(\text{radius}) < 0$. Clamping `safeR = max(1.0001, radius)` forced $\ln(\text{safeR}) \approx +10^{-4} > 0$, locking interior rays into `~0.00004 * uniformWorldScale` micro-steps until step exhaustion (black screen).

### Current Solution (`hubbardDouadyDist` via `mandelbulbFinalDist` / `juliaFinalDist`, `buildRenderFractalEntry`)
1. **Interior DE Floor**:
   - **Mandelbulb**: `safeR = select(radius, max(0.25, radius), radius < 1.0);` with `isInside = radius < 1.0 || (radius == 1.0 && rLo < 0.0)`, `factor = select(0.8, 0.3, isInside)`. When near `radius = 1.0`, expands `log(safeR)` smoothly using `(radius - 1.0) + rLo`.
   - **Julia Set**: Same `safeR` floor and near-unit expansion with `factor = select(0.5, 0.2, isInside)`.
2. **Hollow-Shell Over-Relaxation (`omega`), Local Lipschitz Stepper, Slicer Ray-Skip & Near-Lens Clip**:
   - Rays start at `totalDist = 0.25` (matching [`src/camera/raymarch.ts`](../../../../src/camera/raymarch.ts) `startLocal = 0.25`). Supports World X/Y/Z cutting planes (`0..2`), View Peel (`axis == 3`), and `slicerInvert` (`uniformRenderFlags & 4`). When `uniformSlicerEnabled > 0.5` and `startPlaneFrac < 0.0`, approaching rays advance cleanly to `safeT = tPlane - max(0.0005, (2.0 * effectiveEpsilon * tPlane) / max(0.05, dirAxis))` (and `dirAxis <= 1e-12` or `tPlane > escapeDist` returns sky).
   - Exact Euclidean SDFs stay at `localLip = 1.0` (`baseOmega = 1.35` on Menger `1`, `1.50` on Sierpinski `3`); conservative DEs (`0, 2, 4, 5`) use `baseOmega = 1.25` and track observed ray slope down to `minLip` (`0.38` Julia, `0.45` Mandelbulb/Apollonian, scale-aware `[0.45, 1.0]` Mandelbox). On overshoot or slope steepening, steps back cleanly to `prevDist + 0.85 * prevRawRadius` preserving `(prevDist, prevSigned, hasPrev)` and setting `relaxCooldown = 4`.
   - Deterministic near-clip window (`minHitDist = select(0.38, 0.0, uniformSlicerEnabled > 0.5)`, synced with `probeRay64`): unsliced threshold hits and secant zero-crossings inside `totalDist < minHitDist` advance deterministically (`totalDist += max(0.05, dist)`) without sample-index stippling, keeping `stepCount` separate from `stepIdx`, modulating step-exhaustion fallback via `exhaustMult = mix(5.0, 12.0, effectiveSettle)` (`5.0x` interactive / `12.0x` settled), and snapping closest-approach grazing rays (`bestRatio < 5.0`) on exhaustion.
   - Outside `minHitDist` (`totalDist >= minHitDist`), non-over-relaxed sign changes (`hasPrev && prevSigned * signedDist < 0.0 && abs(prevSigned) < max(0.2, (totalDist - prevDist) * 2.0)`) refine the zero-crossing via secant interpolation.
   - Polynomial `kEscape` early exit is gated on `radius > 2.0` (`r2Approx > 4.0` in `dfSqrt`-free `getJuliaDf64`, reusing `zx2`/`zy2`/`zz2` squares with exact `* 2.0` shifts, `568`-iter loop / `392` in `f32`, `getItersPerOctave(2) = 10.0`, `df64` `maxIterCap = mix(320.0, 560.0, effectiveSettle)`, `df64` steps `72`/`192`, and `f32` `settledSteps = 320`); Menger raises interactive `df64` `kConeDf` to `4.5` (`mix(4.5, 8.0, effectiveSettle)`); Mandelbulb scales `df64` `maxIterCap` by `Power` up to `96` (`[24..56]` int / `[42..96]` set); Sierpinski scales down to `0.32` denominator up to `160`; Mandelbox settles up to `80` in `df64` (`[36..56]` int) and Apollonian up to `56` in both `f32`/`df64` (`32` int); `df3DotSelf` replaces self-dot products with `dfSqr`; Mandelbox uses `1e4` bailout + `!didIter` outer-sphere fallback (`lenD - 20.0 * zoomScale`); `dfComplexPowInt` & Apollonian use power-of-2 exponent shifts in `df64`, Apollonian `settledDfSteps = 180.0`, and exact period-2 cycle early exit (`!hasTwist && !hasShift && i < n - 1 && maxFolded < 0.9995 && maxInv < 0.9995`).

---

## 3. Exterior Bounding-Sphere Clamps & Curated 3-Knob Formulas

- **Hubbard-Douady $O(r \ln r)$ Clamps**:
  - **Mandelbulb**: `select(max(-2.0 * zoomScale, min(rawDist, (pLen - 2.05) * zoomScale)), clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale), pLen <= 2.2)`
  - **Julia Set**: `select(max(-2.0 * zoomScale, min(rawDist, (pLen - 1.8) * zoomScale)), clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale), pLen <= 2.0)`
- **Curated 3-Knob Shader Packing (`uniformParameters.y/z/w` = `param1/2/3`, `.x = qualityOffset`)**:
  - **Mandelbulb (`0`)**: `Power` (`param1`), polar-safe complex power (`f32ComplexPowInt` / folded `atan2(rho, abs(z.z))` with `< 1e-18` origin guard), YZ `3D Tilt` (`param2`), and `Julia Morph` (`param3`, blending `cMix = 1 - |morph|` + `derivBias` toward `c = point * cMix + (0.4375, -0.3125, 0.25) * morph`).
  - **Menger (`1`)**: `Scale` (`param1`), guarded notch width `effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0))` (`param2`, default `1.0`), and `Phase Shift` (`param3`, default `0.0`) added to `0.5` base modular phase in `f32` and 72-bit `tfMengerFoldCoord`.
  - **Julia (`2`)**: Full 3D seed `vec3(params.z, params.w, params.y)` (`C Depth` `param1`, `C Real` `param2`, `C Imag` `param3` step `0.001`, default `(0.1, -0.8, 0.156)`).
  - **Sierpinski (`3`)**: `Scale` (`param1`), axis-preserving diagonal `(1, 1, 1)/sqrt(3)` Rodrigues `Spiral Twist` (`param2`) after the 3 folds, and Z `Apex Stretch` `offZ = (safeScale - 1) * clamp(apexStretch, 0.5, 1.35)` (`param3`, default `1.0`).
  - **Mandelbox (`4`)**: Bounded `Scale` (`[1.65, 3.8]`), `Min Radius` (`[0.01, 1.1]`), `Fixed Radius` (`[0.5, 1.65]`).
  - **Apollonian (`5`)**: `Scale` (`param1`), `Lattice Twist` (`param2`, post-inversion YZ rotation), and X/Z periodic `Cell Shift` (`hSh = 0.5 + 0.5 * param3`).

---

## 4. Sub-Pixel Cone, Normals, 1-Tap IGN AO & `RenderConfig` Packed Lighting/Fog

- **Pixel Cone Floor & Continuous LOD**:
  ```wgsl
  let pixelScale = 1.0 / max(720.0, resolution.y * focalLength);
  let effectiveEpsilon = max(pixelScale * 0.35, mix(uniformInteractiveEpsilon, uniformSettledEpsilon, clampedSettle));
  let threshold = max(0.0000005, effectiveEpsilon * totalDist);
  let coneOctaves = max(0.0, uniformLog2Zoom + focalOctaves + log2(5.0 / max(0.25, totalDist)));
  ```
- **Analytic Cut-Face (`phase == 6`), Interactive 3-Tap & Settled 4-Tap Tetrahedral Normals**: Finite-difference steps floor at `max(hitThreshold * 2.5, pixelScale * totalDist * 0.75)` world (`* uniformWorldScale`) and `epsFloorFrac` (`4.0 * maxOriginAbs * 1.1920929e-7` in `f32` vs `6.0 * maxOriginAbs * 7.105427e-15` in `df64`, or `1e-15` for Menger `tf`). Interactive drags use 3-tap forward differences (`fastNormal`); settled passes use 4-tap tetrahedral normals (unless `phase == 6` analytic cut-face applies), flipping toward the camera on unsliced interior hits (`dot(unitNormal, rayDirection) > 0.0`).
- **`RenderConfig` Packed Uniforms & Single-Pass Linear HDR**: 7 packed uniforms (`uniformLightMain`, `uniformLightFill`, `uniformColorOpts`, `uniformAtmosphere`, `uniformFogColor`, `uniformSkyColor`, `uniformRenderFlags` bits `1=AO | 2=Fog | 4=SlicerInvert`) drive key/fill diffuse, Blinn-Phong spec, rim, trap bias, spatial variation, exposure (`clamp(rawColor * exposure, 0, 4)`), zoom-normalized canyon fog, and optional sky color before Three.js applies single-pass `ACESFilmicToneMapping` + `SRGBColorSpace` on blit.
