/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { FractalShaderModule, ShaderRegime } from '../fractals/types.ts';
import {
  buildBoundingSphereBlock,
  buildDf64IterCapBlock,
  buildDf64MinConeBlock,
  buildDf64StepCapBlock,
  buildEpsFloorBlock,
  buildRayPrecompBlock,
  buildStepperPolicyBlock,
} from './dispatch.ts';
import { buildNormalAoEvalPhase, WGSL_LIGHTING_AND_HDR, WGSL_NORMAL_AO_STEP_BRANCHES } from './shading.ts';
import { buildSlicerEvalBlock, buildSlicerRaySkipBlock } from './slicer.ts';

/**
 * Generates the primary 35-uniform WGSL raymarching entrypoint (`renderFractal*`)
 * from modular slicer, shading, normal/AO, bounding-sphere, and per-fractal policy snippets.
 */
export function buildRenderFractalEntry(
  fnName: string,
  fractalDataRayFnName: string,
  regime: ShaderRegime,
  modules: readonly FractalShaderModule[],
): string {
  const epsFloorBlock = buildEpsFloorBlock(modules, regime);
  const df64StepCapBlock = buildDf64StepCapBlock(modules, regime);
  const df64MinConeBlock = buildDf64MinConeBlock(modules, regime);
  const df64IterCapBlock = buildDf64IterCapBlock(modules, regime);
  const iterUpperBound = regime === 'f32' ? `384.0` : `maxIterCap`;
  const stepperPolicyBlock = buildStepperPolicyBlock(modules);
  const boundingSphereBlock = buildBoundingSphereBlock(modules);
  const rayPrecompBlock = buildRayPrecompBlock(modules, regime);
  const slicerRaySkipBlock = buildSlicerRaySkipBlock(regime);
  const normalAoEvalPhase = buildNormalAoEvalPhase(epsFloorBlock);
  const slicerEvalBlock = buildSlicerEvalBlock(fractalDataRayFnName);

  // 0 = conservative, 1 = exactOverRelax, 2 = noOverRelax
  const stepperMode: 0 | 1 | 2 =
    modules.length === 1 && modules[0].def.marchPolicy.stepper.kind === 'exact'
      ? modules[0].id === 5
        ? 2
        : 1
      : 0;

  const stepperStateDecls =
    stepperMode === 2
      ? ``
      : stepperMode === 1
        ? `
    var wasOverRelaxed = false;
    var prevRawRadius = 0.0;
    var prevStepLength = 0.0;
    var relaxCooldown = 0;`
        : `
    var wasOverRelaxed = false;
    var prevRawRadius = 0.0;
    var prevStepRadius = 0.0;
    var prevStepLength = 0.0;
    var localLip = 1.0;
    var relaxCooldown = 0;`;

  const stepperPreStepBlock =
    stepperMode === 2
      ? `let signChanged = (prevSigned > 0.0 && signedDist < 0.0) || (prevSigned < 0.0 && signedDist > 0.0);`
      : stepperMode === 1
        ? `let signChanged = (prevSigned > 0.0 && signedDist < 0.0) || (prevSigned < 0.0 && signedDist > 0.0);

        if (wasOverRelaxed && (prevStepLength > (prevRawRadius + max(0.0, dist)) * 0.95 || (hasPrev && signChanged))) {
          totalDist = prevDist + 0.85 * prevRawRadius;
          lastDist = 1e30;
          wasOverRelaxed = false;
          relaxCooldown = 4;
          stepCount = stepCount + 1;
          continue;
        }`
        : `// Track observed local ray slope |d_prev - d| / stepLen so conservative DEs can relax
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
        let signChanged = (prevSigned > 0.0 && signedDist < 0.0) || (prevSigned < 0.0 && signedDist > 0.0);

        if (wasOverRelaxed && (prevStepLength > (prevStepRadius + max(0.0, effRadius)) * 0.95 || (hasPrev && signChanged) || (minLip < 0.999 && prevRawRadius - dist > prevStepLength * localLip * 1.05))) {
          totalDist = prevDist + 0.85 * prevRawRadius;
          lastDist = 1e30;
          wasOverRelaxed = false;
          localLip = 1.0;
          relaxCooldown = 4;
          stepCount = stepCount + 1;
          continue;
        }`;

  const resetOverRelaxOnClip =
    stepperMode === 2
      ? ``
      : stepperMode === 1
        ? `
            wasOverRelaxed = false;`
        : `
            wasOverRelaxed = false;
            localLip = 1.0;`;

  const stepperAdvanceBlock =
    stepperMode === 2
      ? `let stepLen = max(threshold * 0.25, dist) * baseOmega;

        prevDist = totalDist;
        prevSigned = signedDist;
        hasPrev = true;
        totalDist = totalDist + stepLen;
        stepCount = stepCount + 1;`
      : stepperMode === 1
        ? `let baseStep = max(threshold * 0.25, dist);
        var activeOmega = baseOmega;
        if (totalDist < 0.60 || dist < threshold * 12.0 || relaxCooldown > 0) {
          activeOmega = min(baseOmega, 1.0);
        }
        if (relaxCooldown > 0) { relaxCooldown = relaxCooldown - 1; }
        let stepLen = baseStep * activeOmega;

        prevDist = totalDist;
        prevSigned = signedDist;
        hasPrev = true;
        wasOverRelaxed = activeOmega > 1.01;
        prevRawRadius = dist;
        prevStepLength = stepLen;
        totalDist = totalDist + stepLen;
        stepCount = stepCount + 1;`
        : `let useLipStep = minLip < 0.999 && totalDist >= 0.60 && dist >= threshold * 4.0 && relaxCooldown == 0;
        let stepRadius = select(dist, effRadius, useLipStep);
        let baseStep = max(threshold * 0.25, stepRadius);
        var activeOmega = baseOmega;
        if (totalDist < 0.60 || dist < threshold * 12.0 || relaxCooldown > 0) {
          activeOmega = min(baseOmega, 1.0);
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
        stepCount = stepCount + 1;`;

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
    uniformAccentColor: vec3<f32>,
    uniformLightMain: vec4<f32>,
    uniformLightFill: vec4<f32>,
    uniformColorOpts: vec4<f32>,
    uniformAtmosphere: vec4<f32>,
    uniformFogColor: vec3<f32>,
    uniformSkyColor: vec3<f32>,
    uniformRenderFlags: i32
  ) -> vec4<f32> {
    var resolution = uniformResolution;
    if (resolution.x <= 0.0) { resolution.x = 1.0; }
    if (resolution.y <= 0.0) { resolution.y = 1.0; }
    let jitteredUv = vUv + uniformJitter / resolution;
    let uvCoords = (jitteredUv - 0.5) * vec2<f32>(resolution.x / resolution.y, 1.0);

    let safeWs = max(1e-37, uniformWorldScale);
    let invWs0 = 1.0 / safeWs;
    let zoomScale = select(exp2(uniformLog2Zoom), invWs0 * (2.0 - safeWs * invWs0), uniformWorldScale > 1e-37);
    let maxOriginAbsTop = max(1.0, max(abs(uniformOriginHi.x), max(abs(uniformOriginHi.y), abs(uniformOriginHi.z))));
    let zeroMask = bitcast<u32>(abs(uniformZeroGuard));
    let camForward = uniformRotation * vec3<f32>(0.0, 0.0, 1.0);
    let peelDepthWorld = max(0.42, 5.0 + uniformSlicerOffset * 2.5);
    let focalLength = select(1.5, clamp(uniformParameters.x, 0.5, 3.0), uniformParameters.x > 0.1);
    let focalOctaves = log2(focalLength / 1.5);
    let isInteractiveDf64 = uniformInteracting > 0.5 && uniformPrecisionMode == 1;
    let resFocalFloor = select(720.0, 120.0, isInteractiveDf64);
    let effectiveResFocal = max(resFocalFloor, resolution.y * focalLength);
    let pixelScale = 1.0 / effectiveResFocal;
    let resOctaveBias = select(0.0, clamp(log2(effectiveResFocal / 720.0), -2.5, 0.0), isInteractiveDf64);
    let coneOctaveBase = uniformLog2Zoom + focalOctaves + resOctaveBias + 2.32192809;
    let rayDirection = uniformRotation * normalize(vec3<f32>(uvCoords, focalLength));

    var totalDist = 0.25;
    var prevDist = 0.25;
    var prevSigned = 0.0;
    var hasPrev = false;${stepperStateDecls}
    var stepCount = 0;
    var hitOrbitTrap = 0.0;
    var hitIterFloat = 1.0;
    var hitSign: f32 = 1.0;
    var lastDist = 1e30;
    var lastValidDist = 0.25;
    var lastSigned: f32 = 1.0;
    var lastOrbitTrap = 0.0;
    var bestRatio = 1e30;
    var bestDist = 0.25;
    var bestSigned: f32 = 1.0;
    var bestOrbitTrap = 0.0;
    var bestStepCount: i32 = 0;

    let clampedSettle = clamp(uniformSettleTime, 0.0, 1.0);
    let interactiveTargetSteps = clamp(uniformInteractiveSteps, 1.0, 800.0);
    let settledTargetSteps = clamp(uniformSettledSteps, 1.0, 800.0);
    let baseSteps = mix(interactiveTargetSteps, settledTargetSteps, clampedSettle);
    var maxSteps = i32(baseSteps);${df64StepCapBlock}

    let effectiveEpsilon = max(pixelScale * 0.35, mix(uniformInteractiveEpsilon, uniformSettledEpsilon, clampedSettle));
    let effectiveSettle = select(clampedSettle, 0.0, uniformInteracting > 0.5);${df64IterCapBlock}
    let baseIter = mix(uniformAdaptiveIterations, uniformAdaptiveSettledIterations, effectiveSettle);
    let itersPerOctave = getItersPerOctave(uniformType, uniformParameters.y);
    // Non-exact conservative DEs have |grad(DE)| ~ 0.25-0.36 near surfaces; track local ray
    // slope down to a safe floor while keeping exact Euclidean SDFs at 1.0.
    ${stepperPolicyBlock}
    var escapeDist = mix(50.0, 100.0, clampedSettle) * max(1.0, zoomScale);${df64MinConeBlock}

    var phase: i32 = 0;
    var hitGeomInit = false;
    var hitOnSlicePlane = false;
    var hitDeltaFrac = vec3<f32>(0.0, 0.0, 0.0);
    var normalEpsWorld: f32 = 0.0;
    var normalEpsFrac: f32 = 0.0;
    var hitNormalConeWorld: f32 = 0.0;
    var hitAoConeWorld: f32 = 0.0;
    var sliceOrigAxisFrac: f32 = 0.0;
    var sliceDirAxis: f32 = 0.0;
    var sliceNormalVec = vec3<f32>(0.0, 0.0, -1.0);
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
    let slicerInv = (uniformRenderFlags & 4) != 0;
    let slicerSign = select(1.0, -1.0, slicerInv);
    ${boundingSphereBlock}
    ${slicerRaySkipBlock}
    ${rayPrecompBlock}

    for (var loopIter: i32 = 0; loopIter < 1032; loopIter = loopIter + 1) {
      var threshold: f32 = 0.0;
      var iterFloat: f32 = hitIterFloat;
      var evalDelta = vec3<f32>(0.0, 0.0, 0.0);
      var evalCone: f32 = 0.0;

      if (phase == 0) {
        if (loopIter >= maxSteps) {
          let exhaustMult = mix(5.0, 12.0, effectiveSettle);
          if (stepCount > 0 && lastDist < 1e29 && lastValidDist >= minHitDist && lastValidDist < escapeDist && lastDist < max(0.0000005, effectiveEpsilon * lastValidDist) * exhaustMult) {
            totalDist = lastValidDist;
            hitOrbitTrap = lastOrbitTrap;
            hitIterFloat = clamp(baseIter + max(0.0, coneOctaveBase - log2(max(0.25, totalDist))) * itersPerOctave, 1.0, ${iterUpperBound});
            hitSign = select(select(1.0, -1.0, lastSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
            phase = 1;
          } else if (stepCount > 0 && bestRatio < 5.0 && bestDist >= minHitDist && bestDist < escapeDist) {
            // Closest valid angular approach fallback closes grazing silhouette holes when rays exhaust steps mid-air behind a foreground lobe.
            totalDist = bestDist;
            hitOrbitTrap = bestOrbitTrap;
            hitIterFloat = clamp(baseIter + max(0.0, coneOctaveBase - log2(max(0.25, totalDist))) * itersPerOctave, 1.0, ${iterUpperBound});
            hitSign = select(select(1.0, -1.0, bestSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
            stepCount = bestStepCount;
            phase = 1;
          } else {
            break;
          }
        }
        if (phase == 0) {
          threshold = max(0.0000005, effectiveEpsilon * totalDist);
          let coneOctaves = max(0.0, coneOctaveBase - log2(max(0.25, totalDist)));
          iterFloat = clamp(baseIter + coneOctaves * itersPerOctave, 1.0, ${iterUpperBound});
          evalCone = max(effectiveEpsilon * totalDist, df64MinConeWorld);
          evalDelta = rayDirection * (totalDist * uniformWorldScale);
        }
      }

      ${normalAoEvalPhase}

      ${slicerEvalBlock}

      if (phase == 0) {
        let signedDist = data.x;
        if ((bitcast<u32>(signedDist) & 0x7f800000u) == 0x7f800000u) { break; }
        let dist = select(abs(signedDist), signedDist, uniformSlicerEnabled > 0.5);
        if (!skippedSlicer) {
          lastDist = dist;
          lastValidDist = totalDist;
          lastSigned = signedDist;
          lastOrbitTrap = data.y;
        }

        ${stepperPreStepBlock}

        // Record closest valid post-clip angular approach strictly AFTER the step-back guard
        // and only on evaluated fractal samples so skipped empty-halfspace air never pollutes bestRatio.
        if (!skippedSlicer && totalDist >= minHitDist && dist >= 0.0) {
          let curRatio = dist / threshold;
          if (curRatio < bestRatio) {
            bestRatio = curRatio;
            bestDist = totalDist;
            bestSigned = signedDist;
            bestOrbitTrap = data.y;
            bestStepCount = stepCount;
          }
        }

        if (totalDist >= minHitDist && hasPrev && signChanged && abs(prevSigned) < max(0.2, (totalDist - prevDist) * 2.0)) {
          let tFrac = abs(prevSigned) / (abs(prevSigned) + abs(signedDist) + 1e-10);
          let crossDist = prevDist + (totalDist - prevDist) * tFrac;
          if (crossDist < minHitDist) {
            totalDist = minHitDist + 0.04;
            lastDist = 1e30;
            hasPrev = false;${resetOverRelaxOnClip}
            continue;
          }
          totalDist = crossDist;
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          hitSign = select(select(1.0, -1.0, prevSigned < 0.0), 1.0, uniformSlicerEnabled > 0.5);
          phase = 1;
          continue;
        }

        if (dist < threshold) {
          if (totalDist < minHitDist) {
            totalDist = totalDist + max(0.05, dist);
            lastDist = 1e30;
            hasPrev = false;${resetOverRelaxOnClip}
            continue;
          }
          hitOrbitTrap = data.y;
          hitIterFloat = iterFloat;
          let approachSign = select(signedDist, prevSigned, hasPrev);
          hitSign = select(select(1.0, -1.0, approachSign < 0.0), 1.0, uniformSlicerEnabled > 0.5);
          phase = 1;
          continue;
        }

        ${stepperAdvanceBlock}

        if (totalDist > escapeDist) { break; }
      } ${WGSL_NORMAL_AO_STEP_BRANCHES}
    }

    ${WGSL_LIGHTING_AND_HDR}
  }
`;
}
