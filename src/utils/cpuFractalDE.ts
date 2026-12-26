/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Compatibility barrel re-exporting all pure CPU DE, precision, camera state,
 * slicer, raymarch, clearance, orbit, and navigation symbols.
 */

export {
  PRECISION_CUSHION_RATIO,
  PRECISION_HYSTERESIS_HIGH,
  PRECISION_HYSTERESIS_LOW,
  applyPrecisionZoomCushion,
  computePrecisionMode,
  getPrecisionMinFocusDist,
  splitFloat64To3Limbs,
  splitVec3To3Limbs,
} from '../math/precision';

export {
  CROSS_RAY_OFFSETS,
  INSPECT_FOCAL_LENGTH,
  MAX_FOCUS_DIST,
  MAX_ZOOM,
  MIN_FOCUS_DIST,
  MIN_ZOOM,
  type CameraBasis,
  type CameraState64,
  type CameraUpdateInput,
  type DiveTargetResult,
  type FitEscapeResult,
  type FlyStepOptions,
  type FlyStepResult,
  type FractalProbeParams,
  type LegacyCameraView,
  type OrbitSessionResult,
  type ProbeRayOptions,
  type RayProbeResult,
  type SlicerProbeConfig,
  type SlicerViewPlane,
  type StepInsideOptions,
  type StepInsideResult,
  type SyncedCameraView,
  type ThreeLimbVec3,
  type Vec3Tuple,
  applyCameraUpdate,
  cameraToLegacy,
  getCameraBasis,
  getCameraFocalLength,
  legacyToCamera,
} from '../camera/state';

export {
  getViewPeelDepthFrac,
  resolveSlicerForCamera,
  withSlicerInvert,
} from '../camera/slicer';

export {
  computeEyeIterFloat,
  evalFractalDE64,
  getHomeFocusDist,
  getItersPerOctave,
  getMaxFocusDist,
  isFiniteFractal,
} from '../fractals/cpu';

export { probeRay64 } from '../camera/raymarch';

export {
  applyClearanceCushion,
  evalClearance64,
} from '../camera/clearance';

export {
  resolveOrbitSession,
  rotateCameraHorizonStabilized,
  slideOrbitStepWithinClearance,
} from '../camera/orbit';

export {
  computeDiveTarget,
  computeExitInteriorTarget,
  computeFitEscapeTarget,
  computeFlyStep,
  computeOverviewTarget,
  computeRecenteredPullback,
  computeRollStep,
  computeStepInsideTarget,
  computeStrafeStep,
  computeSurfaceTarget,
  computeZoomInTarget,
} from '../camera/navigation';
