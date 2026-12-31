/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { WGSL_SLICER_HIT_PLANE_CHECK } from './slicer.ts';

/**
 * Deduplicated 1-tap Interleaved Gradient Noise (IGN) ambient-occlusion radius helper,
 * shared between the `phase == 6` analytic slicer cut-face shortcut and `phase == 4` tetrahedral normals.
 */
export const WGSL_IGN_AO_HELPER = `
  fn computeIgnAoRadius(pixelCoord: vec2<f32>, sampleIndex: i32, aoScale: f32) -> f32 {
    let ign = fract(52.9829189 * fract(dot(pixelCoord, vec2<f32>(0.06711056, 0.00583715)) + f32(sampleIndex) * 0.61803398875));
    return (0.015 + 0.060 * clamp(0.15 + 0.85 * ign, 0.05, 1.0)) * aoScale;
  }
`;

const WGSL_AO_TRANSITION = `if ((uniformRenderFlags & 1) != 0) {
          if (isInteractiveDf64) {
            let isCutFace = phase == 6 || (hitOnSlicePlane && abs(dot(hitNormal, sliceNormalVec)) > 0.995);
            let trapClamped = clamp(hitOrbitTrap, 0.0, 1.0);
            distAO = select(mix(0.74, 0.96, trapClamped), mix(0.92, 1.0, trapClamped), isCutFace);
            break;
          }
          aoDistScale = max(0.05, totalDist / 5.0);
          let useIgnAo = uniformInteracting < 0.5 && clampedSettle > 0.01;
          hrWorld = select(0.045 * aoDistScale, computeIgnAoRadius(vUv * resolution, uniformSampleIndex, aoDistScale), useIgnAo);
          phase = 5;
        } else {
          break;
        }`;

/**
 * Generates the `phase > 0` sample-point selector for analytic cut-face (`phase == 6`),
 * symmetric 4-tap tetrahedral normals (`1..4`), and 1-tap AO (`phase == 5`).
 */
export function buildNormalAoEvalPhase(epsFloorBlock: string): string {
  return `if (phase > 0) {
        if (!hitGeomInit) {
          hitGeomInit = true;
          hitDeltaFrac = rayDirection * (totalDist * uniformWorldScale);
          let hitThreshold = max(0.0000005, effectiveEpsilon * totalDist);
          let hitConeWorld = effectiveEpsilon * totalDist;
          let normalConeMult = select(0.25, 1.0, isInteractiveDf64);
          hitNormalConeWorld = max(hitConeWorld * normalConeMult, df64MinConeWorld);
          hitAoConeWorld = max(hitConeWorld * 0.5, df64MinConeWorld);
          let pixelFootprint = pixelScale * totalDist;
          let f32FloorFrac = 4.0 * maxOriginAbsTop * 1.1920929e-7;
          ${epsFloorBlock}
          let epsFloorWorld = epsFloorFrac * zoomScale;
          normalEpsWorld = max(max(hitThreshold * 2.5, pixelFootprint * 0.75), epsFloorWorld);
          normalEpsFrac = normalEpsWorld * uniformWorldScale;
          ${WGSL_SLICER_HIT_PLANE_CHECK}
        }
        iterFloat = hitIterFloat;
        if (phase == 6) {
          evalDelta = hitDeltaFrac;
          evalCone = hitNormalConeWorld;
        } else if (phase == 1) {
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
      }`;
}

/**
 * WGSL state-machine branches (`phase == 6, 1, 2, 3, 4, 5`) computing cut-face,
 * 4-tap tetrahedral normals, and hit-polarity 1-tap AO (deterministic midpoint
 * radius while interacting in f32, orbit-trap cavity proxy while interacting in
 * DF64 to skip the extra DE tap, IGN jittered radius while settling).
 */
export const WGSL_NORMAL_AO_STEP_BRANCHES = `else if (phase == 6) {
        if (data.x < -normalEpsWorld * 2.0) {
          hitNormal = select(sliceNormalVec, -sliceNormalVec, dot(sliceNormalVec, rayDirection) > 0.0);
          ${WGSL_AO_TRANSITION}
        } else {
          phase = 1;
        }
      } else if (phase == 1) {
        hitNormal = k1 * data.x;
        phase = 2;
      } else if (phase == 2) {
        hitNormal = hitNormal + k2 * data.x;
        phase = 3;
      } else if (phase == 3) {
        hitNormal = hitNormal + k3 * data.x;
        phase = 4;
      } else if (phase == 4) {
        let rawNormal = hitNormal + k4 * data.x;
        let rawNorm2 = dot(rawNormal, rawNormal);
        let safeRaw = select(-rayDirection, rawNormal, rawNorm2 > 1e-24 && (bitcast<u32>(rawNorm2) & 0x7f800000u) < 0x7f800000u);
        let unitNormal = normalize(safeRaw);
        hitNormal = select(unitNormal, -unitNormal, dot(unitNormal, rayDirection) > 0.0);

        ${WGSL_AO_TRANSITION}
      } else {
        let ddWorld = max(0.0, data.x * hitSign);
        let occ = max(0.0, hrWorld - ddWorld) * 1.8;
        let targetAO = clamp(1.0 - 2.5 * (occ / aoDistScale), 0.0, 1.0);
        distAO = targetAO;
        break;
      }`;

/**
 * Single-pass linear HDR surface lighting, orbit-trap palette blending, and
 * scale-invariant deep-zoom fog emission.
 */
export const WGSL_LIGHTING_AND_HDR = `if (phase > 0) {
      let normal = hitNormal;
      let stepAO = mix(0.15, 1.0, exp(-f32(stepCount) * 0.012));
      let ambientOcclusion = distAO * stepAO;
      let aoEnabled = (uniformRenderFlags & 1) != 0;
      let effectiveAO = select(1.0, max(0.0, mix(1.0, ambientOcclusion, clamp(uniformAtmosphere.w, 0.0, 2.0))), aoEnabled);

      let lightRaw = uniformLightMain.xyz;
      let lightLen2 = dot(lightRaw, lightRaw);
      let safeLightLocal = normalize(select(vec3<f32>(0.48507125, 0.72760688, -0.48507125), lightRaw, lightLen2 > 1e-12));
      let mainLightDir = uniformRotation * safeLightLocal;
      let mainDiffuse = max(0.0, dot(normal, mainLightDir));
      let fillLightDir = uniformRotation * normalize(vec3<f32>(-0.6, -0.2, -0.5));
      let fillDiffuse = max(0.0, dot(normal, fillLightDir));
      let diffuse = mainDiffuse * uniformLightMain.w + fillDiffuse * uniformLightFill.x + uniformLightFill.y;

      let halfRaw = mainLightDir - rayDirection;
      let halfLen2 = dot(halfRaw, halfRaw);
      let halfVector = normalize(select(-rayDirection, halfRaw, halfLen2 > 1e-12));
      let ndh = max(0.0, dot(normal, halfVector));
      let specular = select(0.0, pow(ndh, max(1.0, uniformLightFill.z)), ndh > 1e-6) * uniformLightFill.w;
      let rimBase = clamp(1.0 - max(0.0, dot(normal, -rayDirection)), 0.0, 1.0);
      let rim2 = rimBase * rimBase;
      let rim = rim2 * rim2;

      var baseColor = uniformBaseColor;
      var accentColor = uniformAccentColor;
      let colorFactor = clamp(hitOrbitTrap + uniformColorOpts.w, 0.0, 1.0);
      let boostedFactor = smoothstep(0.0, 1.0, colorFactor);
      baseColor = mix(baseColor, accentColor, boostedFactor);

      let pApprox = uniformOriginHi + hitDeltaFrac;
      let variation = 0.5 + 0.5 * cos(pApprox * 1.25);
      baseColor = mix(baseColor, variation, uniformColorOpts.z);

      let rawColor = (baseColor * diffuse + vec3<f32>(specular) + vec3<f32>(rim * uniformColorOpts.y)) * effectiveAO;
      let finalColor = clamp(rawColor * uniformColorOpts.x, vec3<f32>(0.0), vec3<f32>(4.0));

      if ((uniformRenderFlags & 2) != 0) {
        let fogDist = totalDist / max(1.0, exp2(min(120.0, uniformLog2Zoom * uniformAtmosphere.z)));
        let fogFactor = exp(-max(0.0, fogDist - uniformAtmosphere.y) * uniformAtmosphere.x);
        return vec4<f32>(mix(uniformFogColor, finalColor, fogFactor), 1.0);
      }
      return vec4<f32>(finalColor, 1.0);
    }

    return vec4<f32>(uniformSkyColor, 1.0);`;
