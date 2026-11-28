# Fractal Diver — Shader & Precision Mathematics

Deep technical reference for [`src/shaders/`](../src/shaders/) (`math/`, `core/`, `fractals/`, `assemble.ts`, `fractalEngine.ts`), [`src/fractals/catalog.ts`](../src/fractals/catalog.ts), [`src/renderConfig/types.ts`](../src/renderConfig/types.ts), [`src/utils/gpuTier.ts`](../src/utils/gpuTier.ts) (FMA self-test), [`src/constants/fractals.ts`](../src/constants/fractals.ts), and [`src/shaders/fractalEngine.test.ts`](../src/shaders/fractalEngine.test.ts).

> See [docs/ARCHITECTURE.md](./ARCHITECTURE.md) for the system overview and [docs/CAMERA_AND_PERFORMANCE.md](./CAMERA_AND_PERFORMANCE.md) for camera physics, DPR budgeting, and the adaptive controller.

---

## 1. Coordinate Packing & 3-Limb Eye Splitting

Every ray starts at the camera eye `position` ($[x, y, z]$ in IEEE-754 `float64`) and marches in **camera-relative world space** (`pt = origin + rayDirection * totalDist * worldScale`) with **zero** geometry-avoidance camera pushback:

1. **Screen Coordinates & Rays**:
   - Pixel UVs receive sub-pixel jitter `uniformJitter / resolution`: `(0, 0)` interactively and on sample `0`; Halton `(2, 3)` offset in `[-0.5, 0.5]` px on settled samples `k >= 1`.
   - `uvCoords = (jitteredUv - 0.5) * vec2(resolution.x / resolution.y, 1.0)`
   - `focalLength = select(uniformParameters.x, 1.5, uniformParameters.x <= 0.1)` (`1.5` in Inspect mode; smoothly widens via `getCameraFocalLength` in Fly mode to `0.90` desktop / `0.70` portrait mobile).
   - `rayDirection = uniformRotation * normalize(vec3(uvCoords, focalLength))`
2. **3-Limb Eye Packing**:
   - `splitVec3To3Limbs` ([`src/utils/cpuFractalDE.ts`](../src/utils/cpuFractalDE.ts)) splits each 53-bit `float64` coordinate into `(uniformOriginHi, uniformOriginLo, uniformOriginSub)` so every mantissa bit survives transport into WGSL `vec3<f32>` uniforms.
   - **Mode `0` (`f32` camera-relative)**: `pt = originHi + (originLo + deltaFrac)`, avoiding `uniformOffset` catastrophic cancellation.
   - **Mode `1` (`df64` + 72-bit `tf`)**: Adds `deltaFrac = rayDirection * (totalDist * uniformWorldScale)` directly onto the 2-limb (`df3`) or 3-limb (`tf`, Menger Sponge) eye coordinate.
3. **Uniform Packing (`35` TSL Uniforms + `RenderConfig`)**:
   - `uniformParameters = vec4(focalLength, param1, param2, param3)` constrained by `FRACTAL_PARAM_SPECS` ([`src/fractals/catalog.ts`](../src/fractals/catalog.ts)).
   - CPU `evalFractalDE64Scalars` quantizes `p1`, `p2`, `p3`, and `slicerOffset` via `Math.fround(...)` so `>= 1e6×` CPU rays match GPU `f32` uniform packing bit-for-bit.
   - `RenderConfig` packs into 7 runtime uniforms (`uniformLightMain`, `uniformLightFill`, `uniformColorOpts`, `uniformAtmosphere`, `uniformFogColor`, `uniformSkyColor`, `uniformRenderFlags` bitmask for AO/fog/`slicerInvert`), defaulting cleanly to baseline constants.

---

## 2. Dual-Regime Precision (`f32` / `df64` / `72-bit tf`) & Runtime FMA Probe

### Precision Switching Hysteresis
`computePrecisionMode` (`src/utils/cpuFractalDE.ts`) switches between `f32` (mode `0`) and `df64`/`tf` (mode `1`) using `[1800, 2400]` hysteresis on:

$$\text{precisionDemand} = \text{zoom} \cdot \max\bigl(1,\; |p_x|,\; |p_y|,\; |p_z|\bigr)$$

- Entering `df64` requires `precisionDemand >= 2400`; exiting back to `f32` requires `precisionDemand < 1800`.
- Below `MAX_F32_FALLBACK_ZOOM = 10000`, mobile/constrained tiers can temporarily activate `forceInteractiveF32` during heavy drags (see [docs/CAMERA_AND_PERFORMANCE.md](./CAMERA_AND_PERFORMANCE.md#3-closed-loop-adaptive-performance-controller)).
- Approaching `getPrecisionMinFocusDist`, inward zoom smoothly decelerates over the final `5×` window (`applyPrecisionZoomCushion` + `MAX` badge) before `df64` noise floor softening.

### Fast-Math Optimization Barriers (`zeroMask: u32`)
GPU shader compilers aggressively fold error-free transforms (`(a + b) - a -> b`) under `-ffast-math` unless guarded by an opaque runtime value:

- `uniformZeroGuard` is always `0.0`, loaded from a uniform buffer so the compiler cannot constant-fold it.
- Each `df64` evaluation hoists `let zeroMask: u32 = bitcast<u32>(abs(zeroGuard));` **once**, and `dfBarrier(x, g: u32)` executes a single integer XOR (`bitcast<f32>(bitcast<u32>(x) ^ g)`) with zero per-op `abs()` calls.
- **`dfTwoSum`**: 4 barriers.
- **`dfAdd` / `df3Add`**: Hida/Li/Bailey (QD) `sloppyAdd` (`1 × dfTwoSum + 1 × dfQuickTwoSum` = 7 barriers instead of 16), saving ~50% of scalar barrier pressure in iterative loops while preserving full `df64` accuracy for raymarching.
- **`df3DotSelf`**: Uses specialized `dfSqr` (`dfTwoSqr`) instead of general `dfMul`.

### Runtime GPU Compute Self-Test: Hardware `FMA` vs Lean `SPLIT`
`dfTwoProd` / `dfTwoSqr` have two WGSL implementations compiled from the same template in [`src/shaders/fractalEngine.ts`](../src/shaders/fractalEngine.ts):

| Kernel | Entrypoint | `dfTwoProd` / `dfTwoSqr` Strategy | When Used |
| :--- | :--- | :--- | :--- |
| **Hardware `FMA`** | `getRenderFractalDf64(true)` → `renderFractalDf64Fma` (lazy) | 2-op single-rounded `p = dfBarrier(a * b, g); err = fma(a, b, -p);` | Enabled **only** after `probeHardwareFmaKernel(device)` proves exact `p + r == a * b` on the active GPU (e.g., Apple Silicon Metal, desktop Vulkan/D3D12). |
| **Lean `SPLIT`** | `renderFractal` / `renderFractalDf64` (default) | Inlined 12-bit/12-bit bitwise split (`& 0xfffff000u`) with **4 barriers** (`dfTwoProd`) / **3 barriers** (`dfTwoSqr`), letting the compiler fuse exact 12×12-bit partial products into single-cycle `mad.f32` instructions | Safe default on all GPUs and **mandatory** on Vulkan drivers whose WGSL `fma()` double-rounds instead of single-rounding (empirically verified on Qualcomm Adreno 750 / Snapdragon 8 Gen 3). |

**How `probeHardwareFmaKernel(device)` ([`src/utils/gpuTier.ts`](../src/utils/gpuTier.ts)) works**:
- `WeakMap`-cached per `GPUDevice`, wrapped in a `validation` error scope, with a `2500 ms` `mapAsync` timeout.
- Dispatches 1 compute thread (`FMA_PROBE_WGSL`) evaluating 4 carefully chosen non-trivial `f32` product pairs (both `fma` residuals and lean `SPLIT` residuals simultaneously).
- Accepts both IEEE-754 **RNE** and **RTZ** rounding modes by checking `|p + r - exact64| <= 1e-12 && |r| > 1e-12` across all 4 lanes.
- Returns `'fma'` when hardware `fma` passes; `'split'` when `fma` double-rounds but lean `SPLIT` passes; or diagnostic `'split·chk'` / `'split·to'` / `'split·val'` / `'split·err'` if validation, timeout, or verification fails (surfaced in `DebugPanel` via `df64-kernel-badge` without altering `.fd-accent-pill`).

### 72-Bit Triple-Float (`tf`) Menger Sponge Folding
Standard `df64` (`~48` mantissa bits) loses precision during repeated Menger modulo folds beyond `10^10×`. `getMengerSpongeTf` represents eye coordinates as 3 non-overlapping `f32` limbs (`struct tf { hi, lo, sub }`, ~72 effective bits) and performs exact range-reduced modular folding (`tfMengerFoldCoord`) with `Phase Shift` folded directly into the `0.5 + phaseShift` base term.

### Precision Noise Floors
- **Normal finite-difference floor (`df64FloorFrac`)**: `6.0 * maxOriginAbs * 7.105427e-15` for non-Menger `df64` fractals (`1e-15` for Menger `tf`), preventing gradient sign flips in 4-tap tetrahedral normals near the `df64` LSB.
- **Chaotic pixel-cone floor (`df64MinConeWorld`)**: `12.0x` floor applied **only** to chaotic `df64` fractals (excluding regular geometric IFS fractals Menger `1` and Sierpinski `3`).

---

## 3. Raymarching Loop, Near-Lens Clip, Slicer / View Peel & Over-Relaxation

### Start Distance, Slicer Ray-Skip & Deterministic Near-Lens Clip
1. **Start**: Every ray initializes `totalDist = 0.25` in eye-scaled units.
2. **Slicer Plane Ray-Skip (`uniformSlicerEnabled > 0.5`)**:
   - Supports World planes `axis 0` (`X`), `axis 1` (`Y`), `axis 2` (`Z`), and camera-aligned **View Peel** (`axis 3`).
   - **View Peel (`uniformSlicerAxis == 3`)**: Applies an eye-relative cutting plane perpendicular to `camForward` with zero extra TSL uniforms:
     $$\text{peelDepthWorld} = \max\bigl(0.42,\; 5.0 + \text{slicerOffset} \cdot 2.5\bigr)$$
     $$\text{peelWorld} = (\text{evalDelta} \cdot \text{camForward}) \cdot \text{zoomScale} - \text{peelDepthWorld}$$
     Mirrored identically in CPU `float64` via `resolveSlicerForCamera` / `getViewPeelDepthFrac` (`src/utils/cpuFractalDE.ts`).
   - If the ray starts in the cut-away half-space (`startPlaneFrac < 0.0`): rays pointing away (`dirAxis <= 1e-12`) or intersecting beyond `escapeDist` exit immediately to sky; approaching rays fast-forward to `safeT = tPlane - max(0.0005, (effectiveEpsilon * tPlane * 2.0) / max(0.05, dirAxis))`.
   - In `phase == 0`, `getFractalData*` is skipped whenever `isViewPeel && -peelWorld > threshold * 2.0`, and `makePointDf` is sunk past the unsliced `fractalType == 1` Menger `tf` branch.
3. **Deterministic Unsliced Near-Lens Clip (`uniformSlicerEnabled < 0.5`)**:
   - Shells inside `minHitDist = 0.38` (synced with `probeRay64` `nearClipLocal = 0.38`) are cleanly stepped past (`+max(0.05, dist)`) without sample-index stippling.
   - `stepCount` (real raymarch steps past near-clip) is tracked separately from `stepIdx`.
   - **Exhaustion fallback & Closest-Approach Grazing Closure**: `lastDist = 1e30`, `hasValidLastDist`, and `lastValidDist` record the last valid post-clip sample so step-exhausted rays accept hits when `stepCount > 0` and `lastDist < mix(5.0, 12.0, effectiveSettle) * threshold` (`5.0×` interactive, `12.0×` settled). In parallel, valid non-step-back post-clip samples track the tightest angular approach `bestRatio = dist / threshold` (`bestDist`, `bestSigned`, `bestOrbitTrap`, `bestIterFloat`, `bestStepCount`): if a step-exhausted ray fails the `lastDist` check (e.g., after grazing a foreground lobe and running out of steps mid-air behind it), it snaps cleanly to `bestDist` whenever `bestRatio < 5.0` using `bestStepCount` for `stepAO` — closing grazing silhouette holes with zero extra DE evaluations and zero false sky hits (escaped sky rays never exhaust `maxSteps`).

### Hollow-Shell Interior Marching, Over-Relaxation (`omega`) & Secant Refinement
- **Unsliced interior marching**: Steps using `abs(signedDist)` so cameras inside hollow polynomial shells or cavities march cleanly out to interior walls.
- **Over-relaxation (`omega`) & Local Lipschitz Stepper**: Exact Euclidean SDFs stay on standard sphere tracing (`minLip = 1.0`, `baseOmega = 1.35` for Menger `1`, `1.50` for Sierpinski `3`). Non-exact conservative DEs (`Mandelbulb 0`, `Julia 2`, `Mandelbox 4`, `Apollonian 5`) have `|∇DE| ≈ 0.25–0.36` near surfaces (and positive-scale Mandelbox alternates box-fold derivative signs outside `[-1, 1]³` at `(|s|-1)/(|s|+1)`), so they use `baseOmega = 1.25` and track observed local ray slope `|prevRawRadius - dist| / prevStepLength`, smoothly relaxing `localLip` down toward `minLip` (`0.38` for Julia `2`, `0.45` for `0, 5`, `clamp(((|s|-1)/(|s|+1)) * 1.35, 0.45, 1.0)` for Mandelbox `4`) with `effRadius = dist / localLip`, snapping immediately back to `1.0` with a conservative `0.85 * prevRawRadius` step-back if overlap, sign flip, or slope-steepening (`> 1.05 * localLip`) triggers — cutting average raymarch steps ~25–33% across both `f32` and `df64` and closing canyon step-exhaustion holes.
- **Overshoot step-back**: Triggered when `prevStepLength > (prevStepRadius + max(0.0, effRadius)) * 0.95`, `prevSigned * signedDist < 0.0`, or conservative-DE slope-steepening during an accelerated step. Steps back to `prevDist + 0.85 * prevRawRadius`, resets `localLip = 1.0`, sets `relaxCooldown = 4`, and **preserves `(prevDist, prevSigned, hasPrev)` intact** so subsequent secant root-finding remains valid.
- **Secant zero-crossing refinement**: Runs **only** on non-over-relaxed steps when `totalDist >= minHitDist && hasPrev && prevSigned * signedDist < 0.0 && abs(prevSigned) < max(0.2, (totalDist - prevDist) * 2.0)`, advancing past any crossing with `crossDist < minHitDist`.

---

## 4. Continuous Pixel-Cone LOD, Derivative Rescaling & Per-Fractal Rules

### Continuous Pixel-Cone Detail (`0` LOD Popping)
- Hoisted lens compensation: `focalOctaves = log2(focalLength / 1.5)` (keeps surface detail uniform when Fly mode widens FOV).
- `coneOctaves = max(0.0, uniformLog2Zoom + focalOctaves + log2(5.0 / max(0.25, totalDist)))`
- `iterFloat = clamp(baseIter + coneOctaves * itersPerOctave, 1.0, maxIterCap)`
- Adjacent integer iterations blend via `smoothstep`, eliminating sudden geometric popping during zoom. `App.tsx` passes base adaptive iterations directly (never adding legacy `+6`/`+16` zoom-boost clamps).

### Escape Horizon, Deep Fog & `POW2_NEG60` Rescaling
- **No fixed spherical escape**: Rays escape only when `totalDist > mix(50.0, 100.0, uniformSettleTime) * max(1.0, zoomScale)`, synchronized with CPU `probeRay64` (`maxDist = max(60.0 * worldScale, 50.0)`).
- **Scale-invariant canyon fog**: `fogDist = totalDist / max(1.0, exp2(min(120.0, uniformLog2Zoom) * 0.88))` keeps atmospheric depth readable down to `10^13×`.
- **Rescaled derivatives**: `derivative` / `scaleFactor` rescale by `POW2_NEG60` into `derivLog2` / `scaleLog2` (tracking `derivBias` in Mandelbulb and pre-rescaling `k > 1e15` in Apollonian), recovering world distances via `exp2(log2Zoom - derivLog2)` without `f32` overflow.

### Per-Fractal Invariants & Step/Iteration Caps

| ID | Fractal | Key Mathematical Invariants | `df64` Step Caps (Int / Set) | `df64` `maxIterCap` / Cone Rules |
| :-: | :--- | :--- | :-: | :--- |
| `0` | **Mandelbulb** | Polar-safe `f32ComplexPowInt` & folded `atan2(rho, abs(z.z))` with `< 1e-18` origin guard (no `acos` polar collapse); `dfSqrt`-free `intPow == 8` fast path in `getMandelbulbDf64`; `3D Tilt` YZ rotation; `Julia Morph` `cMix` + `derivBias = 1 - \|m\|`; interior `safeR = select(r, max(0.25, r), r < 1.0)` + `r > 2.0` `kEscape`; exterior/critical clamp: `pLen > 2.2` → `max(-2*z, min(raw, (pLen - 2.05)*z))`, else `clamp(raw, -2*z, 2.5*z)`. | `64` / `180` | `Power`-scaled (`mbScale = 3 / max(0.85, log2(max(1.5, p1)))`), `mix(clamp(24*s, 24, 56), clamp(42*s, 42, 96), effectiveSettle)` |
| `1` | **Menger Sponge** | `effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0))`; `Phase Shift` in `0.5 + phaseShift` of 72-bit `tfMengerFoldCoord`; `makePointDf` sunk past unsliced Menger `tf` path; `df64FloorFrac = 1e-15`; excluded from `df64MinConeWorld`; `df64` `kConeDf = mix(4.5, 8.0, effectiveSettle)`. | `80` / `240` | Continuous `coneOctaves` (`tf` exact folds) |
| `2` | **Julia Set** | Full 3D quaternion seed `(cx, cy, cz) = (p2, p3, p1)` (`C Imag` step `0.001`); `dfSqrt`-free `getJuliaDf64` reusing `zx2`/`zy2`/`zz2` + exact `* 2.0` shifts (`568`-iter loop, `392` in `f32`); `r2Approx > 4.0` `kEscape`; `safeR` interior clamp; `juliaFinalDist` clamp `pLen > 2.0` → `max(-2*z, min(raw, (pLen - 1.8)*z))`, else `clamp(raw, -2*z, 2.5*z)`; `f32` `settledSteps = 320`; `getItersPerOctave(2) = 10.0` (CPU `getMaxCpuIters(2) = 560`); local Lipschitz floor `0.38` + closest-approach exhaustion closure. | `72` / `192` | `mix(200.0, 560.0, effectiveSettle)` (`384.0` in `f32`) |
| `3` | **Sierpinski** | Rodrigues `Spiral Twist` around `(1,1,1)/√3` diagonal; `Apex Stretch` Z shift `(safeScale - 1) * clamp(stretch, 0.5, 1.5)`; conservative early-escape bailout `bailR2 = select(1e8, select(4096.0, 256.0, kCone > 0.0 && kCone < 12.0), coneWorld > 0.0)` with `effLen = max(0.0, rawLen - sqrt(2.0 + clampedApex^2))` on early bailout (exact `1e8` parity when `coneWorld == 0.0`); `coneRatio` early exit restricted to `i >= 4 && dot(z, z) <= 4.0`; excluded from `df64MinConeWorld`. | `64` / `240` | `kConeSierp`/`kConeSierpDf = mix(5.0, 24.0, effectiveSettle)`, `maxIterCap = mix(clamp(28*s, 28, 72), clamp(64*s, 64, 160), effectiveSettle)` |
| `4` | **Mandelbox** | Bailout `1e4` + `!didIter` outer-sphere fallback `lenD - 20.0 * exp2(log2Zoom)` (`f32`/`df64`/CPU) for zoomed-out `0.04×` silhouettes; `fixR2 = max(safeMinR2, fixR2)`; `coneRatio` early exit gated on `i >= 5 && dot(z, z) <= 16.0`; scale-aware local Lipschitz stepper (`minLip ∈ [0.45, 1.0]`); `kConeMbox = mix(16.0, 96.0)` (`f32`) / `mix(12.0, 48.0)` (`df64`). | `64` / `180` | `mix(clamp(uniformLog2Zoom + 8.0, 28.0, 44.0), 80.0, effectiveSettle)` (no `f32→df64` settled LOD drop) |
| `5` | **Apollonian** | `Lattice Twist` post-inversion YZ rotation; `Cell Shift` lateral X/Z wrap; power-of-2 fold shifts; pre-rescale `k > 1e15`; exact period-2 cycle early exit (`!hasTwist && !hasShift && i < n - 1 && maxFolded < 0.9995 && maxInv < 0.9995`); no `coneRatio` early exit; local Lipschitz stepper (`minLip = 0.45`). | `80` / `180` | `mix(32.0, 56.0, effectiveSettle)` (`56.0` in `f32` & `df64`) |

---

## 5. Normals, Hit-Polarity IGN AO & Single-Pass Linear HDR

1. **Analytic Slicer Cut-Face Normal Shortcut (`phase == 6`)**: When a hit sits on a slicer plane (`abs(hitPlaneWorld) <= max(hitThreshold * 4.0, normalEpsWorld * 0.75)`), evaluates 1 unsliced DE probe at the hit point; whenever `rawFractalDist < -normalEpsWorld * 2.0` (deep inside the sliced solid away from bevels), skips normal finite differences and assigns `hitNormal` analytically from `-sMask` (`World X/Y/Z`) or `-camForward` (`View Peel`), oriented toward the camera.
2. **Interactive 3-Tap Forward vs. Settled 4-Tap Tetrahedral Normals**:
   - Finite-difference step floors at `df64FloorFrac / worldScale` (`6.0x` non-Menger `df64`, `1e-15` Menger `tf`), using `pixelScale = 1.0 / max(720.0, resolution.y * focalLength)` so `0.25×`–`0.5×` DPR interactive frames do not bloat `effectiveEpsilon`, `normalEpsWorld`, or `evalCone`.
   - Interactive frames (`uniformInteracting > 0.5`) evaluate 3 forward-difference taps (`+ex, +ey, +ez`) against `hitCenterSigned` at matched `evalCone`, saving 25% of normal DE cost; settled passes evaluate full 4-tap tetrahedral normals at `0.25 * hitConeWorld`. Both flip toward the camera on unsliced interior hits (`dot(unitNormal, rayDirection) > 0.0`).
3. **Hit-Polarity 1-Tap IGN AO**: Settled passes evaluate 1 stratified Interleaved Gradient Noise AO tap keyed on `uniformSampleIndex`, applying `ddWorld = max(0.0, data.x * hitSign)` so hollow-shell interiors do not invert overhang occlusion.
4. **Single-Pass Linear HDR → ACES/sRGB Parity**: WGSL outputs linear HDR `clamp(rawColor * 1.35, vec3(0.0), vec3(4.0)) * fogFactor` with **no** manual shader ACES curve. Offscreen `writeRT` accumulation passes run under `NoToneMapping` + `LinearSRGBColorSpace`; the final `textureLoad` blit renders once under Three.js `ACESFilmicToneMapping` + `SRGBColorSpace` (never wrapping `blitMaterial` in `renderOutput`).

---

## 6. Build-Time WGSL Compaction & CPU Transpiler Rules

- **Modular Shader Layout**: Pure WGSL string fragments live in `src/shaders/math/{shared,f32,df64,tf72}.ts`, `src/shaders/core/{slicer,shading,raymarcher,dispatch}.ts`, and `src/shaders/fractals/{types,mandelbulb,menger,julia,sierpinski,mandelbox,apollonian,index}.ts`, composed by zero-TSL [`src/shaders/assemble.ts`](../src/shaders/assemble.ts) and wrapped in [`src/shaders/fractalEngine.ts`](../src/shaders/fractalEngine.ts).
- **Entrypoint Order**: Keep `export const renderFractal = /*#__PURE__*/ wgslFn(...)` first in [`src/shaders/fractalEngine.ts`](../src/shaders/fractalEngine.ts), followed by `renderFractalF32`, `renderFractalDf64`, and lazy `getRenderFractalDf64(useFma)` (`renderFractalDf64Fma`).
- **Backtick-Only WGSL Fragments**: Every WGSL declaration, snippet, and expression across `src/shaders/**/*.ts` **must** live inside backtick template literals (`` `...` ``), never single/double-quoted strings. `wgslCompactPlugin()` ([`vite.config.ts`](../vite.config.ts)) dynamically collects private WGSL symbols by frequency across all non-test `src/shaders/**/*.ts` modules, renames them consistently (top 26 get 1-char `A..Z`), and strips comments exclusively inside backtick literals.
- **Full-Line `//` Comments Only Inside WGSL Templates**: Because `wgslCompactPlugin()` filters `!l.startsWith('//')` after trimming each line, always put WGSL comments on their own dedicated `// ...` lines — never append trailing inline `// ...` comments after WGSL statements on the same line.
- **WGSL `select` Argument Order**: WGSL `select(falseVal, trueVal, condition)` is **false-first** (the opposite of TSL `select(condition, trueVal, falseVal)`).
- **CPU WGSL Transpilers**: [`src/shaders/fractalEngine.test.ts`](../src/shaders/fractalEngine.test.ts) (`compileWGSLModule`) transpiles live `(renderFractal as any).functionNode.code` in `f32Mode` (`Math.fround`) and recursively transforms/executes all 4 production shaders (`renderFractal`, `renderFractalF32`, `renderFractalDf64`, `renderFractalDf64Fma`) through `wgslCompactPlugin()`, while [`.agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs`](../.agents/skills/wgsl-fractal-authoring/scripts/probe-raymarch.mjs) transpiles directly from [`src/shaders/assemble.ts`](../src/shaders/assemble.ts) and [`src/fractals/catalog.ts`](../src/fractals/catalog.ts). Extend both transpilers whenever introducing new WGSL syntax or intrinsics.
