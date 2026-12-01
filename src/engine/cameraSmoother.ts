/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type ThreeLimbVec3,
  type Vec3Tuple,
  computePrecisionMode,
  legacyToCamera,
  splitVec3To3Limbs,
} from '../utils/cpuFractalDE';

/**
 * Pure camera state smoother implementing coupled collinear zoom glides,
 * Chasles circular-arc orbit interpolation, cross-fractal macro backoff,
 * and `cameraJumpId`/`wallSlideId` transition guards.
 */

export const SMOOTH_EPSILON = 1.5e-4;

export interface CameraTargetInput {
  cameraPosition?: Vec3Tuple;
  focusDist?: number;
  zoom?: number;
  offset?: THREE.Vector3;
  rotation: THREE.Quaternion;
}

export interface CameraStepInput extends CameraTargetInput {
  fractalType: number;
  focalLength?: number;
  cameraJumpId?: number;
  wallSlideId?: number;
}

export interface CameraPreparedStep {
  targetCam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion;
  };
  targetFocalLength: number;
  posConverged: boolean;
  posDist: number;
  relPosDiff: number;
  logScaleDiff: number;
  rotDiff: number;
  focalConverged: boolean;
  isStillSmoothing: boolean;
}

export interface CameraAdvancedFrame {
  position: Vec3Tuple;
  focusDist: number;
  rotation: THREE.Quaternion;
  focalLength: number;
  limbs: ThreeLimbVec3;
  zoomVal: number;
  rawMode: 0 | 1;
  prevRawMode: 0 | 1;
  rawPrecisionChanged: boolean;
  precisionDemand: number;
  df64Changed: boolean;
  isDf64Now: boolean;
}

const tempForward = new THREE.Vector3();
const tempNextRot = new THREE.Quaternion();
const tempCurRotInv = new THREE.Quaternion();
const tempDeltaQ = new THREE.Quaternion();
const tempStepQ = new THREE.Quaternion();
const tempAxis = new THREE.Vector3();
const tempDp = new THREE.Vector3();
const tempDpPar = new THREE.Vector3();
const tempDpPerp = new THREE.Vector3();
const tempCross = new THREE.Vector3();
const tempPivot = new THREE.Vector3();
const tempRel = new THREE.Vector3();
const ZERO_VEC3 = new THREE.Vector3(0, 0, 0);

function normalizeQuatInto(q: THREE.Quaternion, out: THREE.Quaternion): THREE.Quaternion {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len === 0) {
    return out.set(0, 0, 0, 1);
  }
  return out.set(q.x / len, q.y / len, q.z / len, q.w / len);
}

/** Normalizes a quaternion safely, falling back to identity when zero/non-finite. */
export function normalizeQuat(q: THREE.Quaternion): THREE.Quaternion {
  return normalizeQuatInto(q, new THREE.Quaternion());
}

function resolveTargetCameraInto(
  p: CameraTargetInput,
  fallbackPos: Vec3Tuple | undefined,
  outCam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion;
  },
): {
  position: Vec3Tuple;
  focusDist: number;
  rotation: THREE.Quaternion;
} {
  normalizeQuatInto(p.rotation, outCam.rotation);
  const hasValidCanonicalPos =
    Array.isArray(p.cameraPosition) &&
    p.cameraPosition.length === 3 &&
    Number.isFinite(p.cameraPosition[0]) &&
    Number.isFinite(p.cameraPosition[1]) &&
    Number.isFinite(p.cameraPosition[2]);
  const hasValidFocusDist = typeof p.focusDist === 'number' && Number.isFinite(p.focusDist);

  if (hasValidCanonicalPos && hasValidFocusDist) {
    outCam.position[0] = p.cameraPosition![0];
    outCam.position[1] = p.cameraPosition![1];
    outCam.position[2] = p.cameraPosition![2];
    outCam.focusDist = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, p.focusDist!));
    return outCam;
  }
  const safeOffset =
    p.offset &&
    Number.isFinite(p.offset.x) &&
    Number.isFinite(p.offset.y) &&
    Number.isFinite(p.offset.z)
      ? p.offset
      : ZERO_VEC3;
  const safeZoom =
    typeof p.zoom === 'number' && Number.isFinite(p.zoom) && p.zoom > 0 ? p.zoom : 1.0;
  const legacyCam = legacyToCamera({
    zoom: safeZoom,
    offset: safeOffset,
    rotation: outCam.rotation,
  });
  if (
    fallbackPos &&
    Array.isArray(p.cameraPosition) &&
    Number.isFinite(fallbackPos[0]) &&
    Number.isFinite(fallbackPos[1]) &&
    Number.isFinite(fallbackPos[2])
  ) {
    outCam.position[0] = fallbackPos[0];
    outCam.position[1] = fallbackPos[1];
    outCam.position[2] = fallbackPos[2];
    outCam.focusDist = hasValidFocusDist
      ? Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, p.focusDist!))
      : legacyCam.focusDist;
    return outCam;
  }
  outCam.position[0] = legacyCam.position[0];
  outCam.position[1] = legacyCam.position[1];
  outCam.position[2] = legacyCam.position[2];
  outCam.focusDist = legacyCam.focusDist;
  return outCam;
}

/**
 * Resolves canonical `CameraState64` fields from either canonical `(cameraPosition, focusDist)`
 * or legacy `(zoom, offset)` props, sanitizing non-finite values without losing valid fallback positions.
 */
export function resolveTargetCamera(
  p: CameraTargetInput,
  fallbackPos?: Vec3Tuple,
): {
  position: Vec3Tuple;
  focusDist: number;
  rotation: THREE.Quaternion;
} {
  return resolveTargetCameraInto(p, fallbackPos, {
    position: [0, 0, 0],
    focusDist: 1,
    rotation: new THREE.Quaternion(),
  });
}

function resolveSafeFocalLength(focalLength: unknown): number {
  return typeof focalLength === 'number' && Number.isFinite(focalLength) && focalLength > 0.1
    ? focalLength
    : 1.5;
}

function computePosUlpFloor(curPos: Vec3Tuple, targetPos: readonly [number, number, number]): number {
  return (
    Math.max(
      1.0,
      Math.abs(curPos[0]),
      Math.abs(curPos[1]),
      Math.abs(curPos[2]),
      Math.abs(targetPos[0]),
      Math.abs(targetPos[1]),
      Math.abs(targetPos[2]),
    ) * 1e-14
  );
}

export class CameraSmoother {
  readonly smoothedPosition: Vec3Tuple;
  smoothedFocusDist: number;
  readonly smoothedRotation: THREE.Quaternion;
  smoothedFocalLength: number;
  precisionMode: 0 | 1;
  lastReportedDf64: boolean;
  lastRenderedFractalType: number;
  lastHandledJumpId: number;
  lastHandledWallSlideId: number;
  disableArcUntilConverged = false;
  isStillSmoothing = false;

  private readonly targetCamScratch = {
    position: [0, 0, 0] as Vec3Tuple,
    focusDist: 1,
    rotation: new THREE.Quaternion(),
  };
  private readonly preparedScratch: CameraPreparedStep;
  private readonly advancedFrameScratch: CameraAdvancedFrame;
  private readonly lastLimbPos: Vec3Tuple = [Number.NaN, Number.NaN, Number.NaN];
  private cachedLimbs: ThreeLimbVec3 | null = null;

  constructor(initial: CameraStepInput) {
    const cam = resolveTargetCamera(initial);
    this.smoothedPosition = [...cam.position];
    this.smoothedFocusDist = cam.focusDist;
    this.smoothedRotation = cam.rotation.clone();
    this.smoothedFocalLength = resolveSafeFocalLength(initial.focalLength);
    this.precisionMode = computePrecisionMode(
      this.smoothedPosition,
      5.0 / this.smoothedFocusDist,
      0,
    );
    this.lastReportedDf64 = this.precisionMode === 1;
    this.lastRenderedFractalType = initial.fractalType;
    this.lastHandledJumpId = initial.cameraJumpId ?? 0;
    this.lastHandledWallSlideId = initial.wallSlideId ?? 0;

    this.preparedScratch = {
      targetCam: this.targetCamScratch,
      targetFocalLength: this.smoothedFocalLength,
      posConverged: true,
      posDist: 0,
      relPosDiff: 0,
      logScaleDiff: 0,
      rotDiff: 0,
      focalConverged: true,
      isStillSmoothing: false,
    };
    const initLimbs = splitVec3To3Limbs(this.smoothedPosition);
    this.lastLimbPos[0] = this.smoothedPosition[0];
    this.lastLimbPos[1] = this.smoothedPosition[1];
    this.lastLimbPos[2] = this.smoothedPosition[2];
    this.cachedLimbs = initLimbs;
    this.advancedFrameScratch = {
      position: this.smoothedPosition,
      focusDist: this.smoothedFocusDist,
      rotation: this.smoothedRotation,
      focalLength: this.smoothedFocalLength,
      limbs: initLimbs,
      zoomVal: 5.0 / Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist),
      rawMode: this.precisionMode,
      prevRawMode: this.precisionMode,
      rawPrecisionChanged: false,
      precisionDemand: 1,
      df64Changed: false,
      isDf64Now: this.precisionMode === 1,
    };
  }

  /**
   * Evaluates target deltas, cross-fractal macro backoff, and `cameraJumpId` deep-pocket
   * approach BEFORE computing frame dt so direct-vs-settled branching matches current convergence.
   */
  prepareFrame(input: CameraStepInput): CameraPreparedStep {
    const targetCam = resolveTargetCameraInto(input, this.smoothedPosition, this.targetCamScratch);

    if (this.lastRenderedFractalType !== input.fractalType) {
      this.lastRenderedFractalType = input.fractalType;
      const curSafeFocus = Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist);
      if (
        this.smoothedFocusDist < 0.25 ||
        Math.abs(Math.log(curSafeFocus / targetCam.focusDist)) > 1.2
      ) {
        const approachDist = Math.min(MAX_FOCUS_DIST, targetCam.focusDist * 1.35);
        tempForward.set(0, 0, 1).applyQuaternion(targetCam.rotation);
        const backoff = approachDist - targetCam.focusDist;
        this.smoothedFocusDist = approachDist;
        this.smoothedPosition[0] = targetCam.position[0] - tempForward.x * backoff;
        this.smoothedPosition[1] = targetCam.position[1] - tempForward.y * backoff;
        this.smoothedPosition[2] = targetCam.position[2] - tempForward.z * backoff;
        this.precisionMode = computePrecisionMode(
          this.smoothedPosition,
          5.0 / approachDist,
          0,
        );
      }
    }

    const curPos = this.smoothedPosition;
    let curFocusDist = Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist);
    const targetFocusDist = targetCam.focusDist;
    let refScale = Math.max(1e-30, Math.min(curFocusDist, targetFocusDist));
    let posDist = Math.hypot(
      targetCam.position[0] - curPos[0],
      targetCam.position[1] - curPos[1],
      targetCam.position[2] - curPos[2],
    );
    let relPosDiff = posDist / refScale;
    let logScaleDiff = Math.abs(Math.log(curFocusDist / targetFocusDist));
    const rotDiff = this.smoothedRotation.angleTo(targetCam.rotation);

    let posUlpFloor = computePosUlpFloor(curPos, targetCam.position);
    let posConverged = posDist <= Math.max(refScale * SMOOTH_EPSILON, posUlpFloor);

    const jumpId = input.cameraJumpId ?? 0;
    if (jumpId !== this.lastHandledJumpId) {
      this.lastHandledJumpId = jumpId;
      if (relPosDiff > 50 && curFocusDist < 0.05 && curFocusDist < targetFocusDist * 5) {
        const approachMult = targetFocusDist >= 0.5 ? 1.35 : 10;
        const approachDist = Math.min(MAX_FOCUS_DIST, targetFocusDist * approachMult);
        tempForward.set(0, 0, 1).applyQuaternion(targetCam.rotation);
        const backoff = approachDist - targetFocusDist;
        this.smoothedFocusDist = approachDist;
        curPos[0] = targetCam.position[0] - tempForward.x * backoff;
        curPos[1] = targetCam.position[1] - tempForward.y * backoff;
        curPos[2] = targetCam.position[2] - tempForward.z * backoff;
        this.precisionMode = computePrecisionMode(curPos, 5.0 / approachDist, 0);
        curFocusDist = Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist);
        refScale = Math.max(1e-30, Math.min(curFocusDist, targetFocusDist));
        posDist = Math.hypot(
          targetCam.position[0] - curPos[0],
          targetCam.position[1] - curPos[1],
          targetCam.position[2] - curPos[2],
        );
        relPosDiff = posDist / refScale;
        logScaleDiff = Math.abs(Math.log(curFocusDist / targetFocusDist));
        posUlpFloor = computePosUlpFloor(curPos, targetCam.position);
        posConverged = posDist <= Math.max(refScale * SMOOTH_EPSILON, posUlpFloor);
      }
    }

    const targetFocalLength = resolveSafeFocalLength(input.focalLength);
    const focalDiff = Math.abs(targetFocalLength - this.smoothedFocalLength);
    const focalConverged = focalDiff <= 1e-4;

    const isStillSmoothing =
      !posConverged ||
      logScaleDiff > SMOOTH_EPSILON ||
      rotDiff > SMOOTH_EPSILON ||
      !focalConverged;
    this.isStillSmoothing = isStillSmoothing;

    const prep = this.preparedScratch;
    prep.targetCam = targetCam;
    prep.targetFocalLength = targetFocalLength;
    prep.posConverged = posConverged;
    prep.posDist = posDist;
    prep.relPosDiff = relPosDiff;
    prep.logScaleDiff = logScaleDiff;
    prep.rotDiff = rotDiff;
    prep.focalConverged = focalConverged;
    prep.isStillSmoothing = isStillSmoothing;
    return prep;
  }

  /**
   * Advances smoothed camera pose using `rawDelta` (Chasles circular-arc orbit + coupled
   * collinear zoom glide) and returns updated 3-limb origin and precision regime flags.
   */
  advanceFrame(
    prepared: CameraPreparedStep,
    input: { isInteracting: boolean; interactionType: number; wallSlideId?: number },
    rawDelta: number,
  ): CameraAdvancedFrame {
    const {
      targetCam,
      targetFocalLength,
      posConverged,
      posDist,
      relPosDiff,
      logScaleDiff,
      rotDiff,
      focalConverged,
    } = prepared;
    const curPos = this.smoothedPosition;
    const curFocusDist = Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist);
    const targetFocusDist = targetCam.focusDist;

    const lerpFactor =
      input.isInteracting && (input.interactionType === 1 || input.interactionType === 2)
        ? 1.0 - Math.exp(-22 * rawDelta)
        : 1.0 - Math.exp(-12 * rawDelta);

    this.smoothedFocalLength = focalConverged
      ? targetFocalLength
      : THREE.MathUtils.lerp(this.smoothedFocalLength, targetFocalLength, lerpFactor);

    const zoomLerpFactor =
      logScaleDiff > 8.0 || relPosDiff > 3000 ? 1.0 - Math.exp(-28 * rawDelta) : lerpFactor;

    const nextFocusDist =
      logScaleDiff <= SMOOTH_EPSILON
        ? targetFocusDist
        : Math.exp(
            THREE.MathUtils.lerp(Math.log(curFocusDist), Math.log(targetFocusDist), zoomLerpFactor),
          );

    let posAlpha = zoomLerpFactor;
    const focusSpan = targetFocusDist - curFocusDist;
    if (logScaleDiff > SMOOTH_EPSILON && Math.abs(focusSpan) > 1e-30) {
      posAlpha = Math.max(0, Math.min(1, (nextFocusDist - curFocusDist) / focusSpan));
    }

    if (rotDiff <= SMOOTH_EPSILON) {
      tempNextRot.copy(targetCam.rotation);
    } else {
      tempNextRot.copy(this.smoothedRotation).slerp(targetCam.rotation, lerpFactor).normalize();
    }

    const wallSlideId = input.wallSlideId ?? 0;
    if (wallSlideId !== this.lastHandledWallSlideId) {
      this.lastHandledWallSlideId = wallSlideId;
      this.disableArcUntilConverged = true;
    }

    if (posConverged && rotDiff <= SMOOTH_EPSILON) {
      this.disableArcUntilConverged = false;
    }

    if (posConverged) {
      curPos[0] = targetCam.position[0];
      curPos[1] = targetCam.position[1];
      curPos[2] = targetCam.position[2];
    } else {
      let usedArc = false;
      if (
        !this.disableArcUntilConverged &&
        logScaleDiff <= SMOOTH_EPSILON &&
        rotDiff > 1e-4 &&
        rotDiff < 3.05
      ) {
        tempCurRotInv.copy(this.smoothedRotation).invert();
        tempDeltaQ.copy(targetCam.rotation).multiply(tempCurRotInv).normalize();
        if (tempDeltaQ.w < 0) {
          tempDeltaQ.set(-tempDeltaQ.x, -tempDeltaQ.y, -tempDeltaQ.z, -tempDeltaQ.w);
        }
        const sinHalf = Math.hypot(tempDeltaQ.x, tempDeltaQ.y, tempDeltaQ.z);
        const halfAngle = Math.atan2(sinHalf, tempDeltaQ.w);
        if (sinHalf > 1e-6 && halfAngle > 5e-5) {
          tempAxis.set(tempDeltaQ.x / sinHalf, tempDeltaQ.y / sinHalf, tempDeltaQ.z / sinHalf);
          tempDp.set(
            targetCam.position[0] - curPos[0],
            targetCam.position[1] - curPos[1],
            targetCam.position[2] - curPos[2],
          );
          const parScalar = tempDp.dot(tempAxis);
          tempDpPar.copy(tempAxis).multiplyScalar(parScalar);
          tempDpPerp.copy(tempDp).sub(tempDpPar);
          const halfCot = 0.5 / Math.tan(halfAngle);
          tempCross.crossVectors(tempAxis, tempDpPerp).multiplyScalar(halfCot);
          tempPivot
            .set(
              0.5 * (curPos[0] + targetCam.position[0]),
              0.5 * (curPos[1] + targetCam.position[1]),
              0.5 * (curPos[2] + targetCam.position[2]),
            )
            .add(tempCross);
          const pivotDist = Math.hypot(
            tempPivot.x - curPos[0],
            tempPivot.y - curPos[1],
            tempPivot.z - curPos[2],
          );
          const isPureOrbital =
            Math.abs(parScalar) <= 0.02 * Math.max(1e-30, posDist) && rotDiff > 1e-3;
          const maxPivotDist =
            (isPureOrbital ? 200.0 : 12.0) * Math.max(curFocusDist, posDist);
          if (Number.isFinite(pivotDist) && pivotDist <= maxPivotDist) {
            tempStepQ.copy(tempNextRot).multiply(tempCurRotInv).normalize();
            tempRel
              .set(curPos[0] - tempPivot.x, curPos[1] - tempPivot.y, curPos[2] - tempPivot.z)
              .applyQuaternion(tempStepQ);
            const nextX = tempPivot.x + tempRel.x + tempDpPar.x * posAlpha;
            const nextY = tempPivot.y + tempRel.y + tempDpPar.y * posAlpha;
            const nextZ = tempPivot.z + tempRel.z + tempDpPar.z * posAlpha;
            if (Number.isFinite(nextX) && Number.isFinite(nextY) && Number.isFinite(nextZ)) {
              usedArc = true;
              if (
                lerpFactor > 0 &&
                nextX === curPos[0] &&
                nextY === curPos[1] &&
                nextZ === curPos[2]
              ) {
                curPos[0] = targetCam.position[0];
                curPos[1] = targetCam.position[1];
                curPos[2] = targetCam.position[2];
              } else {
                curPos[0] = nextX;
                curPos[1] = nextY;
                curPos[2] = nextZ;
              }
            }
          }
        }
      }
      if (!usedArc) {
        const nextX = curPos[0] + (targetCam.position[0] - curPos[0]) * posAlpha;
        const nextY = curPos[1] + (targetCam.position[1] - curPos[1]) * posAlpha;
        const nextZ = curPos[2] + (targetCam.position[2] - curPos[2]) * posAlpha;
        if (
          posAlpha > 0 &&
          nextX === curPos[0] &&
          nextY === curPos[1] &&
          nextZ === curPos[2]
        ) {
          curPos[0] = targetCam.position[0];
          curPos[1] = targetCam.position[1];
          curPos[2] = targetCam.position[2];
        } else {
          curPos[0] = nextX;
          curPos[1] = nextY;
          curPos[2] = nextZ;
        }
      }
    }

    this.smoothedFocusDist = nextFocusDist;
    this.smoothedRotation.copy(tempNextRot);

    const effectiveFocusDist = Math.max(MIN_FOCUS_DIST, this.smoothedFocusDist);
    const zoomVal = 5.0 / effectiveFocusDist;
    let limbs = this.cachedLimbs;
    if (
      !limbs ||
      curPos[0] !== this.lastLimbPos[0] ||
      curPos[1] !== this.lastLimbPos[1] ||
      curPos[2] !== this.lastLimbPos[2]
    ) {
      limbs = splitVec3To3Limbs(curPos);
      this.lastLimbPos[0] = curPos[0];
      this.lastLimbPos[1] = curPos[1];
      this.lastLimbPos[2] = curPos[2];
      this.cachedLimbs = limbs;
    }

    const prevRawMode = this.precisionMode;
    const rawMode = computePrecisionMode(curPos, zoomVal, prevRawMode);
    this.precisionMode = rawMode;
    const rawPrecisionChanged = rawMode !== prevRawMode;
    const isDf64Now = rawMode === 1;
    const df64Changed = isDf64Now !== this.lastReportedDf64;
    if (df64Changed) {
      this.lastReportedDf64 = isDf64Now;
    }

    const maxAbsOrigin = Math.max(
      Math.abs(curPos[0]),
      Math.abs(curPos[1]),
      Math.abs(curPos[2]),
    );
    const precisionDemand = zoomVal * Math.max(1.0, maxAbsOrigin);

    const out = this.advancedFrameScratch;
    out.position = curPos;
    out.focusDist = effectiveFocusDist;
    out.rotation = this.smoothedRotation;
    out.focalLength = this.smoothedFocalLength;
    out.limbs = limbs;
    out.zoomVal = zoomVal;
    out.rawMode = rawMode;
    out.prevRawMode = prevRawMode;
    out.rawPrecisionChanged = rawPrecisionChanged;
    out.precisionDemand = precisionDemand;
    out.df64Changed = df64Changed;
    out.isDf64Now = isDf64Now;
    return out;
  }
}
