/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import type { ShaderRegime } from '../fractals/types.ts';

/**
 * Generates the world-axis slicer origin setup (`sMask`, `dirAxis`, `origAxisFrac`)
 * tailored to either fast `f32` or deep-zoom `df64` precision.
 */
export function buildSlicerOriginBlock(regime: ShaderRegime): string {
  const sMaskExpr = `let sMask = select(select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 0.0), uniformSlicerAxis == 1), vec3<f32>(1.0, 0.0, 0.0), uniformSlicerAxis == 0);
      let dirAxis = select(select(rayDirection.z, rayDirection.y, uniformSlicerAxis == 1), rayDirection.x, uniformSlicerAxis == 0);
      let origHiAxis = select(select(uniformOriginHi.z, uniformOriginHi.y, uniformSlicerAxis == 1), uniformOriginHi.x, uniformSlicerAxis == 0);
      let origLoAxis = select(select(uniformOriginLo.z, uniformOriginLo.y, uniformSlicerAxis == 1), uniformOriginLo.x, uniformSlicerAxis == 0);`;
  if (regime === 'f32') {
    return `${sMaskExpr}
      let origAxisFrac = dfBarrier(origHiAxis - uniformSlicerOffset, zeroMask) + origLoAxis;`;
  }
  return `${sMaskExpr}
      let origSubAxis = select(select(uniformOriginSub.z, uniformOriginSub.y, uniformSlicerAxis == 1), uniformOriginSub.x, uniformSlicerAxis == 0);
      let oAxisDf = dfAddF32(dfSubF32(vec2<f32>(origHiAxis, origLoAxis), uniformSlicerOffset, zeroMask), origSubAxis, zeroMask);
      let origAxisFrac = dfBarrier(oAxisDf.x + oAxisDf.y, zeroMask);`;
}

/**
 * Generates the initial slicer ray-skip block handling both camera-aligned View Peel
 * (`uniformSlicerAxis == 3`) and World X/Y/Z cutting planes (`0..2`).
 */
export function buildSlicerRaySkipBlock(regime: ShaderRegime): string {
  const slicerOriginBlock = buildSlicerOriginBlock(regime);
  return `if (uniformSlicerEnabled > 0.5) {
      if (uniformSlicerAxis == 3) {
        sliceNormalVec = -camForward * slicerSign;
        if (!slicerInv) {
          let dirFwd = dot(rayDirection, camForward);
          if (dirFwd > 1e-6) {
            let tPlane = peelDepthWorld / dirFwd;
            if (tPlane > escapeDist) {
              return vec4<f32>(uniformSkyColor, 1.0);
            }
            let safeGap = max(0.0005, (2.0 * effectiveEpsilon * tPlane) / max(0.05, dirFwd));
            let safeT = tPlane - safeGap;
            if (safeT > totalDist) {
              totalDist = safeT;
              prevDist = safeT;
              lastValidDist = safeT;
            }
          }
        }
      } else {
        ${slicerOriginBlock}
        let signedOrigAxisFrac = origAxisFrac * slicerSign;
        let signedDirAxis = dirAxis * slicerSign;
        sliceOrigAxisFrac = signedOrigAxisFrac;
        sliceDirAxis = signedDirAxis;
        sliceNormalVec = -sMask * slicerSign;
        let startPlaneFrac = signedOrigAxisFrac + signedDirAxis * (totalDist * uniformWorldScale);
        if (startPlaneFrac < 0.0) {
          if (signedDirAxis <= 1e-12) {
            return vec4<f32>(uniformSkyColor, 1.0);
          }
          let tPlane = (-signedOrigAxisFrac * zoomScale) / signedDirAxis;
          if (tPlane > escapeDist) {
            return vec4<f32>(uniformSkyColor, 1.0);
          }
          let safeGap = max(0.0005, (2.0 * effectiveEpsilon * tPlane) / max(0.05, signedDirAxis));
          let safeT = tPlane - safeGap;
          if (safeT > totalDist) {
            totalDist = safeT;
            prevDist = safeT;
            lastValidDist = safeT;
          }
        }
      }
    }`;
}

/**
 * WGSL check transitioning hits lying directly on the slicer / View Peel plane into
 * `phase = 6` for the analytic cut-face normal shortcut.
 */
export const WGSL_SLICER_HIT_PLANE_CHECK = `if (uniformSlicerEnabled > 0.5) {
            let hitPlaneWorld = select(
              (sliceOrigAxisFrac + sliceDirAxis * (totalDist * uniformWorldScale)) * zoomScale,
              (dot(hitDeltaFrac, camForward) * zoomScale - peelDepthWorld) * slicerSign,
              isViewPeel
            );
            if (abs(hitPlaneWorld) <= max(hitThreshold * 4.0, normalEpsWorld * 0.75)) {
              hitOnSlicePlane = true;
              phase = 6;
            }
          }`;

/**
 * Generates the per-sample DE evaluation block with View Peel and World X/Y/Z
 * empty-halfspace skip and post-DE CSG intersection.
 */
export function buildSlicerEvalBlock(fractalDataRayFnName: string): string {
  return `var data = vec2<f32>(10.0, 0.0);
      var planeWorld: f32 = 0.0;
      var skippedSlicer = false;
      if (uniformSlicerEnabled > 0.5 && phase != 6) {
        planeWorld = select(
          (sliceOrigAxisFrac + sliceDirAxis * (totalDist * uniformWorldScale)) * zoomScale,
          (dot(evalDelta, camForward) * zoomScale - peelDepthWorld) * slicerSign,
          isViewPeel
        );
      }
      if (isViewPeel && phase == 0 && -planeWorld > threshold * 2.0) {
        data = vec2<f32>(-planeWorld, 0.0);
        skippedSlicer = true;
      } else if (uniformSlicerEnabled > 0.5 && !isViewPeel && phase == 0 && -planeWorld > threshold * 4.0) {
        data = vec2<f32>(max(threshold * 1.5, -planeWorld - threshold * 1.5), 0.0);
        skippedSlicer = true;
      } else {
        data = ${fractalDataRayFnName}(
          uniformOriginHi,
          uniformOriginLo,
          uniformOriginSub,
          evalDelta,
          uniformType,
          uniformParameters,
          iterFloat,
          evalCone,
          effectiveSettle,
          select(select(uniformSlicerEnabled, 0.0, uniformSlicerAxis == 3), 0.0, phase == 6) * slicerSign,
          uniformSlicerOffset,
          uniformSlicerAxis,
          uniformLog2Zoom,
          zeroMask,
          uniformPrecisionMode,
          zoomScale,
          rayKVal,
          preA,
          preB,
          preC,
          preD
        );
        if (isViewPeel && phase != 6) {
          data.x = max(data.x, -planeWorld);
        }
      }`;
}

/** World-axis CSG post-DE clipping snippet for `getFractalDataF32*`. */
export const WGSL_SLICER_CSG_F32 = `if (abs(slicerEnabled) > 0.5) {
      let sSign = select(-1.0, 1.0, slicerEnabled > 0.0);
      let axisCoord = select(select(pt.z, pt.y, slicerAxis == 1), pt.x, slicerAxis == 0);
      let planeWorld = (axisCoord - slicerOffset) * zoomScale * sSign;
      data.x = max(data.x, -planeWorld);
    }`;

/** World-axis CSG post-DE clipping snippet for `getFractalDataDf64*`. */
export const WGSL_SLICER_CSG_DF64 = `if (abs(slicerEnabled) > 0.5) {
      let sSign = select(-1.0, 1.0, slicerEnabled > 0.0);
      let axisCoord = vec2<f32>(
        select(select(ptDf.hi.z, ptDf.hi.y, slicerAxis == 1), ptDf.hi.x, slicerAxis == 0),
        select(select(ptDf.lo.z, ptDf.lo.y, slicerAxis == 1), ptDf.lo.x, slicerAxis == 0)
      );
      let planeFrac = dfSubF32(axisCoord, slicerOffset, zeroMask);
      let planeWorld = (planeFrac.x + planeFrac.y) * zoomScale * sSign;
      data.x = max(data.x, -planeWorld);
    }`;

/** 1-axis world CSG post-DE clipping snippet for triple-float (`tf`) fractals without full 3-axis `makePointDf`. */
export const WGSL_SLICER_CSG_TF_1AXIS = `if (abs(slicerEnabled) > 0.5) {
      let sSign = select(-1.0, 1.0, slicerEnabled > 0.0);
      let oHiA = select(select(originHi.z, originHi.y, slicerAxis == 1), originHi.x, slicerAxis == 0);
      let oLoA = select(select(originLo.z, originLo.y, slicerAxis == 1), originLo.x, slicerAxis == 0);
      let oSubA = select(select(originSub.z, originSub.y, slicerAxis == 1), originSub.x, slicerAxis == 0);
      let dFracA = select(select(deltaFrac.z, deltaFrac.y, slicerAxis == 1), deltaFrac.x, slicerAxis == 0);
      let hiMinusOff = dfSubF32(vec2<f32>(oHiA, oLoA), slicerOffset, zeroMask);
      let planeFrac = dfAddF32(dfAddF32(hiMinusOff, oSubA, zeroMask), dFracA, zeroMask);
      let planeWorld = (planeFrac.x + planeFrac.y) * zoomScale * sSign;
      data.x = max(data.x, -planeWorld);
    }`;
