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
 *    - Mode `1` (Deep-Zoom `df64` + 72-bit `tf`): Uses Dekker/Knuth `dfTwoSum` / `dfTwoProd` (with
 *      `bitcast` `dfBarrier` guards against `-ffast-math` reassociation) and 72-bit triple-float
 *      modular folding for Menger Sponge (`type 1`) across `1x` to `10^13x` magnifications, while
 *      keeping the primary raymarch loop in single-precision `f32`.
 * 2. Continuous Pixel-Cone Detail & Over-Relaxed Sphere Tracing:
 *    - Computes continuous `iterFloat` from `uniformLog2Zoom` and `totalDist`, smoothly blending
 *      adjacent iterations via `smoothstep` (`0` LOD popping) and applying $C^1$-smooth pixel-cone
 *      early exits (`coneRatio` / `derivWorld * coneWorld`).
 *    - Traces with over-relaxation (`omega = 1.35` / `1.50`) and conservative step-back (`0.85 * r`)
 *      preserving `(prevDist, prevSigned, hasPrev)` so hollow-shell secant refinement never punches
 *      through thin geometry, plus the fixed near-clipping window (`totalDist < 0.38`).
 * 3. Normals, Stochastic 1-Tap IGN AO, & Scale-Invariant Fog:
 *    - 4-tap tetrahedral central differences with `df64`-tightened stencil floor, Halton sub-pixel
 *      jitter, 1-tap Interleaved Gradient Noise AO (`uniformSampleIndex`), ACES tonemapping, and
 *      zoom-normalized canyon fog.
 */
function buildRenderFractalEntry(
  fnName: string,
  fractalDataFnName: string,
  regime: string = 'dual',
): string {
  const epsFloorBlock =
    regime === 'f32'
      ? `let epsFloorFrac = f32FloorFrac;`
      : regime === 'df64'
        ? `let df64FloorFrac = select(1.5 * maxOriginAbs * 7.105427e-15, 1e-15, uniformType == 1);
      let epsFloorFrac = df64FloorFrac;`
        : `let df64FloorFrac = select(1.5 * maxOriginAbs * 7.105427e-15, 1e-15, uniformType == 1);
      let epsFloorFrac = select(f32FloorFrac, df64FloorFrac, uniformPrecisionMode == 1);`;
  const df64StepCapLogic = `var interactiveDfSteps = 80.0;
    var settledDfSteps = 240.0;
    if (uniformType == 0) { interactiveDfSteps = 96.0; settledDfSteps = 320.0; } else if (uniformType == 4) { interactiveDfSteps = 64.0; settledDfSteps = 136.0; }`;
  const df64StepCapBlock =
    regime === 'f32'
      ? ''
      : regime === 'df64'
        ? `\n    ${df64StepCapLogic}\n    maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle)));`
        : `\n    ${df64StepCapLogic}\n    if (uniformPrecisionMode == 1) { maxSteps = min(maxSteps, i32(mix(interactiveDfSteps, settledDfSteps, clampedSettle))); }`;
  const df64MinConeBlock =
    regime === 'f32'
      ? `\n    let df64MinConeWorld = 0.0;`
      : regime === 'df64'
        ? `\n    let maxOriginAbsTop = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));\n    let df64MinConeWorld = select(0.0, 64.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, uniformType != 1);`
        : `\n    let maxOriginAbsTop = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));\n    let df64MinConeWorld = select(0.0, 64.0 * maxOriginAbsTop * 3.5527137e-15 * zoomScale, uniformPrecisionMode == 1 && uniformType != 1);`;
  const df64IterCapLogic = `if (uniformType == 0) { maxIterCap = 40.0; }
      else if (uniformType == 1) { maxIterCap = mix(26.0, 36.0, effectiveSettle); }
      else if (uniformType == 2) { maxIterCap = 128.0; }
      else if (uniformType == 3) { maxIterCap = 64.0; }
      else if (uniformType == 4) { maxIterCap = mix(32.0, 48.0, effectiveSettle); }
      else if (uniformType == 5) { maxIterCap = mix(26.0, 36.0, effectiveSettle); }`;
  const df64IterCapBlock =
    regime === 'f32'
      ? ''
      : regime === 'df64'
        ? `\n    var maxIterCap = 250.0;\n    ${df64IterCapLogic}`
        : `\n    var maxIterCap = 250.0;\n    if (uniformPrecisionMode == 1) {\n      ${df64IterCapLogic}\n    }`;
  const iterUpperBound = regime === 'f32' ? '250.0' : 'maxIterCap';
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
    let rayDirection = uniformRotation * normalize(vec3<f32>(uvCoords, 1.5));

    var totalDist = 0.25;
    var prevDist = 0.25;
    var prevSigned = 0.0;
    var hasPrev = false;
    var wasOverRelaxed = false;
    var prevStepRadius = 0.0;
    var prevStepLength = 0.0;
    var relaxCooldown = 0;
    var stepCount = 0;
    var isHit = false;
    var hitOrbitTrap = 0.0;
    var hitIterFloat = 1.0;
    var lastDist = 10.0;
    var lastOrbitTrap = 0.0;
    var lastIterFloat = 1.0;

    let clampedSettle = clamp(uniformSettleTime, 0.0, 1.0);
    let interactiveTargetSteps = clamp(uniformInteractiveSteps, 1.0, 800.0);
    let settledTargetSteps = clamp(uniformSettledSteps, 1.0, 800.0);
    let baseSteps = mix(interactiveTargetSteps, settledTargetSteps, clampedSettle);
    var maxSteps = i32(baseSteps);${df64StepCapBlock}

    let pixelScale = 1.0 / max(300.0, resolution.y * 1.5);
    let effectiveEpsilon = max(pixelScale * 0.35, mix(uniformInteractiveEpsilon, uniformSettledEpsilon, clampedSettle));
    let effectiveSettle = select(clampedSettle, 0.0, uniformInteracting > 0.5);${df64IterCapBlock}
    let baseIter = mix(uniformAdaptiveIterations, uniformAdaptiveSettledIterations, effectiveSettle);
    let itersPerOctave = getItersPerOctave(uniformType, uniformParameters.y);
    let baseOmega = select(1.35, 1.50, uniformType == 2 || uniformType == 3 || uniformType == 5);
    let escapeDist = mix(50.0, 100.0, clampedSettle) * max(1.0, zoomScale);${df64MinConeBlock}

    var phase: i32 = 0;
    var stepIdx: i32 = 0;
    var hitGeomInit = false;
    var hitDeltaFrac = vec3<f32>(0.0, 0.0, 0.0);
    var normalEpsFrac: f32 = 0.0;
    var hitNormalConeWorld: f32 = 0.0;
    var hitAoConeWorld: f32 = 0.0;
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

    for (var loopIter: i32 = 0; loopIter < 1032; loopIter = loopIter + 1) {
      var threshold: f32 = 0.0;
      var iterFloat: f32 = hitIterFloat;
      var evalDelta = vec3<f32>(0.0, 0.0, 0.0);
      var evalCone: f32 = 0.0;

      if (phase == 0) {
        if (stepIdx >= maxSteps) {
          if (stepCount > 0 && totalDist >= minHitDist && totalDist < escapeDist && lastDist < max(0.0000005, effectiveEpsilon * totalDist) * 12.0) {
            isHit = true;
            hitOrbitTrap = lastOrbitTrap;
            hitIterFloat = lastIterFloat;
            phase = 1;
          } else {
            break;
          }
        }
        if (phase == 0) {
          threshold = max(0.0000005, effectiveEpsilon * totalDist);
          let coneOctaves = max(0.0, uniformLog2Zoom + log2(5.0 / max(0.25, totalDist)));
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
          hitNormalConeWorld = max(hitConeWorld * 0.25, df64MinConeWorld);
          hitAoConeWorld = max(hitConeWorld * 0.5, df64MinConeWorld);
          let pixelFootprint = pixelScale * totalDist;
          let maxOriginAbs = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));
          let f32FloorFrac = 4.0 * maxOriginAbs * 1.1920929e-7;
          ${epsFloorBlock}
          let epsFloorWorld = epsFloorFrac / max(1e-30, uniformWorldScale);
          let normalEpsWorld = max(max(hitThreshold * 2.5, pixelFootprint * 0.75), epsFloorWorld);
          normalEpsFrac = normalEpsWorld * uniformWorldScale;
        }
        iterFloat = hitIterFloat;
        if (phase == 1) {
          evalDelta = hitDeltaFrac + k1 * normalEpsFrac;
          evalCone = hitNormalConeWorld;
        } else if (phase == 2) {
          evalDelta = hitDeltaFrac + k2 * normalEpsFrac;
          evalCone = hitNormalConeWorld;
        } else if (phase == 3) {
          evalDelta = hitDeltaFrac + k3 * normalEpsFrac;
          evalCone = hitNormalConeWorld;
        } else if (phase == 4) {
          evalDelta = hitDeltaFrac + k4 * normalEpsFrac;
          evalCone = hitNormalConeWorld;
        } else {
          evalDelta = hitDeltaFrac + hitNormal * (hrWorld * uniformWorldScale);
          evalCone = hitAoConeWorld;
        }
      }

      let data = ${fractalDataFnName}(
        uniformOriginHi,
        uniformOriginLo,
        uniformOriginSub,
        evalDelta,
        uniformType,
        uniformParameters,
        iterFloat,
        evalCone,
        effectiveSettle,
        uniformSlicerEnabled,
        uniformSlicerOffset,
        uniformSlicerAxis,
        uniformLog2Zoom,
        uniformZeroGuard,
        uniformPrecisionMode
      );

      if (phase == 0) {
        let signedDist = data.x;
        if (!(signedDist >= 0.0 || signedDist < 0.0)) { break; }
        let dist = select(abs(signedDist), signedDist, uniformSlicerEnabled > 0.5);
        lastDist = dist;
        lastOrbitTrap = data.y;
        lastIterFloat = iterFloat;

        if (wasOverRelaxed && (prevStepLength > (prevStepRadius + max(0.0, dist)) * 0.95 || (hasPrev && prevSigned * signedDist < 0.0))) {
          totalDist = prevDist + 0.85 * prevStepRadius;
          lastDist = 10.0;
          wasOverRelaxed = false;
          relaxCooldown = 4;
          stepIdx = stepIdx + 1;
          stepCount = stepCount + 1;
          continue;
        }

        if (totalDist >= minHitDist && hasPrev && prevSigned * signedDist < 0.0 && abs(prevSigned) < 0.2) {
          let tFrac = abs(prevSigned) / (abs(prevSigned) + abs(signedDist) + 1e-10);
          let crossDist = prevDist + (totalDist - prevDist) * tFrac;
          if (crossDist < minHitDist) {
            totalDist = minHitDist + 0.04;
            lastDist = 10.0;
            hasPrev = false;
            wasOverRelaxed = false;
            stepIdx = stepIdx + 1;
            continue;
          }
          totalDist = crossDist;
          isHit = true;
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          phase = 1;
          continue;
        }

        if (dist < threshold) {
          if (totalDist < minHitDist) {
            totalDist = totalDist + max(0.05, dist);
            lastDist = 10.0;
            hasPrev = false;
            wasOverRelaxed = false;
            stepIdx = stepIdx + 1;
            continue;
          }
          isHit = true;
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          phase = 1;
          continue;
        }

        let baseStep = max(threshold * 0.25, dist);
        var activeOmega = baseOmega;
        if (totalDist < 0.60 || dist < threshold * 12.0 || relaxCooldown > 0) {
          activeOmega = 1.0;
        }
        if (relaxCooldown > 0) { relaxCooldown = relaxCooldown - 1; }
        let stepLen = baseStep * activeOmega;

        prevDist = totalDist;
        prevSigned = signedDist;
        hasPrev = true;
        wasOverRelaxed = activeOmega > 1.01;
        prevStepRadius = dist;
        prevStepLength = stepLen;
        totalDist = totalDist + stepLen;
        stepIdx = stepIdx + 1;
        stepCount = stepCount + 1;

        if (totalDist > escapeDist) { break; }
      } else if (phase == 1) {
        d1 = data.x;
        phase = 2;
      } else if (phase == 2) {
        d2 = data.x;
        phase = 3;
      } else if (phase == 3) {
        d3 = data.x;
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
        let ddWorld = abs(data.x);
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

      let a = 2.51;
      let b = 0.03;
      let c = 2.43;
      let d = 0.59;
      let e = 0.14;
      let mappedColor = (rawColor * (a * rawColor + b)) / (rawColor * (c * rawColor + d) + e);
      let finalColor = clamp(mappedColor, vec3<f32>(0.0), vec3<f32>(1.0));

      let fogDist = totalDist / max(1.0, exp2(min(20.0, uniformLog2Zoom) * 0.8));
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
      return 1.25;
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
    return select(rawDist, min(rawDist, (pLen - 1.2) * zoomScale), pLen > 1.35);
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
      min(rawDist, (pLen - 1.8) * zoomScale),
      clamp(rawDist, -2.0 * zoomScale, 2.5 * zoomScale),
      pLen <= 2.0
    );
  }
`;

const WGSL_DF64_TYPES_AND_HELPERS = `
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

  fn dfBarrier(x: f32, g: f32) -> f32 {
    return bitcast<f32>(bitcast<u32>(x) ^ bitcast<u32>(abs(g)));
  }

  fn dfBarrier3(v: vec3<f32>, g: f32) -> vec3<f32> {
    return vec3<f32>(dfBarrier(v.x, g), dfBarrier(v.y, g), dfBarrier(v.z, g));
  }

  fn dfQuickTwoSum(a: f32, b: f32, g: f32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    return vec2<f32>(s, b - v);
  }

  fn dfTwoSum(a: f32, b: f32, g: f32) -> vec2<f32> {
    let s = dfBarrier(a + b, g);
    let v = dfBarrier(s - a, g);
    let sv = dfBarrier(s - v, g);
    let e1 = dfBarrier(a - sv, g);
    let e2 = dfBarrier(b - v, g);
    return vec2<f32>(s, e1 + e2);
  }

  fn dfTwoProd(a: f32, b: f32, g: f32) -> vec2<f32> {
    let p = dfBarrier(a * b, g);
    return vec2<f32>(p, fma(a, b, -p));
  }

  fn dfAdd(a: vec2<f32>, b: vec2<f32>, g: f32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b.x, g);
    let t = dfTwoSum(a.y, b.y, g);
    let c = dfBarrier(s.y + t.x, g);
    let v = dfQuickTwoSum(s.x, c, g);
    let w = dfBarrier(t.y + v.y, g);
    return dfQuickTwoSum(v.x, w, g);
  }

  fn dfAddF32(a: vec2<f32>, b: f32, g: f32) -> vec2<f32> {
    let s = dfTwoSum(a.x, b, g);
    return dfQuickTwoSum(s.x, dfBarrier(s.y + a.y, g), g);
  }

  fn dfSub(a: vec2<f32>, b: vec2<f32>, g: f32) -> vec2<f32> {
    return dfAdd(a, -b, g);
  }

  fn dfSubF32(a: vec2<f32>, b: f32, g: f32) -> vec2<f32> {
    return dfAddF32(a, -b, g);
  }

  fn dfMul(a: vec2<f32>, b: vec2<f32>, g: f32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b.x, g);
    let e = dfBarrier(p.y + dfBarrier(a.x * b.y + a.y * b.x, g), g);
    return dfQuickTwoSum(p.x, e, g);
  }

  fn dfMulF32(a: vec2<f32>, b: f32, g: f32) -> vec2<f32> {
    let p = dfTwoProd(a.x, b, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + a.y * b, g), g);
  }

  fn dfSqr(a: vec2<f32>, g: f32) -> vec2<f32> {
    let p = dfTwoProd(a.x, a.x, g);
    return dfQuickTwoSum(p.x, dfBarrier(p.y + 2.0 * a.x * a.y, g), g);
  }

  fn dfDiv(a: vec2<f32>, b: vec2<f32>, g: f32) -> vec2<f32> {
    if (abs(b.x) < 1e-37) { return vec2<f32>(0.0, 0.0); }
    let invB = 1.0 / b.x;
    let q1 = a.x * invB;
    let r = dfSub(a, dfMulF32(b, q1, g), g);
    return dfQuickTwoSum(q1, (r.x + r.y) * invB, g);
  }

  fn dfSqrt(a: vec2<f32>, g: f32) -> vec2<f32> {
    if (a.x <= 0.0) { return vec2<f32>(0.0, 0.0); }
    let x = sqrt(a.x);
    let x2 = dfTwoProd(x, x, g);
    let diff = dfSub(a, x2, g);
    let dx = (diff.x + diff.y) / (2.0 * x);
    return dfQuickTwoSum(x, dx, g);
  }

  fn dfInvSqrt(a: vec2<f32>, g: f32) -> vec2<f32> {
    if (a.x < 1e-36) { return vec2<f32>(0.0, 0.0); }
    let y = inverseSqrt(a.x);
    let ay2 = dfMul(a, dfSqr(vec2<f32>(y, 0.0), g), g);
    let diff = dfAddF32(-ay2, 1.0, g);
    return dfQuickTwoSum(y, (diff.x + diff.y) * (0.5 * y), g);
  }

  fn dfFract(t: vec2<f32>, g: f32) -> vec2<f32> {
    let fh = t.x - trunc(t.x);
    let fy = t.y - trunc(t.y);
    var r = dfTwoSum(fh, fy, g);
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    if (r.x < 0.0 || (r.x == 0.0 && r.y < 0.0)) { r = dfAddF32(r, 1.0, g); }
    if (r.x > 1.0 || (r.x == 1.0 && r.y >= 0.0)) { r = dfAddF32(r, -1.0, g); }
    return r;
  }

  fn dfTwoSum3(a: vec3<f32>, b: vec3<f32>, g: f32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    let sv = dfBarrier3(s - v, g);
    let e1 = dfBarrier3(a - sv, g);
    let e2 = dfBarrier3(b - v, g);
    return df3(s, e1 + e2);
  }

  fn dfQuickTwoSum3(a: vec3<f32>, b: vec3<f32>, g: f32) -> df3 {
    let s = dfBarrier3(a + b, g);
    let v = dfBarrier3(s - a, g);
    return df3(s, b - v);
  }

  fn df3Add(a: df3, b: df3, g: f32) -> df3 {
    let s = dfTwoSum3(a.hi, b.hi, g);
    let t = dfTwoSum3(a.lo, b.lo, g);
    let c = dfBarrier3(s.lo + t.hi, g);
    let v = dfQuickTwoSum3(s.hi, c, g);
    let w = dfBarrier3(t.lo + v.lo, g);
    return dfQuickTwoSum3(v.hi, w, g);
  }

  fn df3MulF32(a: df3, b: f32, g: f32) -> df3 {
    let px = dfMulF32(vec2<f32>(a.hi.x, a.lo.x), b, g);
    let py = dfMulF32(vec2<f32>(a.hi.y, a.lo.y), b, g);
    let pz = dfMulF32(vec2<f32>(a.hi.z, a.lo.z), b, g);
    return df3(vec3<f32>(px.x, py.x, pz.x), vec3<f32>(px.y, py.y, pz.y));
  }

  fn df3MulDf(a: df3, b: vec2<f32>, g: f32) -> df3 {
    let px = dfMul(vec2<f32>(a.hi.x, a.lo.x), b, g);
    let py = dfMul(vec2<f32>(a.hi.y, a.lo.y), b, g);
    let pz = dfMul(vec2<f32>(a.hi.z, a.lo.z), b, g);
    return df3(vec3<f32>(px.x, py.x, pz.x), vec3<f32>(px.y, py.y, pz.y));
  }

  fn df3Dot(a: df3, b: df3, g: f32) -> vec2<f32> {
    let xx = dfMul(vec2<f32>(a.hi.x, a.lo.x), vec2<f32>(b.hi.x, b.lo.x), g);
    let yy = dfMul(vec2<f32>(a.hi.y, a.lo.y), vec2<f32>(b.hi.y, b.lo.y), g);
    let zz = dfMul(vec2<f32>(a.hi.z, a.lo.z), vec2<f32>(b.hi.z, b.lo.z), g);
    return dfAdd(dfAdd(xx, yy, g), zz, g);
  }

  fn df3Length(a: df3, g: f32) -> vec2<f32> {
    return dfSqrt(df3Dot(a, a, g), g);
  }

  fn makePointDf(originHi: vec3<f32>, originLo: vec3<f32>, originSub: vec3<f32>, deltaFrac: vec3<f32>, g: f32) -> df3 {
    let subDelta = dfTwoSum3(originSub, deltaFrac, g);
    let loPart = df3Add(df3(originLo, vec3<f32>(0.0, 0.0, 0.0)), subDelta, g);
    return df3Add(df3(originHi, vec3<f32>(0.0, 0.0, 0.0)), loPart, g);
  }

  // --- Triple-Float (72-bit) Helpers for Menger Sponge ---

  fn tfAddF32(a: tf, b: f32, g: f32) -> tf {
    let s0 = dfTwoSum(a.x, b, g);
    let s1 = dfTwoSum(a.y, s0.y, g);
    let s2 = dfBarrier(a.z + s1.y, g);
    let r1 = dfTwoSum(s0.x, s1.x, g);
    let r2 = dfTwoSum(r1.y, s2, g);
    return tf(r1.x, r2.x, r2.y);
  }

  fn tfMulF32(a: tf, b: f32, g: f32) -> tf {
    let p0 = dfTwoProd(a.x, b, g);
    let p1 = dfTwoProd(a.y, b, g);
    let p2 = dfBarrier(a.z * b, g);
    let t0 = dfTwoSum(p0.y, p1.x, g);
    let t1 = dfBarrier(t0.y + dfBarrier(p1.y + p2, g), g);
    let r0 = dfTwoSum(p0.x, t0.x, g);
    let r1 = dfTwoSum(r0.y, t1, g);
    return tf(r0.x, r1.x, r1.y);
  }

  fn tfMengerFoldCoord(p: tf, s: tf, scale: f32, g: f32) -> f32 {
    let hx = p.x * 0.5;
    let hy = p.y * 0.5;
    let hz = p.z * 0.5;
    if (s.x < 4.0e6) {
      let p0 = dfTwoProd(hx, s.x, g);
      let f0 = p0.x - trunc(p0.x);
      let s1 = dfTwoSum(0.5, f0, g);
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
    let a45 = dfAdd(dfTwoSum(f4x, f5x, g), dfTwoSum(0.5, f0y, g), g);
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

  fn dfComplexPowInt(cr: vec2<f32>, ci: vec2<f32>, expInt: i32, g: f32) -> vec4<f32> {
    if (expInt == 8) {
      let r1 = dfSub(dfSqr(cr, g), dfSqr(ci, g), g);
      let i1 = dfMulF32(dfMul(cr, ci, g), 2.0, g);
      let r2 = dfSub(dfSqr(r1, g), dfSqr(i1, g), g);
      let i2 = dfMulF32(dfMul(r1, i1, g), 2.0, g);
      let r3 = dfSub(dfSqr(r2, g), dfSqr(i2, g), g);
      let i3 = dfMulF32(dfMul(r2, i2, g), 2.0, g);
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
        let bi = dfMulF32(dfMul(baseR, baseI, g), 2.0, g);
        baseR = br;
        baseI = bi;
      }
    }
    return vec4<f32>(resR.x, resR.y, resI.x, resI.y);
  }

  fn dfSinCos(x: vec2<f32>, g: f32) -> vec4<f32> {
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

  fn dfAtan2(y: vec2<f32>, x: vec2<f32>, g: f32) -> vec2<f32> {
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

  fn dfExp(x: vec2<f32>, g: f32) -> vec2<f32> {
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

  fn dfLog(x: vec2<f32>, g: f32) -> vec2<f32> {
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

  fn getMandelbulbF32(point: vec3<f32>, power: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    var z = point;
    var derivative: f32 = 1.0;
    var derivBias: f32 = 1.0;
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

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2) {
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

      let safeRadius = max(1e-10, radius);
      if (radius < 1e-10) {
        derivative = select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4);
        z = point;
      } else {
        derivative = pow(safeRadius, safePower - 1.0) * safePower * derivative + derivBias;
        let zr = pow(safeRadius, safePower);
        let rho2 = z.x * z.x + z.y * z.y;
        let rho = sqrt(rho2);
        let invR = 1.0 / safeRadius;
        if (isIntPow) {
          let thetaPow = f32ComplexPowInt(z.z * invR, rho * invR, intPow);
          var phiPow = vec2<f32>(1.0, 0.0);
          if (rho >= 1e-18) {
            let invRho = 1.0 / rho;
            phiPow = f32ComplexPowInt(z.x * invRho, z.y * invRho, intPow);
          }
          z = zr * vec3<f32>(
            thetaPow.y * phiPow.x,
            thetaPow.y * phiPow.y,
            thetaPow.x
          ) + point;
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
          z = zr * vec3<f32>(
            sinTP * cosPPhi,
            sinTP * sinPPhi,
            cosTP
          ) + point;
        }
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

  fn getMengerSpongeF32(point: vec3<f32>, scale: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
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

      let a = safeScale * abs(fract((z * s + 1.0) * 0.5) * 2.0 - 1.0) - 1.0;
      s = s * safeScale;

      let da = max(a.x, a.y);
      let db = max(a.y, a.z);
      let dc = max(a.z, a.x);
      let c = ((1.0 - min(da, min(db, dc))) / s) * zoomScale;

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
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var orbitTrap = dot(z, z);
    var radius = length(z);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(point);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = juliaFinalDist(radius, 0.0, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * radius * derivative);
      z = vec3<f32>(
        z.x * z.x - z.y * z.y - z.z * z.z,
        2.0 * z.x * z.y,
        2.0 * z.x * z.z
      ) + constant;

      orbitTrap = min(orbitTrap, dot(z, z));
      radius = length(z);
      if (i == n) { break; }
    }

    let dCurr = juliaFinalDist(radius, 0.0, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiF32(point: vec3<f32>, scale: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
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

      z = z * safeScale - vec3<f32>(1.0) * (safeScale - 1.0);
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
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z, z) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }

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

    let dCurr = length(z) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(sqrt(orbitTrap) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let dPrev = length(prevZ) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianF32(point: vec3<f32>, scale: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32) -> vec2<f32> {
    let safeScale = max(0.05, abs(scale));
    var z = point;
    var scaleFactor: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let clampedIter = clamp(iterFloat, 1.0, 48.0);
    let n = i32(floor(clampedIter));
    let sf = smoothstep(0.0, 1.0, fract(clampedIter));

    var hasBlend = false;
    var blendW = sf;
    var prevZy = z.y;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 49; i = i + 1) {
      if (i == n && sf < 1e-5) { break; }

      prevZy = z.y;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      z = -1.0 + 2.0 * fract(0.5 * z + 0.5);
      let r2 = max(1e-30, dot(z, z));
      var k = safeScale / r2;
      z = z * k;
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
    let kConeMbox = mix(32.0, 96.0, effectiveSettle);
    let kEscape = mix(64.0, 256.0, effectiveSettle);
    let pt = originHi + (originLo + deltaFrac);
    if (fractalType == 0) {
      data = getMandelbulbF32(pt, params.y, iterFloat, log2Zoom, coneWorld, kEscape);
    } else if (fractalType == 1) {
      data = getMengerSpongeF32(pt, params.y, iterFloat, log2Zoom, coneWorld, kCone);
    } else if (fractalType == 2) {
      data = getJuliaF32(pt, vec3<f32>(params.z, params.w, 0.1), iterFloat, log2Zoom, coneWorld, kEscape);
    } else if (fractalType == 3) {
      data = getSierpinskiF32(pt, params.y, iterFloat, log2Zoom, coneWorld, kCone);
    } else if (fractalType == 4) {
      data = getMandelboxF32(pt, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox);
    } else if (fractalType == 5) {
      data = getApollonianF32(pt, params.y, iterFloat, log2Zoom, coneWorld, kCone);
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

  fn getMandelbulbDf64(pt: df3, power: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: f32) -> vec2<f32> {
    let safePower = clamp(power, 1.0, 24.0);
    var z = pt;
    var derivative: f32 = 1.0;
    var derivBias: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var r2Df = df3Dot(z, z, g);
    var rDf = dfSqrt(r2Df, g);
    var radius = rDf.x;
    var orbitTrap: f32 = r2Df.x;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(pt.hi);
    let isIntPow = abs(safePower - round(safePower)) < 1e-5 && safePower >= 1.0 && safePower <= 24.0;
    let intPow = i32(round(safePower));

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = mandelbulbFinalDist(radius, rDf.y, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivBias = derivBias * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      if (rDf.x < 1e-18) {
        derivative = select(derivBias, derivative + derivBias, abs(safePower - 1.0) < 1e-4);
        z = pt;
      } else {
        derivative = pow(max(1e-10, radius), safePower - 1.0) * safePower * derivative + derivBias;
        let zx = vec2<f32>(z.hi.x, z.lo.x);
        let zy = vec2<f32>(z.hi.y, z.lo.y);
        let zz = vec2<f32>(z.hi.z, z.lo.z);
        let rho2 = dfAdd(dfSqr(zx, g), dfSqr(zy, g), g);
        var invRho = vec2<f32>(0.0, 0.0);
        var rho = vec2<f32>(0.0, 0.0);
        if (rho2.x >= 1e-36) {
          invRho = dfInvSqrt(rho2, g);
          rho = dfMul(rho2, invRho, g);
        }

        if (isIntPow) {
          let thetaPow = dfComplexPowInt(zz, rho, intPow, g);
          var phiPow = vec4<f32>(1.0, 0.0, 0.0, 0.0);
          if (rho.x >= 1e-18) {
            let cPhi = dfMul(zx, invRho, g);
            let sPhi = dfMul(zy, invRho, g);
            phiPow = dfComplexPowInt(cPhi, sPhi, intPow, g);
          }
          let zrSin = vec2<f32>(thetaPow.z, thetaPow.w);
          let nx = dfMul(zrSin, vec2<f32>(phiPow.x, phiPow.y), g);
          let ny = dfMul(zrSin, vec2<f32>(phiPow.z, phiPow.w), g);
          let zTerm = df3(vec3<f32>(nx.x, ny.x, thetaPow.x), vec3<f32>(nx.y, ny.y, thetaPow.y));
          z = df3Add(zTerm, pt, g);
        } else {
          let lnR = dfLog(rDf, g);
          let rPowN = dfExp(dfMulF32(lnR, safePower, g), g);
          let theta = dfAtan2(rho, zz, g);
          let phi = dfAtan2(zy, zx, g);
          let scTheta = dfSinCos(dfMulF32(theta, safePower, g), g);
          let scPhi = dfSinCos(dfMulF32(phi, safePower, g), g);
          let zrSin = dfMul(rPowN, vec2<f32>(scTheta.x, scTheta.y), g);
          let nx = dfMul(zrSin, vec2<f32>(scPhi.z, scPhi.w), g);
          let ny = dfMul(zrSin, vec2<f32>(scPhi.x, scPhi.y), g);
          let nz = dfMul(rPowN, vec2<f32>(scTheta.z, scTheta.w), g);
          let zTerm = df3(vec3<f32>(nx.x, ny.x, nz.x), vec3<f32>(nx.y, ny.y, nz.y));
          z = df3Add(zTerm, pt, g);
        }
      }

      r2Df = df3Dot(z, z, g);
      rDf = dfSqrt(r2Df, g);
      radius = rDf.x;
      orbitTrap = min(orbitTrap, r2Df.x);
      if (i == n) { break; }
    }

    let dCurr = mandelbulbFinalDist(radius, rDf.y, derivative, derivLog2, pLen, log2Zoom);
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
    iterFloat: f32,
    log2Zoom: f32,
    coneWorld: f32,
    kCone: f32,
    g: f32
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
    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    for (var i: i32 = 0; i < 128; i = i + 1) {
      if (i > n || (i == n && sf < 1e-5)) { break; }
      if (sTf.x > 1e17) { break; }

      let fx = tfMengerFoldCoord(zx, sTf, safeScale, g);
      let fy = tfMengerFoldCoord(zy, sTf, safeScale, g);
      let fz = tfMengerFoldCoord(zz, sTf, safeScale, g);
      sTf = tfMulF32(sTf, safeScale, g);

      let da = max(fx, fy);
      let db = max(fy, fz);
      let dc = max(fz, fx);
      let c = ((1.0 - min(da, min(db, dc))) / sTf.x) * zoomScale;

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

  fn getJuliaDf64(pt: df3, constant: vec3<f32>, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kEscape: f32, g: f32) -> vec2<f32> {
    var z = pt;
    var derivative: f32 = 1.0;
    var derivLog2: f32 = 0.0;
    var r2Df = df3Dot(z, z, g);
    var rDf = dfSqrt(r2Df, g);
    var radius = rDf.x;
    var orbitTrap: f32 = r2Df.x;

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));
    let pLen = length(pt.hi);

    var hasBlend = false;
    var dPrev = 0.0;
    var trapPrev = 0.0;
    var blendW = sf;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (radius > 4.0) { break; }
      if (coneWorld > 0.0 && i >= 2) {
        let derivWorld = derivative * exp2(derivLog2 - log2Zoom);
        if (derivWorld * coneWorld > kEscape) { break; }
      }
      if (i == n) {
        if (sf < 1e-5) { break; }
        dPrev = juliaFinalDist(radius, rDf.y, derivative, derivLog2, pLen, log2Zoom);
        trapPrev = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
        hasBlend = true;
        blendW = sf;
      }

      if (derivative > 1e18) {
        derivative = derivative * POW2_NEG60;
        derivLog2 = derivLog2 + 60.0;
      }

      derivative = max(1e-20, 2.0 * radius * derivative);
      let zx = vec2<f32>(z.hi.x, z.lo.x);
      let zy = vec2<f32>(z.hi.y, z.lo.y);
      let zz = vec2<f32>(z.hi.z, z.lo.z);
      let nx = dfAddF32(dfSub(dfSub(dfSqr(zx, g), dfSqr(zy, g), g), dfSqr(zz, g), g), constant.x, g);
      let ny = dfAddF32(dfMulF32(dfMul(zx, zy, g), 2.0, g), constant.y, g);
      let nz = dfAddF32(dfMulF32(dfMul(zx, zz, g), 2.0, g), constant.z, g);
      z = df3(vec3<f32>(nx.x, ny.x, nz.x), vec3<f32>(nx.y, ny.y, nz.y));

      r2Df = df3Dot(z, z, g);
      rDf = dfSqrt(r2Df, g);
      radius = rDf.x;
      orbitTrap = min(orbitTrap, r2Df.x);
      if (i == n) { break; }
    }

    let dCurr = juliaFinalDist(radius, rDf.y, derivative, derivLog2, pLen, log2Zoom);
    let trapCurr = clamp(sqrt(orbitTrap) / 2.0, 0.0, 1.0);
    if (hasBlend) {
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getSierpinskiDf64(pt: df3, scale: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: f32) -> vec2<f32> {
    let safeScale = max(1.0, scale);
    var zx = vec2<f32>(pt.hi.x, pt.lo.x);
    var zy = vec2<f32>(pt.hi.y, pt.lo.y);
    var zz = vec2<f32>(pt.hi.z, pt.lo.z);
    let scaleM1 = dfTwoSum(safeScale, -1.0, g);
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

      zx = dfSub(dfMulF32(zx, safeScale, g), scaleM1, g);
      zy = dfSub(dfMulF32(zy, safeScale, g), scaleM1, g);
      zz = dfSub(dfMulF32(zz, safeScale, g), scaleM1, g);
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

  fn dfBoxFold1(c: vec2<f32>, g: f32) -> vec2<f32> {
    if (c.x > 1.0 || (c.x == 1.0 && c.y > 0.0)) { return dfSub(vec2<f32>(2.0, 0.0), c, g); }
    if (c.x < -1.0 || (c.x == -1.0 && c.y < 0.0)) { return dfSub(vec2<f32>(-2.0, 0.0), c, g); }
    return c;
  }

  fn getMandelboxDf64(pt: df3, scale: f32, minRadius: f32, fixedRadius: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: f32) -> vec2<f32> {
    var z = pt;
    var scaleFactor: f32 = 1.0;
    var scaleBias: f32 = 1.0;
    var scaleLog2: f32 = 0.0;
    var orbitTrap: f32 = 1e10;

    let minR2Raw = dfTwoProd(minRadius, minRadius, g);
    let minR2 = select(minR2Raw, vec2<f32>(1e-12, 0.0), minR2Raw.x < 1e-12);
    let fixR2Raw = dfTwoProd(fixedRadius, fixedRadius, g);
    let fixR2 = select(fixR2Raw, minR2, fixR2Raw.x < minR2.x || (fixR2Raw.x == minR2.x && fixR2Raw.y < minR2.y));
    let fixOverMin = dfDiv(fixR2, minR2, g);

    let n = i32(floor(iterFloat));
    let sf = smoothstep(0.0, 1.0, fract(iterFloat));

    var hasBlend = false;
    var blendW = sf;
    var prevZ = z;
    var prevScale = scaleFactor;
    var prevScaleLog2 = scaleLog2;
    var prevTrap = orbitTrap;

    for (var i: i32 = 0; i < 256; i = i + 1) {
      if (dot(z.hi, z.hi) > 1e4) { break; }
      if (i == n && sf < 1e-5) { break; }

      prevZ = z;
      prevScale = scaleFactor;
      prevScaleLog2 = scaleLog2;
      prevTrap = orbitTrap;

      let bx = dfBoxFold1(vec2<f32>(z.hi.x, z.lo.x), g);
      let by = dfBoxFold1(vec2<f32>(z.hi.y, z.lo.y), g);
      let bz = dfBoxFold1(vec2<f32>(z.hi.z, z.lo.z), g);
      z = df3(vec3<f32>(bx.x, by.x, bz.x), vec3<f32>(bx.y, by.y, bz.y));

      let r2 = df3Dot(z, z, g);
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
    let dCurr = (zLen.x + zLen.y) / max(1e-30, scaleFactor) * exp2(log2Zoom - scaleLog2);
    let trapCurr = clamp(sqrt(orbitTrap) * 2.0, 0.0, 1.0);
    if (hasBlend) {
      let pLen = df3Length(prevZ, g);
      let dPrev = (pLen.x + pLen.y) / max(1e-30, prevScale) * exp2(log2Zoom - prevScaleLog2);
      let trapPrev = clamp(sqrt(prevTrap) * 2.0, 0.0, 1.0);
      return vec2<f32>(mix(dPrev, dCurr, blendW), mix(trapPrev, trapCurr, blendW));
    }
    return vec2<f32>(dCurr, trapCurr);
  }

  fn getApollonianDf64(pt: df3, scale: f32, iterFloat: f32, log2Zoom: f32, coneWorld: f32, kCone: f32, g: f32) -> vec2<f32> {
    let safeScale = max(0.05, abs(scale));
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

      let fx = dfAddF32(dfMulF32(dfFract(dfAddF32(dfMulF32(vec2<f32>(z.hi.x, z.lo.x), 0.5, g), 0.5, g), g), 2.0, g), -1.0, g);
      let fy = dfAddF32(dfMulF32(dfFract(dfAddF32(dfMulF32(vec2<f32>(z.hi.y, z.lo.y), 0.5, g), 0.5, g), g), 2.0, g), -1.0, g);
      let fz = dfAddF32(dfMulF32(dfFract(dfAddF32(dfMulF32(vec2<f32>(z.hi.z, z.lo.z), 0.5, g), 0.5, g), g), 2.0, g), -1.0, g);
      z = df3(vec3<f32>(fx.x, fy.x, fz.x), vec3<f32>(fx.y, fy.y, fz.y));

      let r2 = df3Dot(z, z, g);
      let safeR2 = select(r2, vec2<f32>(1e-30, 0.0), r2.x < 1e-30);
      let kDf = dfDiv(vec2<f32>(safeScale, 0.0), safeR2, g);
      z = df3MulDf(z, kDf, g);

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
    let kConeDf = mix(3.0, 8.0, effectiveSettle);
    let kConeMbox = mix(24.0, 48.0, effectiveSettle);
    let kEscapeDf = mix(24.0, 96.0, effectiveSettle);
    let ptDf = makePointDf(originHi, originLo, originSub, deltaFrac, zeroGuard);
    if (fractalType == 0) {
      data = getMandelbulbDf64(ptDf, params.y, iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroGuard);
    } else if (fractalType == 1) {
      data = getMengerSpongeTf(originHi, originLo, originSub, deltaFrac, params.y, iterFloat, log2Zoom, coneWorld, kConeDf, zeroGuard);
    } else if (fractalType == 2) {
      data = getJuliaDf64(ptDf, vec3<f32>(params.z, params.w, 0.1), iterFloat, log2Zoom, coneWorld, kEscapeDf, zeroGuard);
    } else if (fractalType == 3) {
      data = getSierpinskiDf64(ptDf, params.y, iterFloat, log2Zoom, coneWorld, kConeDf, zeroGuard);
    } else if (fractalType == 4) {
      data = getMandelboxDf64(ptDf, params.y, params.z, params.w, iterFloat, log2Zoom, coneWorld, kConeMbox, zeroGuard);
    } else if (fractalType == 5) {
      data = getApollonianDf64(ptDf, params.y, iterFloat, log2Zoom, coneWorld, kConeDf, zeroGuard);
    }

    if (slicerEnabled > 0.5) {
      var axisCoord = vec2<f32>(ptDf.hi.z, ptDf.lo.z);
      if (slicerAxis == 0) { axisCoord = vec2<f32>(ptDf.hi.x, ptDf.lo.x); }
      else if (slicerAxis == 1) { axisCoord = vec2<f32>(ptDf.hi.y, ptDf.lo.y); }
      let planeFrac = dfSubF32(axisCoord, slicerOffset, zeroGuard);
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

export const renderFractal = /*#__PURE__*/ wgslFn(
  buildRenderFractalEntry('renderFractal', 'getFractalData') +
    WGSL_SHARED_CONSTANTS_AND_ITERS +
    WGSL_DF64_TYPES_AND_HELPERS +
    WGSL_F32_KERNELS_AND_DISPATCH +
    WGSL_DF64_KERNELS +
    WGSL_GET_FRACTAL_DATA_DF64 +
    WGSL_GET_FRACTAL_DATA_DUAL,
);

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
 * dead `f32` kernels for deep-zoom `precisionMode == 1`.
 */
export const renderFractalDf64 = /*#__PURE__*/ wgslFn(
  buildRenderFractalEntry('renderFractalDf64', 'getFractalDataDf64', 'df64') +
    WGSL_SHARED_CONSTANTS_AND_ITERS +
    WGSL_DF64_TYPES_AND_HELPERS +
    WGSL_DF64_KERNELS +
    WGSL_GET_FRACTAL_DATA_DF64,
);
