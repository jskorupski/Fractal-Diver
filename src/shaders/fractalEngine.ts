/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { wgslFn } from 'three/tsl';

/**
 * Core WebGPU Shading Language (WGSL) raymarching engine compiled via Three.js TSL.
 *
 * Architecture Overview:
 * 1. Dual-Regime Precision (`uniformPrecisionMode`):
 *    - Mode `0` (Fast `f32` Camera-Relative): Evaluates `pt = uniformOriginHi + (uniformOriginLo + deltaFrac)`
 *      with zero `uniformOffset` cancellation and minimal register pressure.
 *    - Mode `1` (Deep-Zoom `df64` + 72-bit `tf`): Uses hoisted `zeroMask: u32` XOR `dfBarrier` guards
 *      against `-ffast-math` reassociation, 4-barrier `dfTwoSum`, Hida/Li/Bailey QD `sloppyAdd`, and
 *      runtime-verified `dfTwoProd`/`dfTwoSqr` — defaulting to lean 4/3-barrier bitwise-split
 *      (`& 0xfffff000u`, safe on double-rounding mobile Vulkan drivers like Adreno 750 and fusible into
 *      single-cycle `mad.f32` partial products), or upgrading lazily to 2-op hardware `fma(a, b, -p)` via
 *      `getRenderFractalDf64(true)` once `probeHardwareFmaKernel(device)` confirms exact `p + r == a * b`
 *      reconstruction — plus 72-bit triple-float modular folding for Menger Sponge (`type 1`) across `1x`
 *      to `10^13x` magnifications while keeping the primary raymarch loop in single-precision `f32`.
 * 2. Continuous Pixel-Cone Detail, Local Lipschitz Stepping & Grazing Closure:
 *    - Computes continuous `iterFloat` from `uniformLog2Zoom` and `totalDist`, smoothly blending
 *      adjacent iterations via `smoothstep` (`0` LOD popping) and applying $C^1$-smooth pixel-cone
 *      early exits (`coneRatio` / `derivWorld * coneWorld`).
 *    - Keeps exact Euclidean SDFs (`Menger 1` at `omega = 1.35`, `Sierpinski 3` at `omega = 1.50`) on
 *      standard over-relaxed sphere tracing (`minLip = 1.0`), while non-exact conservative DEs
 *      (`Mandelbulb 0`, `Julia 2` at `minLip = 0.38`, scale-aware `Mandelbox 4` in `[0.45, 1.0]`,
 *      `Apollonian 5` at `0.45`) use `omega = 1.25` with local ray-slope Lipschitz relaxation and
 *      conservative `0.85 * r` step-back preserving `(prevDist, prevSigned, hasPrev)` so hollow-shell
 *      secant refinement never punches through thin geometry.
 *    - Pairs the fixed unsliced near-clip window (`totalDist < 0.38`) and final-sample exhaustion
 *      fallback (`5x` interactive / `12x` settled) with closest-approach grazing closure
 *      (`bestRatio < 5.0` using `bestStepCount`) so rays grazing foreground lobes never black out
 *      mid-air behind them while escaped sky rays remain untouched.
 * 3. Curated 3-Knob Parameters, Normals, Stochastic 1-Tap IGN AO, & Scale-Invariant Fog:
 *    - `uniformParameters.(y, z, w)` maps cleanly to bounded per-fractal sliders defined in
 *      `FRACTAL_PARAM_SPECS` (with bit-for-bit identical default renders and CPU float64 parity).
 *    - 4-tap tetrahedral central differences with `df64`-tightened stencil floor, Halton sub-pixel
 *      jitter, 1-tap Interleaved Gradient Noise AO (`uniformSampleIndex`), single-pass linear HDR
 *      lighting (tone-mapped once by Three.js `ACESFilmicToneMapping`), and scale-invariant canyon fog.
 */
function buildRenderFractalEntry(
  fnName: string,
  fractalDataFnName: string,
  regime: string = 'dual',
): string {
  const df64FloorExpr =
    `let df64FloorFrac = select(6.0 * maxOriginAbs * 7.105427e-15, 1e-15, uniformType == 1);`;
  const epsFloorBlock =
    regime === 'f32'
      ? `let epsFloorFrac = f32FloorFrac;`
      : regime === 'df64'
        ? `${df64FloorExpr}
      let epsFloorFrac = df64FloorFrac;`
        : `${df64FloorExpr}
      let epsFloorFrac = select(f32FloorFrac, df64FloorFrac, uniformPrecisionMode == 1);`;
  const df64StepCapLogic = `var interactiveDfSteps = 80.0;
    var settledDfSteps = 240.0;
    if (uniformType == 0) { interactiveDfSteps = 64.0; settledDfSteps = 180.0; } else if (uniformType == 2) { interactiveDfSteps = 72.0; settledDfSteps = 192.0; } else if (uniformType == 4) { interactiveDfSteps = 64.0; settledDfSteps = 180.0; } else if (uniformType == 5) { settledDfSteps = 180.0; }`;
  const df64StepCapBlock =
    regime === 'f32'
      ? ''
      : regime === 'df64'
        ? `\n    ${df64StepCapLogic}\n    maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle)));`
        : `\n    ${df64StepCapLogic}\n    if (uniformPrecisionMode == 1) { maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle))); }`;
  const maxOriginTopExpr =
    `let maxOriginAbsTop = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));`;
  const df64MinConeBlock =
    regime === 'f32'
      ? `\n    let df64MinConeWorld = 0.0;`
      : regime === 'df64'
        ? `\n    ${maxOriginTopExpr}\n    let df64MinConeWorld = select(0.0, 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, uniformType != 1 && uniformType != 3);`
        : `\n    ${maxOriginTopExpr}\n    let df64MinConeWorld = select(0.0, 12.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, uniformPrecisionMode == 1 && uniformType != 1 && uniformType != 3);`;
  const df64IterCapLogic = `if (uniformType == 0) {
        let mbScale = 3.0 / max(0.85, log2(max(1.5, uniformParameters.y)));
        maxIterCap = mix(clamp(24.0 * mbScale, 24.0, 56.0), clamp(42.0 * mbScale, 42.0, 96.0), effectiveSettle);
      }
      else if (uniformType == 1) { maxIterCap = mix(26.0, 36.0, effectiveSettle); }
      else if (uniformType == 2) { maxIterCap = mix(320.0, 560.0, effectiveSettle); }
      else if (uniformType == 3) { maxIterCap = clamp(64.0 / max(0.32, log2(max(1.25, uniformParameters.y))), 64.0, 160.0); }
      else if (uniformType == 4) { maxIterCap = mix(clamp(uniformLog2Zoom + 12.0, 36.0, 56.0), 80.0, effectiveSettle); }
      else if (uniformType == 5) { maxIterCap = mix(32.0, 56.0, effectiveSettle); }`;
  const df64IterCapBlock =
    regime === 'f32'
      ? ''
      : regime === 'df64'
        ? `\n    var maxIterCap = 384.0;\n    ${df64IterCapLogic}`
        : `\n    var maxIterCap = 384.0;\n    if (uniformPrecisionMode == 1) {\n      ${df64IterCapLogic}\n    }`;
  const iterUpperBound = regime === 'f32' ? `384.0` : `maxIterCap`;
  const sMaskExpr = `let sMask = select(select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), uniformSlicerAxis == 1), vec3<f32>(1.0, 0.0, 0.0), uniformSlicerAxis == 0);
      let dirAxis = dot(rayDirection, sMask);`;
  const slicerOriginBlock =
    regime === 'f32'
      ? `${sMaskExpr}
      let origAxisFrac = (dot(uniformOriginHi, sMask) - uniformSlicerOffset) + dot(uniformOriginLo, sMask);`
      : `${sMaskExpr}
      let zeroMask = bitcast<u32>(abs(uniformZeroGuard));
      let oAxisDf = dfAddF32(dfSubF32(vec2<f32>(dot(uniformOriginHi, sMask), dot(uniformOriginLo, sMask)), uniformSlicerOffset, zeroMask), dot(uniformOriginSub, sMask), zeroMask);
      let origAxisFrac = oAxisDf.x + oAxisDf.y;`;
  return `
  fn ${fnName}(
    vUv: vec2<f32>,
    uniformResolution: vec2<f32>,
    uniformType: i32,
    uniformOriginHi: vec3<f32>,
    uniformOriginLo: vec3<f32>,
    uniformOriginSub: vec3<f32>,
    uniformWorldScale: f32,
    uniformLog2Zoom: f32,
    uniformRotation: mat3x3<f32>,
    uniformZeroGuard: f32,
    uniformPrecisionMode: i32,
    uniformJitter: vec2<f32>,
    uniformSampleIndex: i32,
    uniformInteracting: f32,
    uniformInteractionType: i32,
    uniformAdaptiveIterations: f32,
    uniformAdaptiveSettledIterations: f32,
    uniformSettleTime: f32,
    uniformInteractiveSteps: f32,
    uniformSettledSteps: f32,
    uniformInteractiveEpsilon: f32,
    uniformSettledEpsilon: f32,
    uniformSlicerEnabled: f32,
    uniformSlicerOffset: f32,
    uniformSlicerAxis: i32,
    uniformParameters: vec4<f32>,
    uniformBaseColor: vec3<f32>,
    uniformAccentColor: vec3<f32>
  ) -> vec4<f32> {
    var resolution = uniformResolution;
    if (resolution.x <= 0.0) { resolution.x = 1.0; }
    if (resolution.y <= 0.0) { resolution.y = 1.0; }
    let jitteredUv = vUv + uniformJitter / resolution;
    let uvCoords = (jitteredUv - 0.5) * vec2<f32>(resolution.x / resolution.y, 1.0);

    let zoomScale = exp2(uniformLog2Zoom);
    let camForward = uniformRotation * vec3<f32>(0.0, 0.0, 1.0);
    let peelDepthWorld = max(0.42, 5.0 + uniformSlicerOffset * 2.5);
    let focalLength = select(1.5, clamp(uniformParameters.x, 0.5, 3.0), uniformParameters.x > 0.1);
    let focalOctaves = log2(focalLength / 1.5);
    let rayDirection = uniformRotation * normalize(vec3<f32>(uvCoords, focalLength));

    var totalDist = 0.25;
    var prevDist = 0.25;
    var prevSigned = 0.0;
    var hasPrev = false;
    var wasOverRelaxed = false;
    var prevRawRadius = 0.0;
    var prevStepRadius = 0.0;
    var prevStepLength = 0.0;
    var localLip = 1.0;
    var relaxCooldown = 0;
    var stepCount = 0;
    var isHit = false;
    var hitOrbitTrap = 0.0;
    var hitIterFloat = 1.0;
    var hitSign: f32 = 1.0;
    var hitCenterSigned: f32 = 0.0;
    var lastDist = 1e30;
    var lastValidDist = 0.25;
    var hasValidLastDist = false;
    var lastSigned: f32 = 1.0;
    var lastOrbitTrap = 0.0;
    var lastIterFloat = 1.0;
    var bestRatio = 1e30;
    var bestDist = 0.25;
    var bestSigned: f32 = 1.0;
    var bestOrbitTrap = 0.0;
    var bestIterFloat = 1.0;
    var bestStepCount: i32 = 0;

    let clampedSettle = clamp(uniformSettleTime, 0.0, 1.0);
    let interactiveTargetSteps = clamp(uniformInteractiveSteps, 1.0, 800.0);
    let settledTargetSteps = clamp(uniformSettledSteps, 1.0, 800.0);
    let baseSteps = mix(interactiveTargetSteps, settledTargetSteps, clampedSettle);
    var maxSteps = i32(baseSteps);${df64StepCapBlock}

    let pixelScale = 1.0 / max(720.0, resolution.y * focalLength);
    let effectiveEpsilon = max(pixelScale * 0.35, mix(uniformInteractiveEpsilon, uniformSettledEpsilon, clampedSettle));
    let effectiveSettle = select(clampedSettle, 0.0, uniformInteracting > 0.5);${df64IterCapBlock}
    let baseIter = mix(uniformAdaptiveIterations, uniformAdaptiveSettledIterations, effectiveSettle);
    let itersPerOctave = getItersPerOctave(uniformType, uniformParameters.y);
    // Non-exact conservative DEs (Mandelbulb 0, Julia 2, Mandelbox 4, Apollonian 5) have
    // |grad(DE)| ~ 0.25-0.36 near surfaces; track local ray slope down to a safe floor
    // (0.38 for Julia folds, scale-aware for positive-scale Mandelbox) while keeping exact SDFs (1, 3) at 1.0.
    let mboxScaleAbs = abs(uniformParameters.y);
    let mboxMinLip = clamp(((mboxScaleAbs - 1.0) / (mboxScaleAbs + 1.0)) * 1.35, 0.45, 1.0);
    let useConservativeLip = uniformType == 0 || uniformType == 2 || uniformType == 4 || uniformType == 5;
    let consMinLip = select(select(0.45, 0.38, uniformType == 2), mboxMinLip, uniformType == 4);
    let minLip = select(1.0, consMinLip, useConservativeLip);
    let baseOmega = select(select(1.35, 1.50, uniformType == 3), 1.25, useConservativeLip);
    let escapeDist = mix(50.0, 100.0, clampedSettle) * max(1.0, zoomScale);${df64MinConeBlock}

    var phase: i32 = 0;
    var stepIdx: i32 = 0;
    var hitGeomInit = false;
    var hitDeltaFrac = vec3<f32>(0.0, 0.0, 0.0);
    var normalEpsWorld: f32 = 0.0;
    var normalEpsFrac: f32 = 0.0;
    var hitNormalConeWorld: f32 = 0.0;
    var hitAoConeWorld: f32 = 0.0;
    var sliceOrigAxisFrac: f32 = 0.0;
    var sliceDirAxis: f32 = 0.0;
    var sliceNormalVec = vec3<f32>(0.0, 0.0, -1.0);
    let fastNormal = uniformInteracting > 0.5;
    var d1: f32 = 0.0;
    var d2: f32 = 0.0;
    var d3: f32 = 0.0;
    var d4: f32 = 0.0;
    var distAO: f32 = 1.0;
    var hrWorld: f32 = 0.0;
    var aoDistScale: f32 = 0.05;
    var hitNormal = vec3<f32>(0.0, 0.0, -1.0);
    let k1 = vec3<f32>( 1.0, -1.0, -1.0);
    let k2 = vec3<f32>(-1.0, -1.0,  1.0);
    let k3 = vec3<f32>(-1.0,  1.0, -1.0);
    let k4 = vec3<f32>( 1.0,  1.0,  1.0);
    let minHitDist = select(0.38, 0.0, uniformSlicerEnabled > 0.5);
    let isViewPeel = uniformSlicerEnabled > 0.5 && uniformSlicerAxis == 3;
    if (uniformSlicerEnabled > 0.5) {
      if (uniformSlicerAxis == 3) {
        sliceNormalVec = -camForward;
        let dirFwd = dot(rayDirection, camForward);
        if (dirFwd > 1e-6) {
          let tPlane = peelDepthWorld / dirFwd;
          if (tPlane > escapeDist) {
            return vec4<f32>(0.0, 0.0, 0.0, 1.0);
          }
          let safeGap = max(0.0005, (2.0 * effectiveEpsilon * tPlane) / max(0.05, dirFwd));
          let safeT = tPlane - safeGap;
          if (safeT > totalDist) {
            totalDist = safeT;
            prevDist = safeT;
            lastValidDist = safeT;
          }
        }
      } else {
        ${slicerOriginBlock}
        sliceOrigAxisFrac = origAxisFrac;
        sliceDirAxis = dirAxis;
        sliceNormalVec = -sMask;
        let startPlaneFrac = origAxisFrac + dirAxis * (totalDist * uniformWorldScale);
        if (startPlaneFrac < 0.0) {
          if (dirAxis <= 1e-12) {
            return vec4<f32>(0.0, 0.0, 0.0, 1.0);
          }
          let tPlane = (-origAxisFrac * zoomScale) / dirAxis;
          if (tPlane > escapeDist) {
            return vec4<f32>(0.0, 0.0, 0.0, 1.0);
          }
          let safeGap = max(0.0005, (2.0 * effectiveEpsilon * tPlane) / max(0.05, dirAxis));
          let safeT = tPlane - safeGap;
          if (safeT > totalDist) {
            totalDist = safeT;
            prevDist = safeT;
            lastValidDist = safeT;
          }
        }
      }
    }

    for (var loopIter: i32 = 0; loopIter < 1032; loopIter = loopIter + 1) {
      var threshold: f32 = 0.0;
      var iterFloat: f32 = hitIterFloat;
      var evalDelta = vec3<f32>(0.0, 0.0, 0.0);
      var evalCone: f32 = 0.0;

      if (phase == 0) {
        if (stepIdx >= maxSteps) {
          let exhaustMult = mix(5.0, 12.0, effectiveSettle);
          if (stepCount > 0 && hasValidLastDist && lastValidDist >= minHitDist && lastValidDist < escapeDist && lastDist < max(0.0000005, effectiveEpsilon * lastValidDist) * exhaustMult) {
            totalDist = lastValidDist;
            isHit = true;
            hitOrbitTrap = lastOrbitTrap;
            hitIterFloat = lastIterFloat;
            hitSign = select(select(1.0, -1.0, lastSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
            hitCenterSigned = lastSigned;
            phase = 1;
          } else if (stepCount > 0 && bestRatio < 5.0 && bestDist >= minHitDist && bestDist < escapeDist) {
            // Closest valid angular approach fallback closes grazing silhouette holes when rays exhaust steps mid-air behind a foreground lobe.
            totalDist = bestDist;
            isHit = true;
            hitOrbitTrap = bestOrbitTrap;
            hitIterFloat = bestIterFloat;
            hitSign = select(select(1.0, -1.0, bestSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
            hitCenterSigned = bestSigned;
            stepCount = bestStepCount;
            phase = 1;
          } else {
            break;
          }
        }
        if (phase == 0) {
          threshold = max(0.0000005, effectiveEpsilon * totalDist);
          let coneOctaves = max(0.0, uniformLog2Zoom + log2(5.0 / max(0.25, totalDist)) + focalOctaves);
          iterFloat = clamp(baseIter + coneOctaves * itersPerOctave, 1.0, ${iterUpperBound});
          evalCone = max(max(pixelScale * 0.35, effectiveEpsilon) * totalDist, df64MinConeWorld);
          evalDelta = rayDirection * (totalDist * uniformWorldScale);
        }
      }

      if (phase > 0) {
        if (!hitGeomInit) {
          hitGeomInit = true;
          hitDeltaFrac = rayDirection * (totalDist * uniformWorldScale);
          let hitThreshold = max(0.0000005, effectiveEpsilon * totalDist);
          let hitConeWorld = max(pixelScale * 0.35, effectiveEpsilon) * totalDist;
          hitNormalConeWorld = select(max(hitConeWorld * 0.25, df64MinConeWorld), max(hitConeWorld, df64MinConeWorld), fastNormal);
          hitAoConeWorld = max(hitConeWorld * 0.5, df64MinConeWorld);
          let pixelFootprint = pixelScale * totalDist;
          let maxOriginAbs = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));
          let f32FloorFrac = 4.0 * maxOriginAbs * 1.1920929e-7;
          ${epsFloorBlock}
          let epsFloorWorld = epsFloorFrac / max(1e-30, uniformWorldScale);
          normalEpsWorld = max(max(hitThreshold * 2.5, pixelFootprint * 0.75), epsFloorWorld);
          normalEpsFrac = normalEpsWorld * uniformWorldScale;
          if (uniformSlicerEnabled > 0.5) {
            let hitPlaneWorld = select(
              (sliceOrigAxisFrac + sliceDirAxis * (totalDist * uniformWorldScale)) * zoomScale,
              dot(hitDeltaFrac, camForward) * zoomScale - peelDepthWorld,
              isViewPeel
            );
            if (abs(hitPlaneWorld) <= max(hitThreshold * 4.0, normalEpsWorld * 0.75)) {
              phase = 6;
            }
          }
        }
        iterFloat = hitIterFloat;
        if (phase == 6) {
          evalDelta = hitDeltaFrac;
          evalCone = hitNormalConeWorld;
        } else if (phase == 1) {
          evalDelta = select(hitDeltaFrac + k1 * normalEpsFrac, hitDeltaFrac + vec3<f32>(normalEpsFrac, 0.0, 0.0), fastNormal);
          evalCone = hitNormalConeWorld;
        } else if (phase == 2) {
          evalDelta = select(hitDeltaFrac + k2 * normalEpsFrac, hitDeltaFrac + vec3<f32>(0.0, normalEpsFrac, 0.0), fastNormal);
          evalCone = hitNormalConeWorld;
        } else if (phase == 3) {
          evalDelta = select(hitDeltaFrac + k3 * normalEpsFrac, hitDeltaFrac + vec3<f32>(0.0, 0.0, normalEpsFrac), fastNormal);
          evalCone = hitNormalConeWorld;
        } else if (phase == 4) {
          evalDelta = hitDeltaFrac + k4 * normalEpsFrac;
          evalCone = hitNormalConeWorld;
        } else {
          evalDelta = hitDeltaFrac + hitNormal * (hrWorld * uniformWorldScale);
          evalCone = hitAoConeWorld;
        }
      }

      var data = vec2<f32>(10.0, 0.0);
      var peelWorld: f32 = 0.0;
      if (isViewPeel) {
        peelWorld = dot(evalDelta, camForward) * zoomScale - peelDepthWorld;
      }
      if (isViewPeel && phase == 0 && -peelWorld > threshold * 2.0) {
        data = vec2<f32>(-peelWorld, 0.0);
      } else {
        data = ${fractalDataFnName}(
          uniformOriginHi,
          uniformOriginLo,
          uniformOriginSub,
          evalDelta,
          uniformType,
          uniformParameters,
          iterFloat,
          evalCone,
          effectiveSettle,
          select(select(uniformSlicerEnabled, 0.0, uniformSlicerAxis == 3), 0.0, phase == 6),
          uniformSlicerOffset,
          uniformSlicerAxis,
          uniformLog2Zoom,
          uniformZeroGuard,
          uniformPrecisionMode
        );
        if (isViewPeel && phase != 6) {
          data.x = max(data.x, -peelWorld);
        }
      }

      if (phase == 0) {
        let signedDist = data.x;
        if (!(signedDist >= 0.0 || signedDist < 0.0)) { break; }
        let dist = select(abs(signedDist), signedDist, uniformSlicerEnabled > 0.5);
        lastDist = dist;
        lastValidDist = totalDist;
        hasValidLastDist = true;
        lastSigned = signedDist;
        lastOrbitTrap = data.y;
        lastIterFloat = iterFloat;

        // Track observed local ray slope |d_prev - d| / stepLen so conservative DEs can relax
        // safely down toward minLip while snapping immediately back to 1.0 on overshoot or steepening.
        if (minLip < 0.999 && hasPrev && prevStepLength > 1e-12) {
          let slope = abs(prevRawRadius - dist) / prevStepLength;
          let targetLip = clamp(slope * 1.35, minLip, 1.0);
          if (targetLip > localLip) {
            localLip = targetLip;
          } else if (relaxCooldown == 0) {
            localLip = localLip + (targetLip - localLip) * 0.4;
          }
        }
        let effRadius = select(dist, dist / localLip, minLip < 0.999);

        if (wasOverRelaxed && (prevStepLength > (prevStepRadius + max(0.0, effRadius)) * 0.95 || (hasPrev && prevSigned * signedDist < 0.0) || (minLip < 0.999 && prevRawRadius - dist > prevStepLength * localLip * 1.05))) {
          totalDist = prevDist + 0.85 * prevRawRadius;
          lastDist = 1e30;
          hasValidLastDist = false;
          wasOverRelaxed = false;
          localLip = 1.0;
          relaxCooldown = 4;
          stepIdx = stepIdx + 1;
          stepCount = stepCount + 1;
          continue;
        }

        // Record closest valid post-clip angular approach strictly AFTER the step-back guard
        // so rejected over-relaxed samples never pollute bestRatio.
        if (totalDist >= minHitDist && dist >= 0.0) {
          let curRatio = dist / threshold;
          if (curRatio < bestRatio) {
            bestRatio = curRatio;
            bestDist = totalDist;
            bestSigned = signedDist;
            bestOrbitTrap = data.y;
            bestIterFloat = iterFloat;
            bestStepCount = stepCount;
          }
        }

        if (totalDist >= minHitDist && hasPrev && prevSigned * signedDist < 0.0 && abs(prevSigned) < max(0.2, (totalDist - prevDist) * 2.0)) {
          let tFrac = abs(prevSigned) / (abs(prevSigned) + abs(signedDist) + 1e-10);
          let crossDist = prevDist + (totalDist - prevDist) * tFrac;
          if (crossDist < minHitDist) {
            totalDist = minHitDist + 0.04;
            lastDist = 1e30;
            hasValidLastDist = false;
            hasPrev = false;
            wasOverRelaxed = false;
            localLip = 1.0;
            stepIdx = stepIdx + 1;
            continue;
          }
          totalDist = crossDist;
          isHit = true;
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          hitSign = select(select(1.0, -1.0, prevSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
          hitCenterSigned = 0.0;
          phase = 1;
          continue;
        }

        if (dist < threshold) {
          if (totalDist < minHitDist) {
            totalDist = totalDist + max(0.05, dist);
            lastDist = 1e30;
            hasValidLastDist = false;
            hasPrev = false;
            wasOverRelaxed = false;
            localLip = 1.0;
            stepIdx = stepIdx + 1;
            continue;
          }
          isHit = true;
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          let approachSign = select(signedDist, prevSigned, hasPrev);
          hitSign = select(select(1.0, -1.0, approachSign < 0.0), 1.0, uniformSlicerEnabled > 0.5);
          hitCenterSigned = signedDist;
          phase = 1;
          continue;
        }

        let useLipStep = minLip < 0.999 && totalDist >= 0.60 && dist >= threshold * 4.0 && relaxCooldown == 0;
        let stepRadius = select(dist, effRadius, useLipStep);
        let baseStep = max(threshold * 0.25, stepRadius);
        var activeOmega = baseOmega;
        if (totalDist < 0.60 || dist < threshold * 12.0 || relaxCooldown > 0) {
          activeOmega = 1.0;
        }
        if (relaxCooldown > 0) { relaxCooldown = relaxCooldown - 1; }
        let stepLen = baseStep * activeOmega;

        prevDist = totalDist;
        prevSigned = signedDist;
        hasPrev = true;
        wasOverRelaxed = select(activeOmega > 1.01, stepLen > dist * 1.01, minLip < 0.999);
        prevRawRadius = dist;
        prevStepRadius = stepRadius;
        prevStepLength = stepLen;
        totalDist = totalDist + stepLen;
        stepIdx = stepIdx + 1;
        stepCount = stepCount + 1;

        if (totalDist > escapeDist) { break; }
      } else if (phase == 6) {
        if (data.x < -normalEpsWorld * 2.0) {
          hitNormal = select(sliceNormalVec, -sliceNormalVec, dot(sliceNormalVec, rayDirection) > 0.0);
          if (uniformInteracting < 0.5 && clampedSettle > 0.01) {
            aoDistScale = max(0.05, totalDist / 5.0);
            let ign = fract(52.9829189 * fract(dot(vUv * resolution, vec2<f32>(0.06711056, 0.00583715)) + f32(uniformSampleIndex) * 0.61803398875));
            hrWorld = (0.015 + 0.060 * clamp(0.15 + 0.85 * ign, 0.05, 1.0)) * aoDistScale;
            phase = 5;
          } else {
            break;
          }
        } else {
          phase = 1;
        }
      } else if (phase == 1) {
        d1 = data.x;
        phase = 2;
      } else if (phase == 2) {
        d2 = data.x;
        phase = 3;
      } else if (phase == 3) {
        d3 = data.x;
        if (fastNormal) {
          let rawNormal = vec3<f32>(d1 - hitCenterSigned, d2 - hitCenterSigned, d3 - hitCenterSigned);
          let rawNorm2 = dot(rawNormal, rawNormal);
          let safeRaw = select(-rayDirection, rawNormal, rawNorm2 > 1e-24);
          let unitNormal = normalize(safeRaw);
          hitNormal = select(unitNormal, -unitNormal, dot(unitNormal, rayDirection) > 0.0);
          break;
        }
        phase = 4;
      } else if (phase == 4) {
        d4 = data.x;
        let rawNormal = k1 * d1 + k2 * d2 + k3 * d3 + k4 * d4;
        let rawNorm2 = dot(rawNormal, rawNormal);
        let safeRaw = select(-rayDirection, rawNormal, rawNorm2 > 1e-24);
        let unitNormal = normalize(safeRaw);
        hitNormal = select(unitNormal, -unitNormal, dot(unitNormal, rayDirection) > 0.0);

        if (uniformInteracting < 0.5 && clampedSettle > 0.01) {
          aoDistScale = max(0.05, totalDist / 5.0);
          let ign = fract(52.9829189 * fract(dot(vUv * resolution, vec2<f32>(0.06711056, 0.00583715)) + f32(uniformSampleIndex) * 0.61803398875));
          hrWorld = (0.015 + 0.060 * clamp(0.15 + 0.85 * ign, 0.05, 1.0)) * aoDistScale;
          phase = 5;
        } else {
          break;
        }
      } else {
        let ddWorld = max(0.0, data.x * hitSign);
        let occ = max(0.0, hrWorld - ddWorld) * 1.8;
        let targetAO = clamp(1.0 - 2.5 * (occ / aoDistScale), 0.0, 1.0);
        distAO = mix(1.0, targetAO, clampedSettle);
        break;
      }
    }

    if (isHit) {
      let normal = hitNormal;
      let stepAO = mix(0.15, 1.0, exp(-f32(stepCount) * 0.012));
      let ambientOcclusion = distAO * stepAO;

      let mainLightDir = uniformRotation * normalize(vec3<f32>(0.8, 1.2, -0.8));
      let mainDiffuse = max(0.0, dot(normal, mainLightDir));
      let fillLightDir = uniformRotation * normalize(vec3<f32>(-0.6, -0.2, -0.5));
      let fillDiffuse = max(0.0, dot(normal, fillLightDir));
      let diffuse = mainDiffuse * 0.65 + fillDiffuse * 0.22 + 0.13;

      let halfVector = normalize(mainLightDir - rayDirection);
      let specular = pow(max(0.0, dot(normal, halfVector)), 32.0) * 0.12;
      let rimBase = clamp(1.0 - max(0.0, dot(normal, -rayDirection)), 0.0, 1.0);
      let rim2 = rimBase * rimBase;
      let rim = rim2 * rim2;

      var baseColor = uniformBaseColor;
      var accentColor = uniformAccentColor;
      let colorFactor = clamp(hitOrbitTrap, 0.0, 1.0);
      let boostedFactor = smoothstep(0.0, 1.0, colorFactor);
      baseColor = mix(baseColor, accentColor, boostedFactor);

      let pApprox = uniformOriginHi + hitDeltaFrac;
      let variation = 0.5 + 0.5 * cos(pApprox * 1.25);
      baseColor = mix(baseColor, variation, 0.06);

      let rawColor = (baseColor * diffuse + vec3<f32>(specular) + vec3<f32>(rim * 0.15)) * ambientOcclusion;
      let finalColor = clamp(rawColor * 1.35, vec3<f32>(0.0), vec3<f32>(4.0));

      let fogDist = totalDist / max(1.0, exp2(min(120.0, uniformLog2Zoom) * 0.88));
      let fogFactor = exp(-max(0.0, fogDist - 5.5) * 0.25);
      return vec4<f32>(finalColor * fogFactor, 1.0);
    }

    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
`;
}

const WGSL_SHARED_CONSTANTS_AND_ITERS = `
  const POW2_NEG60: f32 = 8.673617379884035e-19;

  fn getItersPerOctave(fractalType: i32, param1: f32) -> f32 {
    if (fractalType == 0) {
      return max(0.45, 1.5 / max(1.0, log2(max(2.0, param1))));
    } else if (fractalType == 1) {
      return 1.0 / max(0.5, log2(max(1.5, param1)));
    } else if (fractalType == 2) {
      return 10.0;
    } else if (fractalType == 3) {
      return 1.0 / max(0.3, log2(max(1.25, param1)));
    } else if (fractalType == 4) {
      return 0.85;
    }
    return 0.75;
  }

  fn mandelbulbFinalDist(radius: f32, rLo: f32, derivative: f32, derivLog2: f32, pLen: f32, log2Zoom: f32) -> f32 {
    let safeR = select(radius, max(0.25, radius), radius < 1.0);
    let nearUnit = abs(radius - 1.0) < 1e-4 && radius >= 0.25;
    let dx = (radius - 1.0) + rLo;
    let logR = select(log(safeR), dx - 0.5 * dx * dx, nearUnit);
    let isInside = radius < 1.0 || (radius == 1.0 && rLo < 0.0);
    let factor = select(0.8, 0.3, isInside);
    let rawDist = 0.5 * logR * safeR / max(1e-30, derivative) * factor * exp2(log2Zoom - derivLog2);
    let zoomScale = exp2(log2Zoom);
    return select(
      max(-2.0 * zoomScale, min(rawDist, (pLen - 2.05) * zoomScale)),
      clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale),
      pLen <= 2.2
    );
  }

  fn juliaFinalDist(radius: f32, rLo: f32, derivative: f32, derivLog2: f32, pLen: f32, log2Zoom: f32) -> f32 {
    let safeR = select(radius, max(0.25, radius), radius < 1.0);
    let nearUnit = abs(radius - 1.0) < 1e-4 && radius >= 0.25;
    let dx = (radius - 1.0) + rLo;
    let logR = select(log(safeR), dx - 0.5 * dx * dx, nearUnit);
    let isInside = radius < 1.0 || (radius == 1.0 && rLo < 0.0);
    let factor = select(0.5, 0.2, isInside);
    let rawDist = factor * safeR * logR / max(1e-30, derivative) * exp2(log2Zoom - derivLog2);
    let zoomScale = exp2(log2Zoom);
    return select(
      max(-2.0 * zoomScale, min(rawDist, (pLen - 1.8) * zoomScale)),
      clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale),
      pLen <= 2.0
    );
  }
`;

const WGSL_DF64_TYPES_HEAD = `
  struct df3 {
    hi: vec3<f32>,
    lo: vec3<f32>,
  }

  struct tf {
    x: f32,
    y: f32,
    z: f32,
  }

  const PI_2_HI: f32 = 1.5707963705062866;
  const PI_2_LO: f32 = -4.371138828673793e-8;
  const PI_4_HI: f32 = 0.7853981852531433;
  const PI_4_LO: f32 = -2.1855694143368964e-8;
  const INV_SQRT2_HI: f32 = 0.7071067690849304;
  const INV_SQRT2_LO: f32 = 1.2101617485882343e-8;
  const LN2_HI: f32 = 0.6931471824645996;
  const LN2_LO: f32 = -1.9046542121259336e-9;

  // --- Fast-Math Barrier & Double-Float (df64) / Triple-Float (tf) Primitives ---
  // g = bitcast<u32>(abs(uniformZeroGuard)) is hoisted once per evaluation so dfBarrier
  // compiles to a single integer XOR (zero per-op abs) that blocks -ffast-math folding.

  fn dfBarrier(x: f32, g: u32) -> f32 {
    return bitcast<f32>(bitcast<u32>(x) ^ g);
  }

  fn dfBarrier3(v: vec3<f32>, g: u32) -> vec3<f32> {
    return vec3<f32>(dfBarrier(v.x, g), dfBarrier(v.y, g), dfBarrier(v.z, g));
  }

  fn dfQuickTwoSum(a: f32, b: f32, g: u32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    return vec2<f32>(s, b - v);
  }

  fn dfTwoSum(a: f32, b: f32, g: u32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    let sv = dfBarrier(s - v, g);
    let e1 = dfBarrier(a - sv, g);
    return vec2<f32>(s, e1 + (b - v));
  }
`;

// Lean 4/3-barrier bitwise-split dfTwoProd/dfTwoSqr (default safe path for all GPUs,
// including mobile Vulkan drivers where WGSL fma() double-rounds). Each 12x12-bit partial
// product is exact in IEEE-754 f32, allowing the GPU compiler to fuse into mad.f32.
const WGSL_DF64_TWO_PROD_SPLIT = `
  fn dfTwoProd(a: f32, b: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    let al = a - ah;
    let bh = bitcast<f32>(bitcast<u32>(b) & 0xfffff000u);
    let bl = b - bh;
    let e1 = dfBarrier(ah * bh - p, g);
    let e2 = dfBarrier(e1 + ah * bl, g);
    let e3 = dfBarrier(e2 + al * bh, g);
    return vec2<f32>(p, e3 + al * bl);
  }

  fn dfTwoSqr(a: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * a, g);
    let ah = bitcast<f32>(bitcast<u32>(a) & 0xfffff000u);
    let al = a - ah;
    let e1 = dfBarrier(ah * ah - p, g);
    let e2 = dfBarrier(e1 + (2.0 * ah) * al, g);
    return vec2<f32>(p, e2 + al * al);
  }
`;

// Hardware single-rounded FMA fast path, enabled lazily via getRenderFractalDf64(true)
// only after probeHardwareFmaKernel(device) verifies exact p + r == a * b on the active GPU.
const WGSL_DF64_TWO_PROD_FMA = `
  fn dfTwoProd(a: f32, b: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    return vec2<f32>(p, fma(a, b, -p));
  }

  fn dfTwoSqr(a: f32, g: u32) -> vec2<f32> {
    let p = dfBarrier(a * a, g);
    return vec2<f32>(p, fma(a, a, -p));
  }
`;

const WGSL_DF64_TYPES_TAIL = `
  // Hida/Li/Bailey (QD) sloppyAdd: 1x dfTwoSum + 1x dfQuickTwoSum (7 barriers vs 16).
  fn dfAdd(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b.x, g);
    return dfQuickTwoSum(s.x, dfBarrier(s.y + (a.y + b.y), g), g);
  }

  fn dfAddF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b, g);
    return dfQuickTwoSum(s.x, dfBarrier(s.y + a.y, g), g);
  }

  fn dfSub(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    return dfAdd(a, -b, g);
  }

  fn dfSubF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    return dfAddF32(a, -b, g);
  }

  fn dfMul(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b.x, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + (a.x * b.y + a.y * b.x), g), g);
  }

  fn dfMulF32(a: vec2<f32>, b: f32, g: u32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + a.y * b, g), g);
  }

  fn dfSqr(a: vec2<f32>, g: u32) -> vec2<f32> {
    let p = dfTwoSqr(a.x, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + (2.0 * a.x) * a.y, g), g);
  }

  fn dfDiv(a: vec2<f32>, b: vec2<f32>, g: u32) -> vec2<f32> {
    if (abs(b.x) < 1e-37) { return vec2<f32>(0.0, 0.0); }
    let invB = 1.0 / b.x;
    let q1 = dfBarrier(a.x * invB, g);
    let r = dfSub(a, dfMulF32(b, q1, g), g);
    return dfQuickTwoSum(q1, (r.x + r.y) * invB, g);
  }

  fn dfSqrt(a: vec2<f32>, g: u32) -> vec2<f32> {
    if (a.x <= 0.0) { return vec2<f32>(0.0, 0.0); }
    let x = dfBarrier(sqrt(a.x), g);
    let x2 = dfTwoSqr(x, g);
    let diff = dfSub(a, x2, g);
    let dx = (diff.x + diff.y) / (2.0 * x);
    return dfQuickTwoSum(x, dx, g);
  }

  fn dfInvSqrt(a: vec2<f32>, g: u32) -> vec2<f32> {
    if (a.x < 1e-36) { return vec2<f32>(0.0, 0.0); }
    let y = dfBarrier(inverseSqrt(a.x), g);
    let ay2 = dfMul(a, dfTwoSqr(y, g), g);
    let diff = dfAddF32(-ay2, 1.0, g);
    return dfQuickTwoSum(y, (diff.x + diff.y) * (0.5 * y), g);
  }

  fn dfFract(t: vec2<f32>, g: u32) -> vec2<f32> {
    let fh = t.x - trunc(t.x);
    let fy = t.y - trunc(t.y);
    var r = dfTwoSum(fh, fy, g);
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    if (r.x < 0.0 || (r.x == 0.0 && r.y < 0.0)) { r = dfAddF32(r, 1.0, g); }
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    return r;
  }

  fn dfTwoSum3(a: vec3<f32>, b: vec3<f32>, g: u32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    let sv = dfBarrier3(s - v, g);
    let e1 = dfBarrier3(a - sv, g);
    return df3(s, e1 + (b - v));
  }

  fn dfQuickTwoSum3(a: vec3<f32>, b: vec3<f32>, g: u32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    return df3(s, b - v);
  }

  fn df3Add(a: df3, b: df3, g: u32) -> df3 {
    let s = dfTwoSum3(a.hi, b.hi, g);
    return dfQuickTwoSum3(s.hi, dfBarrier3(s.lo + (a.lo + b.lo), g), g);
  }

  fn df3MulF32(a: df3, b: f32, g: u32) -> df3 {
    let px = dfMulF32(vec2<f32>(a.hi.x, a.lo.x), b, g);
    let py = dfMulF32(vec2<f32>(a.hi.y, a.lo.y), b, g);
    let pz = dfMulF32(vec2<f32>(a.hi.z, a.lo.z), b, g);
    return df3(vec3<f32>(px.x, py.x, pz.x), vec3<f32>(px.y, py.y, pz.y));
  }

  fn df3MulDf(a: df3, b: vec2<f32>, g: u32) -> df3 {
    let px = dfMul(vec2<f32>(a.hi.x, a.lo.x), b, g);
    let py = dfMul(vec2<f32>(a.hi.y, a.lo.y), b, g);
    let pz = dfMul(vec2<f32>(a.hi.z, a.lo.z), b, g);
    return df3(vec3<f32>(px.x, py.x, pz.x), vec3<f32>(px.y, py.y, pz.y));
  }

  fn df3DotSelf(a: df3, g: u32) -> vec2<f32> {
    let xx = dfSqr(vec2<f32>(a.hi.x, a.lo.x), g);
    let yy = dfSqr(vec2<f32>(a.hi.y, a.lo.y), g);
    let zz = dfSqr(vec2<f32>(a.hi.z, a.lo.z), g);
    return dfAdd(dfAdd(xx, yy, g), zz, g);
  }

  fn df3Length(a: df3, g: u32) -> vec2<f32> {
    return dfSqrt(df3DotSelf(a, g), g);
  }

  fn makePointDf(originHi: vec3<f32>, originLo: vec3<f32>, originSub: vec3<f32>, deltaFrac: vec3<f32>, g: u32) -> df3 {
    let subDelta = dfTwoSum3(originSub, deltaFrac, g);
    let loPart = df3Add(df3(originLo, vec3<f32>(0.0, 0.0, 0.0)), subDelta, g);
    return df3Add(df3(originHi, vec3<f32>(0.0, 0.0, 0.0)), loPart, g);
  }

  // --- Triple-Float (72-bit) Helpers for Menger Sponge ---

  fn tfAddF32(a: tf, b: f32, g: u32) -> tf {
    let s0 = dfTwoSum(a.x, b, g);
    let s1 = dfTwoSum(a.y, s0.y, g);
    let s2 = dfBarrier(a.z + s1.y, g);
    let r1 = dfTwoSum(s0.x, s1.x, g);
    let r2 = dfTwoSum(r1.y, s2, g);
    return tf(r1.x, r2.x, r2.y);
  }

  fn tfMulF32(a: tf, b: f32, g: u32) -> tf {
    let p0 = dfTwoProd(a.x, b, g);
    let p1 = dfTwoProd(a.y, b, g);
    let p2 = dfBarrier(a.z * b, g);
    let t0 = dfTwoSum(p0.y, p1.x, g);
    let t1 = dfBarrier(t0.y + dfBarrier(p1.y + p2, g), g);
    let r0 = dfTwoSum(p0.x, t0.x, g);
    let r1 = dfTwoSum(r0.y, t1, g);
    return tf(r0.x, r1.x, r1.y);
  }

  fn tfMengerFoldCoord(p: tf, s: tf, scale: f32, basePhase: f32, g: u32) -> f32 {
    let hx = p.x * 0.5;
    let hy = p.y * 0.5;
    let hz = p.z * 0.5;
    if (s.x < 4.0e6) {
      let p0 = dfTwoProd(hx, s.x, g);
      let f0 = p0.x - trunc(p0.x);
      let s1 = dfTwoSum(basePhase, f0, g);
      let lo = s1.y + (p0.y + hy * s.x + hx * s.y + hz * s.x);
      let uRaw = s1.x + lo;
      var u = uRaw - floor(uRaw);
      u = select(u, 0.0, u >= 1.0 || u < 0.0);
      return scale * abs(u * 2.0 - 1.0) - 1.0;
    }
    let p0 = dfTwoProd(hx, s.x, g);
    let p1 = dfTwoProd(hy, s.x, g);
    let p2 = dfTwoProd(hx, s.y, g);
    let p3 = dfTwoProd(hz, s.x, g);
    let p4 = dfTwoProd(hy, s.y, g);
    let p5 = dfTwoProd(hx, s.z, g);
    let f0x = p0.x - trunc(p0.x);
    let f0y = p0.y - trunc(p0.y);
    let f1x = p1.x - trunc(p1.x);
    let f1y = p1.y - trunc(p1.y);
    let f2x = p2.x - trunc(p2.x);
    let f2y = p2.y - trunc(p2.y);
    let f3x = p3.x - trunc(p3.x);
    let f4x = p4.x - trunc(p4.x);
    let f5x = p5.x - trunc(p5.x);
    let tail = (p3.y + p4.y + p5.y) + (hy * s.z + hz * s.y);
    let a01 = dfAdd(dfTwoSum(f0x, f1x, g), dfTwoSum(f2x, f3x, g), g);
    let a45 = dfAdd(dfTwoSum(f4x, f5x, g), dfTwoSum(basePhase, f0y, g), g);
    let aLo = dfTwoSum(f1y + f2y, tail, g);
    let total = dfAdd(dfAdd(a01, a45, g), aLo, g);
    let fl = floor(total.x);
    let rem = dfAddF32(total, -fl, g);
    var u = rem.x + rem.y;
    u = u - floor(u);
    u = select(u, 0.0, u >= 1.0 || u < 0.0);
    return scale * abs(u * 2.0 - 1.0) - 1.0;
  }

  // --- Double-Float Transcendentals & Complex Power ---

  fn dfComplexPowInt(cr: vec2<f32>, ci: vec2<f32>, expInt: i32, g: u32) -> vec4<f32> {
    if (expInt == 8) {
      let r1 = dfSub(dfSqr(cr, g), dfSqr(ci, g), g);
      let i1 = dfMul(cr, ci, g) * 2.0;
      let r2 = dfSub(dfSqr(r1, g), dfSqr(i1, g), g);
      let i2 = dfMul(r1, i1, g) * 2.0;
      let r3 = dfSub(dfSqr(r2, g), dfSqr(i2, g), g);
      let i3 = dfMul(r2, i2, g) * 2.0;
      return vec4<f32>(r3.x, r3.y, i3.x, i3.y);
    }
    var resR = vec2<f32>(1.0, 0.0);
    var resI = vec2<f32>(0.0, 0.0);
    var baseR = cr;
    var baseI = ci;
    var e = expInt;
    for (var bit: i32 = 0; bit < 6; bit = bit + 1) {
      if (e <= 0) { break; }
      if ((e % 2) != 0) {
        let nr = dfSub(dfMul(resR, baseR, g), dfMul(resI, baseI, g), g);
        let ni = dfAdd(dfMul(resR, baseI, g), dfMul(resI, baseR, g), g);
        resR = nr;
        resI = ni;
      }
      e = i32(e / 2);
      if (e > 0) {
        let br = dfSub(dfSqr(baseR, g), dfSqr(baseI, g), g);
        let bi = dfMul(baseR, baseI, g) * 2.0;
        baseR = br;
        baseI = bi;
      }
    }
    return vec4<f32>(resR.x, resR.y, resI.x, resI.y);
  }

  fn dfSinCos(x: vec2<f32>, g: u32) -> vec4<f32> {
    let k = round(x.x / PI_4_HI);
    let q = ((i32(k) % 8) + 8) % 8;
    let r = dfSub(x, dfMulF32(vec2<f32>(PI_4_HI, PI_4_LO), k, g), g);
    let r2 = dfSqr(r, g);

    var sPoly = vec2<f32>(0.0000027557318844628753 - 2.5052107943679403e-8 * r2.x, 3.793571224297229e-14);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(-0.00019841270113829523, 2.725596874933456e-12), g);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(0.008333333767950535, -4.34617203337595e-10), g);
    sPoly = dfAdd(dfMul(sPoly, r2, g), vec2<f32>(-0.1666666716337204, 4.967053879312289e-9), g);
    let sinR = dfAdd(r, dfMul(dfMul(r, r2, g), sPoly, g), g);

    var cPoly = vec2<f32>(0.000024801587642286904 - 2.755731998149713e-7 * r2.x, -3.40699609366682e-13);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(-0.0013888889225199819, 3.3631094437103215e-11), g);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(0.0416666679084301, -1.2417634698280722e-9), g);
    cPoly = dfAdd(dfMul(cPoly, r2, g), vec2<f32>(-0.5, 0.0), g);
    let cosR = dfAddF32(dfMul(r2, cPoly, g), 1.0, g);

    if (q == 0) {
      return vec4<f32>(sinR.x, sinR.y, cosR.x, cosR.y);
    } else if (q == 2) {
      return vec4<f32>(cosR.x, cosR.y, -sinR.x, -sinR.y);
    } else if (q == 4) {
      return vec4<f32>(-sinR.x, -sinR.y, -cosR.x, -cosR.y);
    } else if (q == 6) {
      return vec4<f32>(-cosR.x, -cosR.y, sinR.x, sinR.y);
    }
    let invSqrt2 = vec2<f32>(INV_SQRT2_HI, INV_SQRT2_LO);
    let sumSC = dfMul(dfAdd(cosR, sinR, g), invSqrt2, g);
    let diffSC = dfMul(dfSub(cosR, sinR, g), invSqrt2, g);
    if (q == 1) {
      return vec4<f32>(sumSC.x, sumSC.y, diffSC.x, diffSC.y);
    } else if (q == 3) {
      return vec4<f32>(diffSC.x, diffSC.y, -sumSC.x, -sumSC.y);
    } else if (q == 5) {
      return vec4<f32>(-sumSC.x, -sumSC.y, -diffSC.x, -diffSC.y);
    }
    return vec4<f32>(-diffSC.x, -diffSC.y, sumSC.x, sumSC.y);
  }

  fn dfAtan2(y: vec2<f32>, x: vec2<f32>, g: u32) -> vec2<f32> {
    if (abs(x.x) + abs(y.x) < 1e-18) { return vec2<f32>(0.0, 0.0); }
    let invM = 1.0 / max(abs(x.x), abs(y.x));
    let xs = dfMulF32(x, invM, g);
    let ys = dfMulF32(y, invM, g);
    let a = atan2(ys.x, xs.x);
    let sc = dfSinCos(vec2<f32>(a, 0.0), g);
    let s = vec2<f32>(sc.x, sc.y);
    let c = vec2<f32>(sc.z, sc.w);
    let num = dfSub(dfMul(ys, c, g), dfMul(xs, s, g), g);
    let den = dfAdd(dfMul(xs, c, g), dfMul(ys, s, g), g);
    return dfAddF32(dfDiv(num, den, g), a, g);
  }

  fn dfExp(x: vec2<f32>, g: u32) -> vec2<f32> {
    if (x.x < -100.0) { return vec2<f32>(0.0, 0.0); }
    if (x.x > 88.0) { return vec2<f32>(3.4e38, 0.0); }
    let k = round(x.x / LN2_HI);
    let r = dfSub(x, dfMulF32(vec2<f32>(LN2_HI, LN2_LO), k, g), g);
    let tail = ((2.5052107943679403e-8 * r.x + 2.755731998149713e-7) * r.x + 0.0000027557318844628753) * r.x + 0.000024801587642286904;
    var poly = vec2<f32>(tail, -3.40699609366682e-13);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.00019841270113829523, -2.725596874933456e-12), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.0013888889225199819, -3.3631094437103215e-11), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.008333333767950535, -4.34617203337595e-10), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.0416666679084301, -1.2417634698280722e-9), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.1666666716337204, -4.967053879312289e-9), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(0.5, 0.0), g);
    poly = dfAdd(dfMul(poly, r, g), vec2<f32>(1.0, 0.0), g);
    let expR = dfAddF32(dfMul(poly, r, g), 1.0, g);
    return dfMulF32(expR, exp2(k), g);
  }

  fn dfLog(x: vec2<f32>, g: u32) -> vec2<f32> {
    if (x.x < 1.1754944e-38) { return vec2<f32>(-100.0, 0.0); }
    let e = floor(log2(x.x));
    let eHalf = floor(e * 0.5);
    let m = dfMulF32(dfMulF32(x, exp2(-eHalf), g), exp2(-(e - eHalf)), g);
    let a = log(m.x);
    let ea = dfExp(vec2<f32>(a, 0.0), g);
    let rel = dfDiv(dfSub(m, ea, g), ea, g);
    let corr = dfSub(rel, dfMulF32(dfSqr(rel, g), 0.5, g), g);
    let lnM = dfAddF32(corr, a, g);
    return dfAdd(lnM, dfMulF32(vec2<f32>(LN2_HI, LN2_LO), e, g), g);
  }
`;

const WGSL_F32_KERNELS_AND_DISPATCH = `
  // --- Regime 0: Fast f32 Camera-Relative Distance Estimators ---

  fn f32ComplexPowInt(cr: f32, ci: f32, expInt: i32) -> vec2<f32> {
    if (expInt == 8) {
      let r1 = cr * cr - ci * ci;
      let i1 = 2.0 * cr * ci;
      let r2 = r1 * r1 - i1 * i1;
      let i2 = 2.0 * r1 * i1;
      return vec2<f32>(r2 * r2 - i2 * i2, 2.0 * r2 * i2);
    }
    var resR: f32 = 1.0;
    var resI: f32 = 0.0;
    var baseR = cr;
    var baseI = ci;
    var e = expInt;
    for (var bit: i32 = 0; bit < 6; bit = bit + 1) {
      if (e <= 0) { break; }
      if ((e % 2) != 0) {
        let nr = resR * baseR - resI * baseI;
        let ni = resR * baseI + resI * baseR;
        resR = nr;
        resI = ni;
      }
      e = i32(e / 2);
      if (e > 0) {
        let br = baseR * baseR - baseI * baseI;
        let bi = 2.0 * baseR * baseI;
        baseR = br;
        baseI = bi;
      }
    }
    return vec2<f32>(resR, resI);
  }

  fn getMandelbulbF32(point: vec3<f32>, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    let safeMorph = clamp(morph, -1.0, 1.0);
    let absMorph = abs(safeMorph);
    let cMix = 1.0 - absMorph;
    let hasMorph = absMorph > 1e-6;
    let c = select(point, point * cMix + vec3<f32>(0.4375, -0.3125, 0.25) * safeMorph, hasMorph);
    var z = point;
    var derivative: f32 = 1.0;
    var derivBias: f32 = cMix;
    var derivLog2: f32 = 0.0;
    var radius = length(z);
    var orbitTrap = dot(z, z);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(point);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    let intPow = i32(round(safePower));
    let sinPPi = sin(safePower * 3.14159265);
    let cosPPi = cos(safePower * 3.14159265);
    let hasTilt = abs(tilt) > 1e-6;
    let cT = cos(tilt);
    let sT = sin(tilt);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && radius > 2.0) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = mandelbulbFinalDist(radius, 0.0, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivBias = derivBias * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      if (radius < 1e-18) {
        derivative = max(1e-20, select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4));
        z = c;
      } else {
        derivative = max(1e-20, pow(radius, safePower - 1.0) * safePower * derivative + derivBias);
        let zr = pow(radius, safePower);
        let rho2 = z.x * z.x + z.y * z.y;
        let rho = sqrt(rho2);
        let invR = 1.0 / radius;
        var v = vec3<f32>(0.0, 0.0, 0.0);
        if (isIntPow) {
          let thetaPow = f32ComplexPowInt(z.z * invR, rho * invR, intPow);
          var phiPow = vec2<f32>(1.0, 0.0);
          if (rho >= 1e-18) {
            let invRho = 1.0 / rho;
            phiPow = f32ComplexPowInt(z.x * invRho, z.y * invRho, intPow);
          }
          v = zr * vec3<f32>(
            thetaPow.y * phiPow.x,
            thetaPow.y * phiPow.y,
            thetaPow.x
          );
        } else {
          let alpha = atan2(rho, abs(z.z));
          let pa = safePower * alpha;
          let sa = sin(pa);
          let ca = cos(pa);
          let sinTP = select(sinPPi * ca - cosPPi * sa, sa, z.z >= 0.0);
          let cosTP = select(cosPPi * ca + sinPPi * sa, ca, z.z >= 0.0);
          var cosPPhi: f32 = 1.0;
          var sinPPhi: f32 = 0.0;
          if (rho >= 1e-18) {
            let pPhi = atan2(z.y, z.x) * safePower;
            cosPPhi = cos(pPhi);
            sinPPhi = sin(pPhi);
          }
          v = zr * vec3<f32>(
            sinTP * cosPPhi,
            sinTP * sinPPhi,
            cosTP
          );
        }
        if (hasTilt) {
          let ny = v.y * cT - v.z * sT;
          let nz = v.y * sT + v.z * cT;
          v.y = ny;
          v.z = nz;
        }
        z = v + c;
      }

      radius = length(z);
      orbitTrap = min(orbitTrap, dot(z, z));
      if (i == n) { break; }
    }

    let dCurr = mandelbulbFinalDist(radius, 0.0, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMengerSpongeF32(point: vec3<f32>, scale: f32, carve: f32, phaseShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0));
    let z = point;
    let zoomScale = exp2(log2Zoom);
    var d = (max(abs(z.x), max(abs(z.y), abs(z.z))) - 1.0) * zoomScale;
    var s: f32 = 1.0;
    var orbitTrap: f32 = 1.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    for (var i: i32 = 0; i < 128; i = i + 1) {
      if (i > n || (i == n && sf < 1e-5)) { break; }
      if (s > 1e17) { break; }

      let a = safeScale * abs(fract((z * s + 1.0) * 0.5 + phaseShift) * 2.0 - 1.0) - 1.0;
      s = s * safeScale;

      let da = max(a.x, a.y);
      let db = max(a.y, a.z);
      let dc = max(a.z, a.x);
      let c = ((effCarve - min(da, min(db, dc))) / s) * zoomScale;

      var coneFade = 1.0;
      var coneRatio = 0.0;
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 2) {
        coneRatio = s * (coneWorld / zoomScale);
        coneFade = 1.0 - smoothstep(0.5 * kCone, kCone, coneRatio);
      }
      let stepWeight = min(select(1.0, sf, i == n), coneFade);

      let nextD = max(d, c);
      if (nextD > d) {
        d = mix(d, nextD, stepWeight);
        let nextTrap = (f32(i) + (da + db + dc) * 0.1) / max(1.0, iterFloat);
        orbitTrap = mix(orbitTrap, nextTrap, stepWeight);
      }

      if (i == n || (coneWorld > 0.0 && kCone > 0.0 && i >= 2 && coneRatio >= kCone)) { break; }
    }
    return vec2<f32>(d, orbitTrap);
  }

  fn getJuliaF32(point: vec3<f32>, constant: vec3<f32>, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32) -> vec2<f32> {
    var z = point;
    var zx2 = z.x * z.x;
    var zy2 = z.y * z.y;
    var zz2 = z.z * z.z;
    var r2 = zx2 + zy2 + zz2;
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var orbitTrap = r2;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(point);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 392; i = i + 1) {
      if (r2 > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2 > 4.0) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = juliaFinalDist(sqrt(r2), 0.0, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * sqrt(r2) * derivative);
      let twoZx = 2.0 * z.x;
      z = vec3<f32>(
        zx2 - zy2 - zz2,
        twoZx * z.y,
        twoZx * z.z
      ) + constant;

      zx2 = z.x * z.x;
      zy2 = z.y * z.y;
      zz2 = z.z * z.z;
      r2 = zx2 + zy2 + zz2;
      orbitTrap = min(orbitTrap, r2);
      if (i == n) { break; }
    }

    let dCurr = juliaFinalDist(sqrt(r2), 0.0, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiF32(point: vec3<f32>, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    let hasRot = abs(twist) > 1e-6;
    let cA = cos(twist);
    let sA = sin(twist) * 0.57735027;
    let kD = (1.0 - cA) * 0.33333334;
    let offXY = safeScale - 1.0;
    let offZ = offXY * clamp(apexStretch, 0.5, 1.5);
    var z = point;
    var folds: f32 = 0.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevFolds = folds;
    var prevCount = 1.0;
    var stepsDone: f32 = 0.0;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > 1e8) { break; }
      if (i == n && sf < 1e-5) { break; }

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevFolds = folds;
      prevCount = max(1.0, f32(i));

      if (z.x + z.y < 0.0) { z = vec3<f32>(-z.y, -z.x, z.z); folds = folds + 1.0; }
      if (z.x + z.z < 0.0) { z = vec3<f32>(-z.z, z.y, -z.x); folds = folds + 1.0; }
      if (z.y + z.z < 0.0) { z = vec3<f32>(z.x, -z.z, -z.y); folds = folds + 1.0; }

      if (hasRot) {
        let dS = (z.x + z.y + z.z) * kD;
        z = vec3<f32>(
          z.x * cA + (z.z - z.y) * sA + dS,
          z.y * cA + (z.x - z.z) * sA + dS,
          z.z * cA + (z.y - z.x) * sA + dS
        );
      }

      z = z * safeScale - vec3<f32>(offXY, offXY, offZ);
      if (scaleFactor > 1e18) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * safeScale;
      stepsDone = f32(i + 1);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && dot(z, z) <= 4.0) {
        let coneRatio = scaleFactor * (coneWorld * exp2(scaleLog2 - log2Zoom));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let dCurr = length(z) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(folds / (1.5 * max(1.0, stepsDone)), 0.0, 1.0);
    if (hasBlend) {
      let dPrev = length(prevZ) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(prevFolds / (1.5 * prevCount), 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMandelboxF32(point: vec3<f32>, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let safeMinR2 = max(1e-12, minRadius * minRadius);
    let fixR2 = max(safeMinR2, fixedRadius * fixedRadius);
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var didIter = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }
      didIter = true;

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      z = clamp(z, vec3<f32>(-1.0), vec3<f32>(1.0)) * 2.0 - z;
      let r2 = dot(z, z);
      if (r2 < safeMinR2) {
        let k = fixR2 / safeMinR2;
        z = z * k;
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * k;
      } else if (r2 < fixR2) {
        let k = fixR2 / max(1e-30, r2);
        z = z * k;
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * k;
      }

      z = z * scale + point;
      if (scaleFactor > 1e15) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleBias = scaleBias * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * abs(scale) + scaleBias;
      orbitTrap = min(orbitTrap, r2);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 5 && dot(z, z) <= 16.0) {
        let coneRatio = scaleFactor * (coneWorld * exp2(scaleLog2 - log2Zoom));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let lenD = length(z) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let dCurr = select(max(0.0, lenD - 20.0 * exp2(log2Zoom)), lenD, didIter);
    let trapCurr = clamp(sqrt(orbitTrap) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = length(prevZ) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianF32(point: vec3<f32>, scale: f32, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(0.05, abs(scale));
    let hasTwist = abs(twist) > 1e-6;
    let hasShift = abs(cellShift) > 1e-6;
    let canPeriod2 = !hasTwist && !hasShift;
    let cT = cos(twist);
    let sT = sin(twist);
    let hSh = 0.5 + 0.5 * cellShift;
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let clampedIter = clamp(iterFloat, 1.0, 56.0);
    let n = i32(floor(clampedIter));
    let sf = smoothstep(0.0, 1.0, fract(clampedIter));

    var hasBlend = false;
    var blendW = sf;
    var prevZy = z.y;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 57; i = i + 1) {
      if (i == n && sf < 1e-5) { break; }

      prevZy = z.y;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      z = -1.0 + 2.0 * fract(0.5 * z + vec3<f32>(hSh, 0.5, hSh));
      let maxFolded = max(abs(z.x), max(abs(z.y), abs(z.z)));
      let r2 = max(1e-30, dot(z, z));
      var k = safeScale / r2;
      z = z * k;
      if (hasTwist) {
        let ny = z.y * cT - z.z * sT;
        let nz = z.y * sT + z.z * cT;
        z.y = ny;
        z.z = nz;
      }
      if (k > 1e15) {
        k = k * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * k;
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      orbitTrap = min(orbitTrap, r2);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (canPeriod2 && i < n - 1 && maxFolded < 0.9995) {
        let maxInv = max(abs(z.x), max(abs(z.y), abs(z.z)));
        if (maxInv < 0.9995) {
          orbitTrap = min(orbitTrap, (safeScale * safeScale) / r2);
          break;
        }
      }
    }

    let dCurr = 0.25 * abs(z.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(sqrt(orbitTrap) * 1.5, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = 0.25 * abs(prevZy) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 1.5, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getFractalDataF32(
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    _originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    fractalType: i32,
    params: vec4<f32>,
    iterFloat: f32,
    coneWorld: f32,
    effectiveSettle: f32,
    slicerEnabled: f32,
    slicerOffset: f32,
    slicerAxis: i32,
    log2Zoom: f32,
    _zeroGuard: f32,
    _precisionMode: i32
  ) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let kCone = mix(4.0, 16.0, effectiveSettle);
    let kConeSierp = mix(10.0, 24.0, effectiveSettle);
    let kConeMbox = mix(32.0, 96.0, effectiveSettle);
    let kEscape = mix(64.0, 256.0, effectiveSettle);
    let pt = originHi + (originLo + deltaFrac);
    if (fractalType == 0) {
      data = getMandelbulbF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kEscape);
    } else if (fractalType == 1) {
      data = getMengerSpongeF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kCone);
    } else if (fractalType == 2) {
      data = getJuliaF32(pt, vec3<f32>(params.z, params.w, params.y), iterFloat, log2Zoom, coneWorld, kEscape);
    } else if (fractalType == 3) {
      data = getSierpinskiF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierp);
    } else if (fractalType == 4) {
      data = getMandelboxF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox);
    } else if (fractalType == 5) {
      data = getApollonianF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kCone);
    }

    if (slicerEnabled > 0.5) {
      var axisCoord = pt.z;
      if (slicerAxis == 0) { axisCoord = pt.x; }
      else if (slicerAxis == 1) { axisCoord = pt.y; }
      let planeWorld = (axisCoord - slicerOffset) * exp2(log2Zoom);
      data.x = max(data.x, -planeWorld);
    }
    return data;
  }
`;

const WGSL_DF64_KERNELS = `
  // --- Regime 1: Deep-Zoom df64 / 72-bit tf Distance Estimators ---

  fn getMandelbulbDf64(pt: df3, power: f32, tilt: f32, morph: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: u32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    let safeMorph = clamp(morph, -1.0, 1.0);
    let absMorph = abs(safeMorph);
    let cMix = 1.0 - absMorph;
    let hasMorph = absMorph > 1e-6;
    var cDf = pt;
    if (hasMorph) {
      let ptScaled = df3MulF32(pt, cMix, g);
      let jx = dfTwoProd(0.4375, safeMorph, g);
      let jy = dfTwoProd(-0.3125, safeMorph, g);
      let jz = dfTwoProd(0.25, safeMorph, g);
      let jVec = df3(vec3<f32>(jx.x, jy.x, jz.x), vec3<f32>(jx.y, jy.y, jz.y));
      cDf = df3Add(ptScaled, jVec, g);
    }
    var z = pt;
    var derivative: f32 = 1.0;
    var derivBias: f32 = cMix;
    var derivLog2: f32 = 0.0;
    var zx = vec2<f32>(z.hi.x, z.lo.x);
    var zy = vec2<f32>(z.hi.y, z.lo.y);
    var zz = vec2<f32>(z.hi.z, z.lo.z);
    var zx2 = dfSqr(zx, g);
    var zy2 = dfSqr(zy, g);
    var zz2 = dfSqr(zz, g);
    var rho2 = dfAdd(zx2, zy2, g);
    var r2Df = dfAdd(rho2, zz2, g);
    var radius = sqrt(max(0.0, r2Df.x));
    var orbitTrap: f32 = r2Df.x;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(pt.hi);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    let intPow = i32(round(safePower));
    let hasTilt = abs(tilt) > 1e-6;
    var cTDf = vec2<f32>(1.0, 0.0);
    var sTDf = vec2<f32>(0.0, 0.0);
    if (hasTilt) {
      let sc = dfSinCos(vec2<f32>(tilt, 0.0), g);
      sTDf = vec2<f32>(sc.x, sc.y);
      cTDf = vec2<f32>(sc.z, sc.w);
    }

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (r2Df.x > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2Df.x > 4.0) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        let rDfN = dfSqrt(r2Df, g);
        dPrev = mandelbulbFinalDist(rDfN.x, rDfN.y, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivBias = derivBias * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      if (radius < 1e-18) {
        derivative = max(1e-20, select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4));
        z = cDf;
      } else {
        derivative = max(1e-20, pow(radius, safePower - 1.0) * safePower * derivative + derivBias);
        var invRho = vec2<f32>(0.0, 0.0);
        var rho = vec2<f32>(0.0, 0.0);
        if (rho2.x >= 1e-36) {
          invRho = dfInvSqrt(rho2, g);
          rho = dfMul(rho2, invRho, g);
        }

        var nx = vec2<f32>(0.0, 0.0);
        var ny = vec2<f32>(0.0, 0.0);
        var nz = vec2<f32>(0.0, 0.0);
        // Fast dfSqrt-free power-8 path: uses precomputed zz2/rho2/zx2/zy2 and
        // exact double-angle identities (cos 2a = 2 cos^2 a - 1) to cut df64 ops.
        if (isIntPow && intPow == 8) {
          let r1 = dfSub(zz2, rho2, g);
          let i1 = dfMul(zz, rho, g) * 2.0;
          let r2 = dfSub(dfSqr(r1, g), dfSqr(i1, g), g);
          let i2 = dfMul(r1, i1, g) * 2.0;
          nz = dfSub(dfSqr(r2, g), dfSqr(i2, g), g);
          let zrSin = dfMul(r2, i2, g) * 2.0;
          var pCos = vec2<f32>(1.0, 0.0);
          var pSin = vec2<f32>(0.0, 0.0);
          if (rho.x >= 1e-18) {
            let invR2 = dfSqr(invRho, g);
            let pr1 = dfMul(dfSub(zx2, zy2, g), invR2, g);
            let pi1 = dfMul(dfMul(zx, zy, g) * 2.0, invR2, g);
            let pr2 = dfAddF32(dfSqr(pr1, g) * 2.0, -1.0, g);
            let pi2 = dfMul(pr1, pi1, g) * 2.0;
            pCos = dfAddF32(dfSqr(pr2, g) * 2.0, -1.0, g);
            pSin = dfMul(pr2, pi2, g) * 2.0;
          }
          nx = dfMul(zrSin, pCos, g);
          ny = dfMul(zrSin, pSin, g);
        } else if (isIntPow) {
          let thetaPow = dfComplexPowInt(zz, rho, intPow, g);
          let zrCos = vec2<f32>(thetaPow.x, thetaPow.y);
          let zrSin = vec2<f32>(thetaPow.z, thetaPow.w);
          var phiPow = vec4<f32>(1.0, 0.0, 0.0, 0.0);
          if (rho.x >= 1e-18) {
            let cPhi = dfMul(zx, invRho, g);
            let sPhi = dfMul(zy, invRho, g);
            phiPow = dfComplexPowInt(cPhi, sPhi, intPow, g);
          }
          let pCos = vec2<f32>(phiPow.x, phiPow.y);
          let pSin = vec2<f32>(phiPow.z, phiPow.w);
          nx = dfMul(zrSin, pCos, g);
          ny = dfMul(zrSin, pSin, g);
          nz = zrCos;
        } else {
          let rDf = dfSqrt(r2Df, g);
          let lnR = dfLog(rDf, g);
          let rPowN = dfExp(dfMulF32(lnR, safePower, g), g);
          let theta = dfAtan2(rho, zz, g);
          let phi = dfAtan2(zy, zx, g);
          let thP = dfMulF32(theta, safePower, g);
          let phP = dfMulF32(phi, safePower, g);
          let scTheta = dfSinCos(thP, g);
          let scPhi = dfSinCos(phP, g);
          let zrSin = dfMul(rPowN, vec2<f32>(scTheta.x, scTheta.y), g);
          nx = dfMul(zrSin, vec2<f32>(scPhi.z, scPhi.w), g);
          ny = dfMul(zrSin, vec2<f32>(scPhi.x, scPhi.y), g);
          nz = dfMul(rPowN, vec2<f32>(scTheta.z, scTheta.w), g);
        }
        if (hasTilt) {
          let rY = dfSub(dfMul(ny, cTDf, g), dfMul(nz, sTDf, g), g);
          let rZ = dfAdd(dfMul(ny, sTDf, g), dfMul(nz, cTDf, g), g);
          ny = rY;
          nz = rZ;
        }
        let zTerm = df3(vec3<f32>(nx.x, ny.x, nz.x), vec3<f32>(nx.y, ny.y, nz.y));
        z = df3Add(zTerm, cDf, g);
      }

      zx = vec2<f32>(z.hi.x, z.lo.x);
      zy = vec2<f32>(z.hi.y, z.lo.y);
      zz = vec2<f32>(z.hi.z, z.lo.z);
      zx2 = dfSqr(zx, g);
      zy2 = dfSqr(zy, g);
      zz2 = dfSqr(zz, g);
      rho2 = dfAdd(zx2, zy2, g);
      r2Df = dfAdd(rho2, zz2, g);
      radius = sqrt(max(0.0, r2Df.x));
      orbitTrap = min(orbitTrap, r2Df.x);
      if (i == n) { break; }
    }

    let rDfFinal = dfSqrt(r2Df, g);
    let dCurr = mandelbulbFinalDist(rDfFinal.x, rDfFinal.y, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getMengerSpongeTf(
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    scale: f32,
    carve: f32,
    phaseShift: f32,
    iterFloat: f32,
    log2Zoom: f32,
    coneWorld: f32,
    kCone: f32,
    g: u32
  ) -> vec2<f32> {
    let zx = tfAddF32(tf(originHi.x, originLo.x, originSub.x), deltaFrac.x, g);
    let zy = tfAddF32(tf(originHi.y, originLo.y, originSub.y), deltaFrac.y, g);
    let zz = tfAddF32(tf(originHi.z, originLo.z, originSub.z), deltaFrac.z, g);

    let zoomScale = exp2(log2Zoom);
    let axBase = select(vec2<f32>(zx.x, zx.y), vec2<f32>(-zx.x, -zx.y), zx.x < 0.0 || (zx.x == 0.0 && zx.y < 0.0));
    let ayBase = select(vec2<f32>(zy.x, zy.y), vec2<f32>(-zy.x, -zy.y), zy.x < 0.0 || (zy.x == 0.0 && zy.y < 0.0));
    let azBase = select(vec2<f32>(zz.x, zz.y), vec2<f32>(-zz.x, -zz.y), zz.x < 0.0 || (zz.x == 0.0 && zz.y < 0.0));
    let bx = dfSubF32(axBase, 1.0, g);
    let by = dfSubF32(ayBase, 1.0, g);
    let bz = dfSubF32(azBase, 1.0, g);
    var d = max(bx.x + bx.y, max(by.x + by.y, bz.x + bz.y)) * zoomScale;

    var sTf = tf(1.0, 0.0, 0.0);
    var orbitTrap: f32 = 1.0;

    let safeScale = max(1.0, scale);
    let effCarve = clamp(carve, 0.0, max(0.5, safeScale - 2.0));
    let basePhase = 0.5 + phaseShift;
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    for (var i: i32 = 0; i < 128; i = i + 1) {
      if (i > n || (i == n && sf < 1e-5)) { break; }
      if (sTf.x > 1e17) { break; }

      let fx = tfMengerFoldCoord(zx, sTf, safeScale, basePhase, g);
      let fy = tfMengerFoldCoord(zy, sTf, safeScale, basePhase, g);
      let fz = tfMengerFoldCoord(zz, sTf, safeScale, basePhase, g);
      sTf = tfMulF32(sTf, safeScale, g);

      let da = max(fx, fy);
      let db = max(fy, fz);
      let dc = max(fz, fx);
      let c = ((effCarve - min(da, min(db, dc))) / sTf.x) * zoomScale;

      var coneFade = 1.0;
      var coneRatio = 0.0;
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 2) {
        coneRatio = sTf.x * (coneWorld / zoomScale);
        coneFade = 1.0 - smoothstep(0.5 * kCone, kCone, coneRatio);
      }
      let stepWeight = min(select(1.0, sf, i == n), coneFade);

      let nextD = max(d, c);
      if (nextD > d) {
        d = mix(d, nextD, stepWeight);
        let nextTrap = (f32(i) + (da + db + dc) * 0.1) / max(1.0, iterFloat);
        orbitTrap = mix(orbitTrap, nextTrap, stepWeight);
      }

      if (i == n || (coneWorld > 0.0 && kCone > 0.0 && i >= 2 && coneRatio >= kCone)) { break; }
    }
    return vec2<f32>(d, orbitTrap);
  }

  fn getJuliaDf64(pt: df3, constant: vec3<f32>, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: u32) -> vec2<f32> {
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    var zx2 = dfSqr(zx, g);
    var zy2 = dfSqr(zy, g);
    var zz2 = dfSqr(zz, g);
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var r2Approx = max(0.0, (zx2.x + zy2.x) + zz2.x);
    var orbitTrap: f32 = r2Approx;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(pt.hi);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 568; i = i + 1) {
      if (r2Approx > 16.0) { break; }
      if (coneWorld > 0.0 && i >= 2 && r2Approx > 4.0) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        let prevRDf = dfSqrt(dfAdd(dfAdd(zx2, zy2, g), zz2, g), g);
        dPrev = juliaFinalDist(prevRDf.x, prevRDf.y, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * sqrt(r2Approx) * derivative);
      let nx = dfAddF32(dfSub(dfSub(zx2, zy2, g), zz2, g), constant.x, g);
      let ny = dfAddF32(dfMul(zx, zy, g) * 2.0, constant.y, g);
      let nz = dfAddF32(dfMul(zx, zz, g) * 2.0, constant.z, g);
      zx = nx;
      zy = ny;
      zz = nz;
      zx2 = dfSqr(zx, g);
      zy2 = dfSqr(zy, g);
      zz2 = dfSqr(zz, g);

      r2Approx = max(0.0, (zx2.x + zy2.x) + zz2.x);
      orbitTrap = min(orbitTrap, r2Approx);
      if (i == n) { break; }
    }

    let rDf = dfSqrt(dfAdd(dfAdd(zx2, zy2, g), zz2, g), g);
    let dCurr = juliaFinalDist(rDf.x, rDf.y, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiDf64(pt: df3, scale: f32, twist: f32, apexStretch: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    let scaleM1 = dfTwoSum(safeScale, -1.0, g);
    let offZ = dfMulF32(scaleM1, clamp(apexStretch, 0.5, 1.5), g);
    let hasRot = abs(twist) > 1e-6;
    var cA = vec2<f32>(1.0, 0.0);
    var sA = vec2<f32>(0.0, 0.0);
    var kD = vec2<f32>(0.0, 0.0);
    if (hasRot) {
      let sc = dfSinCos(vec2<f32>(twist, 0.0), g);
      cA = vec2<f32>(sc.z, sc.w);
      sA = dfMul(vec2<f32>(sc.x, sc.y), vec2<f32>(0.5773502588272095, 1.0362416702491828e-8), g);
      kD = dfMul(dfSub(vec2<f32>(1.0, 0.0), cA, g), vec2<f32>(0.3333333432674408, -9.934107758624577e-9), g);
    }
    var folds: f32 = 0.0;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var blendW = sf;
    var prevZx = zx;
    var prevZy = zy;
    var prevZz = zz;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevFolds = folds;
    var prevCount = 1.0;
    var stepsDone: f32 = 0.0;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      let zHi = vec3<f32>(zx.x, zy.x, zz.x);
      if (dot(zHi, zHi) > 1e8) { break; }
      if (i == n && sf < 1e-5) { break; }

      prevZx = zx;
      prevZy = zy;
      prevZz = zz;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevFolds = folds;
      prevCount = max(1.0, f32(i));

      let sxy = dfAdd(zx, zy, g);
      if (sxy.x < 0.0 || (sxy.x == 0.0 && sxy.y < 0.0)) {
        let tmp = -zx;
        zx = -zy;
        zy = tmp;
        folds = folds + 1.0;
      }
      let sxz = dfAdd(zx, zz, g);
      if (sxz.x < 0.0 || (sxz.x == 0.0 && sxz.y < 0.0)) {
        let tmp = -zx;
        zx = -zz;
        zz = tmp;
        folds = folds + 1.0;
      }
      let syz = dfAdd(zy, zz, g);
      if (syz.x < 0.0 || (syz.x == 0.0 && syz.y < 0.0)) {
        let tmp = -zy;
        zy = -zz;
        zz = tmp;
        folds = folds + 1.0;
      }

      if (hasRot) {
        let dS = dfMul(dfAdd(dfAdd(zx, zy, g), zz, g), kD, g);
        let nx = dfAdd(dfAdd(dfMul(zx, cA, g), dfMul(dfSub(zz, zy, g), sA, g), g), dS, g);
        let ny = dfAdd(dfAdd(dfMul(zy, cA, g), dfMul(dfSub(zx, zz, g), sA, g), g), dS, g);
        let nz = dfAdd(dfAdd(dfMul(zz, cA, g), dfMul(dfSub(zy, zx, g), sA, g), g), dS, g);
        zx = nx;
        zy = ny;
        zz = nz;
      }

      zx = dfSub(dfMulF32(zx, safeScale, g), scaleM1, g);
      zy = dfSub(dfMulF32(zy, safeScale, g), scaleM1, g);
      zz = dfSub(dfMulF32(zz, safeScale, g), offZ, g);
      if (scaleFactor > 1e18) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * safeScale;
      stepsDone = f32(i + 1);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      let zHiPost = vec3<f32>(zx.x, zy.x, zz.x);
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 4 && dot(zHiPost, zHiPost) <= 4.0) {
        let coneRatio = scaleFactor * (coneWorld * exp2(scaleLog2 - log2Zoom));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let zCurr = df3(vec3<f32>(zx.x, zy.x, zz.x), vec3<f32>(zx.y, zy.y, zz.y));
    let zLen = df3Length(zCurr, g);
    let dCurr = (zLen.x + zLen.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(folds / (1.5 * max(1.0, stepsDone)), 0.0, 1.0);
    if (hasBlend) {
      let zPrev = df3(vec3<f32>(prevZx.x, prevZy.x, prevZz.x), vec3<f32>(prevZx.y, prevZy.y, prevZz.y));
      let pLen = df3Length(zPrev, g);
      let dPrev = (pLen.x + pLen.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(prevFolds / (1.5 * prevCount), 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn dfBoxFold1(c: vec2<f32>, g: u32) -> vec2<f32> {
    if (c.x > 1.0 || (c.x == 1.0 && c.y > 0.0)) { return dfSub(vec2<f32>(2.0, 0.0), c, g); }
    if (c.x < -1.0 || (c.x == -1.0 && c.y < 0.0)) { return dfSub(vec2<f32>(-2.0, 0.0), c, g); }
    return c;
  }

  fn getMandelboxDf64(pt: df3, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let minR2Raw = dfTwoSqr(minRadius, g);
    let minR2 = select(minR2Raw, vec2<f32>(1e-12, 0.0), minR2Raw.x < 1e-12);
    let fixR2Raw = dfTwoSqr(fixedRadius, g);
    let fixR2 = select(fixR2Raw, minR2, fixR2Raw.x < minR2.x || (fixR2Raw.x == minR2.x && fixR2Raw.y < minR2.y));
    let fixOverMin = dfDiv(fixR2, minR2, g);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var didIter = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z.hi, z.hi) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }
      didIter = true;

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      let bx = dfBoxFold1(vec2<f32>(z.hi.x, z.lo.x), g);
      let by = dfBoxFold1(vec2<f32>(z.hi.y, z.lo.y), g);
      let bz = dfBoxFold1(vec2<f32>(z.hi.z, z.lo.z), g);
      z = df3(vec3<f32>(bx.x, by.x, bz.x), vec3<f32>(bx.y, by.y, bz.y));

      let r2 = df3DotSelf(z, g);
      let ltMin = r2.x < minR2.x || (r2.x == minR2.x && r2.y < minR2.y);
      let ltFix = r2.x < fixR2.x || (r2.x == fixR2.x && r2.y < fixR2.y);
      if (ltMin) {
        z = df3MulDf(z, fixOverMin, g);
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * (fixOverMin.x + fixOverMin.y);
      } else if (ltFix) {
        let safeR2 = select(r2, vec2<f32>(1e-30, 0.0), r2.x <= 1e-30);
        let k = dfDiv(fixR2, safeR2, g);
        z = df3MulDf(z, k, g);
        if (scaleFactor > 1e12) {
          scaleFactor = scaleFactor * POW2_NEG60;
          scaleBias = scaleBias * POW2_NEG60;
          scaleLog2 = scaleLog2 + 60.0;
        }
        scaleFactor = scaleFactor * (k.x + k.y);
      }

      z = df3Add(df3MulF32(z, scale, g), pt, g);
      if (scaleFactor > 1e15) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleBias = scaleBias * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * abs(scale) + scaleBias;
      orbitTrap = min(orbitTrap, r2.x);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (coneWorld > 0.0 && kCone > 0.0 && i >= 5 && dot(z.hi, z.hi) <= 16.0) {
        let coneRatio = scaleFactor * (coneWorld * exp2(scaleLog2 - log2Zoom));
        if (coneRatio >= 0.33 * kCone) {
          hasBlend = true;
          blendW = 1.0 - smoothstep(0.33 * kCone, kCone, coneRatio);
          break;
        }
      }
    }

    let zLen = df3Length(z, g);
    let lenD = (zLen.x + zLen.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let dCurr = select(max(0.0, lenD - 20.0 * exp2(log2Zoom)), lenD, didIter);
    let trapCurr = clamp(sqrt(orbitTrap) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let pLen = df3Length(prevZ, g);
      let dPrev = (pLen.x + pLen.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianDf64(pt: df3, scale: f32, twist: f32, cellShift: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: u32) -> vec2<f32> {
    let safeScale = max(0.05, abs(scale));
    let hasTwist = abs(twist) > 1e-6;
    let hasShift = abs(cellShift) > 1e-6;
    let canPeriod2 = !hasTwist && !hasShift;
    var cTDf = vec2<f32>(1.0, 0.0);
    var sTDf = vec2<f32>(0.0, 0.0);
    if (hasTwist) {
      let sc = dfSinCos(vec2<f32>(twist, 0.0), g);
      sTDf = vec2<f32>(sc.x, sc.y);
      cTDf = vec2<f32>(sc.z, sc.w);
    }
    let hSh = 0.5 + 0.5 * cellShift;
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let clampedIter = clamp(iterFloat, 1.0, 64.0);
    let n = i32(floor(clampedIter));
    let sf = smoothstep(0.0, 1.0, fract(clampedIter));

    var hasBlend = false;
    var blendW = sf;
    var prevZy = vec2<f32>(z.hi.y, z.lo.y);
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 65; i = i + 1) {
      if (i == n && sf < 1e-5) { break; }

      prevZy = vec2<f32>(z.hi.y, z.lo.y);
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      let ux = dfFract(dfAddF32(vec2<f32>(z.hi.x, z.lo.x) * 0.5, hSh, g), g);
      let uy = dfFract(dfAddF32(vec2<f32>(z.hi.y, z.lo.y) * 0.5, 0.5, g), g);
      let uz = dfFract(dfAddF32(vec2<f32>(z.hi.z, z.lo.z) * 0.5, hSh, g), g);
      let fx = dfAddF32(ux * 2.0, -1.0, g);
      let fy = dfAddF32(uy * 2.0, -1.0, g);
      let fz = dfAddF32(uz * 2.0, -1.0, g);
      z = df3(vec3<f32>(fx.x, fy.x, fz.x), vec3<f32>(fx.y, fy.y, fz.y));
      let maxFolded = max(abs(z.hi.x), max(abs(z.hi.y), abs(z.hi.z)));

      let r2 = df3DotSelf(z, g);
      let safeR2 = select(r2, vec2<f32>(1e-30, 0.0), r2.x < 1e-30);
      let kDf = dfDiv(vec2<f32>(safeScale, 0.0), safeR2, g);
      z = df3MulDf(z, kDf, g);
      if (hasTwist) {
        let zy = vec2<f32>(z.hi.y, z.lo.y);
        let zz = vec2<f32>(z.hi.z, z.lo.z);
        let ny = dfSub(dfMul(zy, cTDf, g), dfMul(zz, sTDf, g), g);
        let nz = dfAdd(dfMul(zy, sTDf, g), dfMul(zz, cTDf, g), g);
        z.hi.y = ny.x;
        z.lo.y = ny.y;
        z.hi.z = nz.x;
        z.lo.z = nz.y;
      }

      var kVal = kDf.x + kDf.y;
      if (kVal > 1e15) {
        kVal = kVal * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      scaleFactor = scaleFactor * kVal;
      if (scaleFactor > 1e10) {
        scaleFactor = scaleFactor * POW2_NEG60;
        scaleLog2 = scaleLog2 + 60.0;
      }
      orbitTrap = min(orbitTrap, r2.x);

      if (i == n) {
        hasBlend = true;
        blendW = sf;
        break;
      }
      if (canPeriod2 && i < n - 1 && maxFolded < 0.9995) {
        let maxInv = max(abs(z.hi.x), max(abs(z.hi.y), abs(z.hi.z)));
        if (maxInv < 0.9995) {
          orbitTrap = min(orbitTrap, (safeScale * safeScale) / max(1e-30, r2.x));
          break;
        }
      }
    }

    let dCurr = 0.25 * abs(z.hi.y + z.lo.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(sqrt(orbitTrap) * 1.5, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = 0.25 * abs(prevZy.x + prevZy.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 1.5, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }
`;

const WGSL_GET_FRACTAL_DATA_DF64 = `
  // --- Regime 1: Pure df64 / 72-bit tf Fractal Dispatcher & CSG Slicer ---

  fn getFractalDataDf64(
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    fractalType: i32,
    params: vec4<f32>,
    iterFloat: f32,
    coneWorld: f32,
    effectiveSettle: f32,
    slicerEnabled: f32,
    slicerOffset: f32,
    slicerAxis: i32,
    log2Zoom: f32,
    zeroGuard: f32,
    precisionMode: i32
  ) -> vec2<f32> {
    var data: vec2<f32> = vec2<f32>(10.0, 0.0);
    let zeroMask = bitcast<u32>(abs(zeroGuard));
    let kConeDf = mix(4.5, 8.0, effectiveSettle);
    if (fractalType == 1) {
      data = getMengerSpongeTf(originHi, originLo, originSub, deltaFrac, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeDf, zeroMask);
      if (slicerEnabled <= 0.5) {
        return data;
      }
    }
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroMask);
    if (fractalType != 1) {
      let kConeSierpDf = mix(10.0, 24.0, effectiveSettle);
      let kConeMbox = mix(24.0, 48.0, effectiveSettle);
      let kEscapeDf = mix(24.0, 96.0, effectiveSettle);
      if (fractalType == 0) {
        data = getMandelbulbDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroMask);
      } else if (fractalType == 2) {
        data = getJuliaDf64(ptDf, vec3<f32>(params.z, params.w, params.y), iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroMask);
      } else if (fractalType == 3) {
        data = getSierpinskiDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeSierpDf, zeroMask);
      } else if (fractalType == 4) {
        data = getMandelboxDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox, zeroMask);
      } else if (fractalType == 5) {
        data = getApollonianDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeDf, zeroMask);
      }
    }

    if (slicerEnabled > 0.5) {
      var axisCoord = vec2<f32>(ptDf.hi.z, ptDf.lo.z);
      if (slicerAxis == 0) { axisCoord = vec2<f32>(ptDf.hi.x, ptDf.lo.x); }
      else if (slicerAxis == 1) { axisCoord = vec2<f32>(ptDf.hi.y, ptDf.lo.y); }
      let planeFrac = dfSubF32(axisCoord, slicerOffset, zeroMask);
      let planeWorld = (planeFrac.x + planeFrac.y) * exp2(log2Zoom);
      data.x = max(data.x, -planeWorld);
    }

    return data;
  }
`;

const WGSL_GET_FRACTAL_DATA_DUAL = `
  // --- Master Dual-Regime Fractal Dispatcher & CSG Slicer ---

  fn getFractalData(
    originHi: vec3<f32>,
    originLo: vec3<f32>,
    originSub: vec3<f32>,
    deltaFrac: vec3<f32>,
    fractalType: i32,
    params: vec4<f32>,
    iterFloat: f32,
    coneWorld: f32,
    effectiveSettle: f32,
    slicerEnabled: f32,
    slicerOffset: f32,
    slicerAxis: i32,
    log2Zoom: f32,
    zeroGuard: f32,
    precisionMode: i32
  ) -> vec2<f32> {
    if (precisionMode == 0) {
      return getFractalDataF32(
        originHi,
        originLo,
        originSub,
        deltaFrac,
        fractalType,
        params,
        iterFloat,
        coneWorld,
        effectiveSettle,
        slicerEnabled,
        slicerOffset,
        slicerAxis,
        log2Zoom,
        zeroGuard,
        precisionMode
      );
    }
    return getFractalDataDf64(
      originHi,
      originLo,
      originSub,
      deltaFrac,
      fractalType,
      params,
      iterFloat,
      coneWorld,
      effectiveSettle,
      slicerEnabled,
      slicerOffset,
      slicerAxis,
      log2Zoom,
      zeroGuard,
      precisionMode
    );
  }
`;

function buildDf64Helpers(useFma: boolean): string {
  return (
    WGSL_DF64_TYPES_HEAD +
    (useFma ? WGSL_DF64_TWO_PROD_FMA : WGSL_DF64_TWO_PROD_SPLIT) +
    WGSL_DF64_TYPES_TAIL
  );
}

export const renderFractal = /*#__PURE__*/ (() =>
  wgslFn(
    buildRenderFractalEntry('renderFractal', 'getFractalData') +
      WGSL_SHARED_CONSTANTS_AND_ITERS +
      buildDf64Helpers(false) +
      WGSL_F32_KERNELS_AND_DISPATCH +
      WGSL_DF64_KERNELS +
      WGSL_GET_FRACTAL_DATA_DF64 +
      WGSL_GET_FRACTAL_DATA_DUAL,
  ))();

/**
 * Slim pure-f32 variant of `renderFractal` with identical 28-parameter signature and zero
 * `df64`/`72-bit tf` register pressure for `precisionMode == 0` and `forceInteractiveF32`.
 */
export const renderFractalF32 = /*#__PURE__*/ wgslFn(
  buildRenderFractalEntry('renderFractalF32', 'getFractalDataF32', 'f32') +
    WGSL_SHARED_CONSTANTS_AND_ITERS +
    WGSL_F32_KERNELS_AND_DISPATCH,
);

/**
 * Slim pure-df64/tf variant of `renderFractal` with identical 28-parameter signature and zero
 * dead `f32` kernels for deep-zoom `precisionMode == 1` (portable bitwise-split `dfTwoProd`/`dfTwoSqr`).
 */
export const renderFractalDf64 = /*#__PURE__*/ wgslFn(
  buildRenderFractalEntry('renderFractalDf64', 'getFractalDataDf64', 'df64') +
    WGSL_SHARED_CONSTANTS_AND_ITERS +
    buildDf64Helpers(false) +
    WGSL_DF64_KERNELS +
    WGSL_GET_FRACTAL_DATA_DF64,
);

let cachedRenderFractalDf64Fma: typeof renderFractalDf64 | undefined;

/**
 * Returns the deep-zoom `df64`/`72-bit tf` shader node: lazily builds and caches the
 * hardware-`fma` 2-op `dfTwoProd`/`dfTwoSqr` variant once `probeHardwareFma` verifies
 * single-rounded IEEE-754 `fma` on the active GPU, or returns the portable bitwise-split
 * `renderFractalDf64` fallback otherwise.
 */
export function getRenderFractalDf64(useFma: boolean): typeof renderFractalDf64 {
  if (!useFma) return renderFractalDf64;
  if (!cachedRenderFractalDf64Fma) {
    cachedRenderFractalDf64Fma = wgslFn(
      buildRenderFractalEntry('renderFractalDf64Fma', 'getFractalDataDf64', 'df64') +
        WGSL_SHARED_CONSTANTS_AND_ITERS +
        buildDf64Helpers(true) +
        WGSL_DF64_KERNELS +
        WGSL_GET_FRACTAL_DATA_DF64,
    ) as unknown as typeof renderFractalDf64;
  }
  return cachedRenderFractalDf64Fma;
}
