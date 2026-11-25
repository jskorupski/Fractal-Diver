/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useMemo, useRef, useEffect, useState, useCallback, TouchEvent as ReactTouchEvent } from 'react';
import * as THREE from 'three';

import {
  WebGPURenderer,
  MeshBasicNodeMaterial,
  RenderTarget,
} from 'three/webgpu';
import {
  uniform,
  uv,
  int,
  float,
  vec4,
  ivec2,
  screenCoordinate,
  textureLoad,
  select,
  equal,
  mix,
  max,
} from 'three/tsl';

import { renderFractalDf64, renderFractalF32 } from '../shaders/fractalEngine';
import {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  LARGE_VIEWPORT_PIXEL_THRESHOLD,
  MIN_LARGE_VIEWPORT_INTERACTIVE_DPR,
  getDprBounds,
  calculateTargetDpr,
  getDeepZoomDprBudget,
} from '../utils/dpr';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  type Vec3Tuple,
  computePrecisionMode,
  legacyToCamera,
  splitVec3To3Limbs,
} from '../utils/cpuFractalDE';
import {
  detectGpuTier,
  getGpuTierConfig,
  type GpuTierConfig,
} from '../utils/gpuTier';
import {
  MAX_F32_FALLBACK_ZOOM,
  type FrameTimeSliceMeta,
} from '../hooks/usePerformanceAdaptation';

export {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  LARGE_VIEWPORT_PIXEL_THRESHOLD,
  MIN_LARGE_VIEWPORT_INTERACTIVE_DPR,
  getDprBounds,
  calculateTargetDpr,
};

/**
 * Props for the FractalCanvas component.
 */
interface FractalCanvasProps {
  fractalType: number;
  cameraPosition?: Vec3Tuple;
  focusDist?: number;
  zoom?: number;
  offset?: THREE.Vector3;
  rotation: THREE.Quaternion;
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  isInteracting: boolean;
  interactionType: number;
  adaptiveIterations: number;        // Base iterations during interaction (targets 30/45fps)
  adaptiveSettledIterations: number; // Base iterations when settled (progressive multi-pass)
  interactiveSteps: number;
  settledSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  interactiveResolutionScale?: number;
  settledResolutionScale?: number;
  settledTileCount?: number;
  targetSettledSamples?: number;
  forceInteractiveF32?: boolean;
  onDprChange?: (dpr: number) => void;
  onTierDetected?: (tier: GpuTierConfig) => void;
  onPrecisionModeChange?: (isDf64: boolean) => void;
  onAccumulationInvalidated?: () => void;
  isSettledQualityLocked?: boolean;
  onFrameTime?: (delta: number, isMoving: boolean, meta?: FrameTimeSliceMeta) => void;
  settleTimeRef: React.MutableRefObject<number>;
  isVisible: boolean;
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  onTouchStart: (e: ReactTouchEvent) => void;
  onTouchMove: (e: ReactTouchEvent) => void;
  onTouchEnd: (e: ReactTouchEvent) => void;
  onTouchCancel?: (e: ReactTouchEvent) => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onMouseUp: () => void;
  onMouseLeave?: () => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  cameraJumpId?: number;
  wallSlideId?: number;
  focalLength?: number;
}

const tempMat4 = new THREE.Matrix4();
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
const SMOOTH_EPSILON = 1.5e-4;
const MAX_INIT_RETRIES = 3;

function applyRendererBufferSize(
  renderer: WebGPURenderer,
  width: number,
  height: number,
  dpr: number,
  prevDpr?: number,
) {
  const rAny = renderer as any;
  if (typeof rAny.setDrawingBufferSize === 'function') {
    rAny.setDrawingBufferSize(width, height, dpr);
    return;
  }
  if (prevDpr !== dpr) {
    renderer.setPixelRatio(dpr);
  }
  renderer.setSize(width, height, false);
}

function normalizeQuat(q: THREE.Quaternion): THREE.Quaternion {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len === 0) {
    return new THREE.Quaternion(0, 0, 0, 1);
  }
  return new THREE.Quaternion(q.x / len, q.y / len, q.z / len, q.w / len);
}

function resolveTargetCamera(
  p: {
    cameraPosition?: Vec3Tuple;
    focusDist?: number;
    zoom?: number;
    offset?: THREE.Vector3;
    rotation: THREE.Quaternion;
  },
  fallbackPos?: Vec3Tuple,
) {
  const unitRot = normalizeQuat(p.rotation);
  const hasValidCanonicalPos =
    Array.isArray(p.cameraPosition) &&
    p.cameraPosition.length === 3 &&
    Number.isFinite(p.cameraPosition[0]) &&
    Number.isFinite(p.cameraPosition[1]) &&
    Number.isFinite(p.cameraPosition[2]);
  const hasValidFocusDist = typeof p.focusDist === 'number' && Number.isFinite(p.focusDist);

  if (hasValidCanonicalPos && hasValidFocusDist) {
    return {
      position: [p.cameraPosition![0], p.cameraPosition![1], p.cameraPosition![2]] as Vec3Tuple,
      focusDist: Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, p.focusDist!)),
      rotation: unitRot,
    };
  }
  const safeOffset =
    p.offset &&
    Number.isFinite(p.offset.x) &&
    Number.isFinite(p.offset.y) &&
    Number.isFinite(p.offset.z)
      ? p.offset
      : new THREE.Vector3(0, 0, 0);
  const safeZoom =
    typeof p.zoom === 'number' && Number.isFinite(p.zoom) && p.zoom > 0 ? p.zoom : 1.0;
  const legacyCam = legacyToCamera({
    zoom: safeZoom,
    offset: safeOffset,
    rotation: unitRot,
  });
  if (
    fallbackPos &&
    Array.isArray(p.cameraPosition) &&
    Number.isFinite(fallbackPos[0]) &&
    Number.isFinite(fallbackPos[1]) &&
    Number.isFinite(fallbackPos[2])
  ) {
    return {
      position: [fallbackPos[0], fallbackPos[1], fallbackPos[2]] as Vec3Tuple,
      focusDist: hasValidFocusDist
        ? Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, p.focusDist!))
        : legacyCam.focusDist,
      rotation: unitRot,
    };
  }
  return legacyCam;
}

function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let i = index;
  while (i > 0) {
    f = f / base;
    r = r + f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

function intUniform(value: number) {
  return uniform(value, 'int' as any) as any;
}

/**
 * FractalCanvas Component.
 * Manages the Three.js `WebGPURenderer` fullscreen quad scene (`OrthographicCamera` + `PlaneGeometry(2, 2)`)
 * directly via a demand-scheduled `requestAnimationFrame` loop. Features dual-regime `f32`/`df64`/`tf`
 * uniform packing, scale-normalized coupled camera smoothing, hardware-tiered ping-pong progressive
 * accumulation with horizontal scissor tiling (`K in {1, 2, 4, 8, 16, 32}`), zero-flash `screenDirtyRef`
 * swapchain repaints, `ResizeObserver` sizing, `<StrictMode>` `initChainRef` serialization, `device.lost`
 * recovery, and zero-RAF / zero-GPU settled idle locking.
 */
export default function FractalCanvas(props: FractalCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WebGPURenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const [isReady, setIsReady] = useState(false);
  const isReadyRef = useRef(false);
  const [retryCount, setRetryCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState('INITIALIZING WEBGPU...');
  const [isErrorStatus, setIsErrorStatus] = useState(false);
  const isDprSettledRef = useRef<boolean>(!props.isInteracting);
  if (props.isInteracting) {
    isDprSettledRef.current = false;
  }
  const effectiveDprSettled = isDprSettledRef.current && !props.isInteracting;
  const lastConfiguredRef = useRef<{
    width: number;
    height: number;
    dpr: number;
    physW: number;
    physH: number;
  } | null>(null);
  const sizeRef = useRef<{ physW: number; physH: number }>({ physW: 1, physH: 1 });
  const accumRtSizeRef = useRef<{ physW: number; physH: number }>({ physW: 1, physH: 1 });
  const hasPresentedFrameRef = useRef<boolean>(false);
  const appliedCanvasRef = useRef<{ width: number; height: number; dpr: number } | null>(null);
  const pendingCanvasResizeRef = useRef<{ width: number; height: number; dpr: number } | null>(
    null,
  );

  const activeResolutionScale = effectiveDprSettled
    ? (props.settledResolutionScale ?? 1)
    : (props.interactiveResolutionScale ?? 1);
  const resolutionScaleRef = useRef(activeResolutionScale);
  resolutionScaleRef.current = activeResolutionScale;

  const propsRef = useRef(props);
  propsRef.current = props;

  const onDprChangeRef = useRef(props.onDprChange);
  onDprChangeRef.current = props.onDprChange;
  const onTierDetectedRef = useRef(props.onTierDetected);
  onTierDetectedRef.current = props.onTierDetected;
  const onPrecisionModeChangeRef = useRef(props.onPrecisionModeChange);
  onPrecisionModeChangeRef.current = props.onPrecisionModeChange;
  const onAccumulationInvalidatedRef = useRef(props.onAccumulationInvalidated);
  onAccumulationInvalidatedRef.current = props.onAccumulationInvalidated;

  const initialCamera = useMemo(
    () =>
      resolveTargetCamera({
        cameraPosition: props.cameraPosition,
        focusDist: props.focusDist,
        zoom: props.zoom,
        offset: props.offset,
        rotation: props.rotation,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const smoothedPosition = useRef<Vec3Tuple>([...initialCamera.position]);
  const smoothedFocusDist = useRef<number>(initialCamera.focusDist);
  const smoothedRotation = useRef<THREE.Quaternion>(initialCamera.rotation.clone());
  const smoothedFocalLength = useRef<number>(
    typeof props.focalLength === 'number' && Number.isFinite(props.focalLength) && props.focalLength > 0.1
      ? props.focalLength
      : 1.5,
  );
  const precisionModeRef = useRef<0 | 1>(
    computePrecisionMode(initialCamera.position, 5.0 / initialCamera.focusDist, 0),
  );
  const lastEffectivePrecisionModeRef = useRef<0 | 1>(precisionModeRef.current);
  const lastReportedDf64Ref = useRef<boolean>(precisionModeRef.current === 1);
  const lastRenderedFractalTypeRef = useRef<number>(props.fractalType);
  const lastHandledJumpIdRef = useRef<number>(props.cameraJumpId ?? 0);
  const lastHandledWallSlideIdRef = useRef<number>(props.wallSlideId ?? 0);
  const disableArcUntilConvergedRef = useRef<boolean>(false);
  const isStillSmoothingRef = useRef<boolean>(false);
  const initFailureCountRef = useRef<number>(0);
  const hasWarmedAltRef = useRef<boolean>(false);
  const warmAltPipelinesRef = useRef<(() => void) | null>(null);
  const f32InteractiveReadyRef = useRef<boolean>(false);
  const f32AccumReadyRef = useRef<boolean>(false);
  const df64InteractiveReadyRef = useRef<boolean>(false);
  const df64AccumReadyRef = useRef<boolean>(false);
  const dprSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tierRef = useRef<GpuTierConfig>(getGpuTierConfig('mobile-high'));
  const accumRTRef = useRef<[RenderTarget, RenderTarget] | null>(null);
  const pingPongRef = useRef<0 | 1>(0);
  const lastCompletedTargetRef = useRef<0 | 1>(0);
  const sampleIndexRef = useRef<number>(0);
  const accumStartMsRef = useRef<number>(0);
  const sampleStartMsRef = useRef<number>(0);
  const tileIndexRef = useRef<number>(0);
  const activeTileCountRef = useRef<number>(1);
  const accumValidRef = useRef<boolean>(false);
  const screenDirtyRef = useRef<boolean>(true);
  const lastAccumSignatureRef = useRef<string>('');
  const settledSliceInFlightRef = useRef<boolean>(false);
  const pendingSettledWakeRef = useRef<boolean>(false);
  const wasSettledPassRef = useRef<boolean>(false);
  const accumEpochRef = useRef<number>(0);
  const rendererSessionRef = useRef<number>(0);
  const syncSizeAndDprRef = useRef<(() => boolean) | null>(null);
  const scheduleFrameRef = useRef<(() => void) | null>(null);

  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const initChainRef = useRef<Promise<void> | null>(null);

  const placeholderTex = useMemo(() => {
    const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }, []);

  const historyTexNode = useMemo(
    () => textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate)),
    [placeholderTex],
  );
  const blitTexNode = useMemo(
    () => textureLoad(placeholderTex, (ivec2 as (n: unknown) => any)(screenCoordinate)),
    [placeholderTex],
  );

  const uniforms = useMemo(() => {
    const initLimbs = splitVec3To3Limbs(initialCamera.position);
    const initFocus = initialCamera.focusDist;
    const initZoom = 5.0 / initFocus;
    const initW = (typeof window !== 'undefined' ? window.innerWidth : 1) || 1;
    const initH = (typeof window !== 'undefined' ? window.innerHeight : 1) || 1;

    return {
      uniformResolution: uniform(new THREE.Vector2(initW, initH)),
      uniformType: intUniform(Math.floor(propsRef.current.fractalType)),
      uniformOriginHi: uniform(new THREE.Vector3(...initLimbs.hi)),
      uniformOriginLo: uniform(new THREE.Vector3(...initLimbs.lo)),
      uniformOriginSub: uniform(new THREE.Vector3(...initLimbs.sub)),
      uniformWorldScale: uniform(initFocus / 5.0),
      uniformLog2Zoom: uniform(Math.log2(initZoom)),
      uniformRotation: uniform(
        new THREE.Matrix3().setFromMatrix4(
          new THREE.Matrix4().makeRotationFromQuaternion(smoothedRotation.current),
        ),
      ),
      uniformZeroGuard: uniform(0.0),
      uniformPrecisionMode: intUniform(precisionModeRef.current),
      uniformJitter: uniform(new THREE.Vector2(0, 0)),
      uniformSampleIndex: intUniform(0),
      uniformInteracting: uniform(propsRef.current.isInteracting ? 1.0 : 0.0),
      uniformInteractionType: intUniform(Math.floor(propsRef.current.interactionType)),
      uniformAdaptiveIterations: uniform(propsRef.current.adaptiveIterations),
      uniformAdaptiveSettledIterations: uniform(propsRef.current.adaptiveSettledIterations),
      uniformSettleTime: uniform(propsRef.current.settleTimeRef.current),
      uniformInteractiveSteps: uniform(propsRef.current.interactiveSteps),
      uniformSettledSteps: uniform(propsRef.current.settledSteps),
      uniformInteractiveEpsilon: uniform(propsRef.current.interactiveEpsilon),
      uniformSettledEpsilon: uniform(propsRef.current.settledEpsilon),
      uniformSlicerEnabled: uniform(propsRef.current.slicerEnabled ? 1.0 : 0.0),
      uniformSlicerOffset: uniform(propsRef.current.slicerOffset),
      uniformSlicerAxis: intUniform(Math.floor(propsRef.current.slicerAxis)),
      uniformParameters: uniform(
        new THREE.Vector4(
          smoothedFocalLength.current,
          propsRef.current.parameters.param1,
          propsRef.current.parameters.param2,
          propsRef.current.parameters.param3,
        ),
      ),
      uniformBaseColor: uniform(new THREE.Color(propsRef.current.parameters.baseColor || '#ffffff')),
      uniformAccentColor: uniform(
        new THREE.Color(propsRef.current.parameters.accentColor || '#ffffff'),
      ),
    };
  }, [initialCamera]);

  const materials = useMemo(() => {
    const buildFractalColorNode = (shaderFn: typeof renderFractalDf64) =>
      shaderFn({
        vUv: uv(),
        uniformResolution: uniforms.uniformResolution,
        uniformType: int(uniforms.uniformType),
        uniformOriginHi: uniforms.uniformOriginHi,
        uniformOriginLo: uniforms.uniformOriginLo,
        uniformOriginSub: uniforms.uniformOriginSub,
        uniformWorldScale: uniforms.uniformWorldScale,
        uniformLog2Zoom: uniforms.uniformLog2Zoom,
        uniformRotation: uniforms.uniformRotation,
        uniformZeroGuard: uniforms.uniformZeroGuard,
        uniformPrecisionMode: int(uniforms.uniformPrecisionMode),
        uniformJitter: uniforms.uniformJitter,
        uniformSampleIndex: int(uniforms.uniformSampleIndex),
        uniformInteracting: uniforms.uniformInteracting,
        uniformInteractionType: int(uniforms.uniformInteractionType),
        uniformAdaptiveIterations: uniforms.uniformAdaptiveIterations,
        uniformAdaptiveSettledIterations: uniforms.uniformAdaptiveSettledIterations,
        uniformSettleTime: uniforms.uniformSettleTime,
        uniformInteractiveSteps: uniforms.uniformInteractiveSteps,
        uniformSettledSteps: uniforms.uniformSettledSteps,
        uniformInteractiveEpsilon: uniforms.uniformInteractiveEpsilon,
        uniformSettledEpsilon: uniforms.uniformSettledEpsilon,
        uniformSlicerEnabled: uniforms.uniformSlicerEnabled,
        uniformSlicerOffset: uniforms.uniformSlicerOffset,
        uniformSlicerAxis: int(uniforms.uniformSlicerAxis),
        uniformParameters: uniforms.uniformParameters,
        uniformBaseColor: uniforms.uniformBaseColor,
        uniformAccentColor: uniforms.uniformAccentColor,
      });

    const createAccumMaterial = (shaderFn: typeof renderFractalDf64) => {
      const mat = new MeshBasicNodeMaterial();
      const sampleColor = buildFractalColorNode(shaderFn) as any;
      const isFirstSample = equal(uniforms.uniformSampleIndex, int(0));
      const prevColor = select(
        isFirstSample,
        vec4(0.0, 0.0, 0.0, 0.0),
        historyTexNode as any,
      );
      const sampleWeight = select(
        isFirstSample,
        float(1.0),
        float(1.0).div(max(float(1.0), float(uniforms.uniformSampleIndex).add(1.0))),
      );
      mat.colorNode = mix(prevColor, sampleColor, sampleWeight) as any;
      mat.blending = THREE.NoBlending;
      mat.depthTest = false;
      mat.depthWrite = false;
      return mat;
    };

    const interactiveF32Mat = new MeshBasicNodeMaterial();
    interactiveF32Mat.colorNode = buildFractalColorNode(renderFractalF32) as any;

    const interactiveMat = new MeshBasicNodeMaterial();
    interactiveMat.colorNode = buildFractalColorNode(renderFractalDf64) as any;

    const accumF32Mat = createAccumMaterial(renderFractalF32);
    const accumMat = createAccumMaterial(renderFractalDf64);

    const blitMat = new MeshBasicNodeMaterial();
    blitMat.colorNode = blitTexNode as any;
    blitMat.blending = THREE.NoBlending;
    blitMat.depthTest = false;
    blitMat.depthWrite = false;

    return { interactiveF32Mat, accumF32Mat, interactiveMat, accumMat, blitMat };
  }, [uniforms, historyTexNode, blitTexNode]);

  const interactiveF32MaterialRef = useRef<MeshBasicNodeMaterial>(materials.interactiveF32Mat);
  const accumF32MaterialRef = useRef<MeshBasicNodeMaterial>(materials.accumF32Mat);
  const materialRef = useRef<MeshBasicNodeMaterial>(materials.interactiveMat);
  const accumMaterialRef = useRef<MeshBasicNodeMaterial>(materials.accumMat);
  const blitMaterialRef = useRef<MeshBasicNodeMaterial>(materials.blitMat);
  const prevMaterialsRef = useRef(materials);

  const armDprSettleTimer = useCallback(() => {
    if (dprSettleTimerRef.current !== null) {
      clearTimeout(dprSettleTimerRef.current);
      dprSettleTimerRef.current = null;
    }
    dprSettleTimerRef.current = setTimeout(() => {
      dprSettleTimerRef.current = null;
      if (!propsRef.current.isInteracting && !isStillSmoothingRef.current) {
        isDprSettledRef.current = true;
        const resized = syncSizeAndDprRef.current?.() ?? false;
        if (!resized && !propsRef.current.isSettledQualityLocked) {
          scheduleFrameRef.current?.();
        }
      }
    }, 150);
  }, []);

  const flushPendingCanvasResize = useCallback((renderer: WebGPURenderer) => {
    const pend = pendingCanvasResizeRef.current;
    if (!pend) return;
    pendingCanvasResizeRef.current = null;
    const applied = appliedCanvasRef.current;
    if (
      !applied ||
      applied.width !== pend.width ||
      applied.height !== pend.height ||
      applied.dpr !== pend.dpr
    ) {
      applyRendererBufferSize(renderer, pend.width, pend.height, pend.dpr, applied?.dpr);
      appliedCanvasRef.current = pend;
    }
  }, []);

  const configureViewportSize = useCallback(
    (
      settled: boolean,
      scale: number,
      isDeepZoom = false,
      applyCanvasImmediately = false,
    ): boolean => {
      const canvas = canvasRef.current;
      const renderer = rendererRef.current;
      if (!canvas || !renderer) return false;
      const container = containerRef.current;
      const width = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
      const height = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
      const activeBudget = isDeepZoom
        ? getDeepZoomDprBudget(tierRef.current.id, tierRef.current.dprBudget)
        : tierRef.current.dprBudget;
      const prevDpr = !settled ? lastConfiguredRef.current?.dpr : undefined;
      const nextDpr = calculateTargetDpr(
        width,
        height,
        window.devicePixelRatio,
        settled,
        scale,
        activeBudget,
        prevDpr,
      );
      const physW = Math.max(1, Math.floor(width * nextDpr));
      const physH = Math.max(1, Math.floor(height * nextDpr));
      const safeW = Math.max(width, Math.ceil(1 / Math.max(0.01, nextDpr)));
      const safeH = Math.max(height, Math.ceil(1 / Math.max(0.01, nextDpr)));

      const prev = lastConfiguredRef.current;
      if (prev && prev.width === width && prev.height === height && prev.dpr === nextDpr) {
        return false;
      }
      const cssSizeChanged = !prev || prev.width !== width || prev.height !== height;
      const physChanged = !prev || prev.physW !== physW || prev.physH !== physH;
      lastConfiguredRef.current = { width, height, dpr: nextDpr, physW, physH };
      sizeRef.current = { physW, physH };

      const rAny = renderer as any;
      uniforms.uniformResolution.value.set(physW, physH);

      const rtNeedsResize =
        settled &&
        accumRTRef.current !== null &&
        (accumRtSizeRef.current.physW !== physW || accumRtSizeRef.current.physH !== physH);
      if ((physChanged || rtNeedsResize) && accumRTRef.current) {
        if (rtNeedsResize) {
          for (const rt of accumRTRef.current) {
            rt.setSize(physW, physH);
            rAny?.initRenderTarget?.(rt);
          }
          accumRtSizeRef.current = { physW, physH };
        }
        sampleIndexRef.current = 0;
        tileIndexRef.current = 0;
        activeTileCountRef.current = 1;
        accumValidRef.current = false;
        accumEpochRef.current += 1;
        if (settledSliceInFlightRef.current) {
          pendingSettledWakeRef.current = true;
        }
        propsRef.current.settleTimeRef.current = 0;
        if (propsRef.current.isSettledQualityLocked) {
          onAccumulationInvalidatedRef.current?.();
        }
      }

      if (applyCanvasImmediately || !hasPresentedFrameRef.current) {
        applyRendererBufferSize(renderer, safeW, safeH, nextDpr, appliedCanvasRef.current?.dpr);
        appliedCanvasRef.current = { width: safeW, height: safeH, dpr: nextDpr };
        pendingCanvasResizeRef.current = null;
        screenDirtyRef.current = true;
      } else {
        pendingCanvasResizeRef.current = { width: safeW, height: safeH, dpr: nextDpr };
        if (!(settled && !cssSizeChanged && !propsRef.current.isInteracting)) {
          screenDirtyRef.current = true;
        }
      }

      onDprChangeRef.current?.(nextDpr);
      return true;
    },
    [uniforms],
  );

  const renderFrame = useCallback(
    (timestamp?: number) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      const mesh = meshRef.current;
      const p = propsRef.current;

      if (!isReadyRef.current || !renderer || !scene || !camera || !mesh || !p.isVisible) {
        lastFrameTimeRef.current = null;
        return;
      }

      const now =
        typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : performance.now();

      const targetCam = resolveTargetCamera(p, smoothedPosition.current);
      if (lastRenderedFractalTypeRef.current !== p.fractalType) {
        lastRenderedFractalTypeRef.current = p.fractalType;
        const curSafeFocus = Math.max(MIN_FOCUS_DIST, smoothedFocusDist.current);
        if (
          smoothedFocusDist.current < 0.25 ||
          Math.abs(Math.log(curSafeFocus / targetCam.focusDist)) > 1.2
        ) {
          const approachDist = Math.min(MAX_FOCUS_DIST, targetCam.focusDist * 1.35);
          tempForward.set(0, 0, 1).applyQuaternion(targetCam.rotation);
          const backoff = approachDist - targetCam.focusDist;
          smoothedFocusDist.current = approachDist;
          smoothedPosition.current[0] = targetCam.position[0] - tempForward.x * backoff;
          smoothedPosition.current[1] = targetCam.position[1] - tempForward.y * backoff;
          smoothedPosition.current[2] = targetCam.position[2] - tempForward.z * backoff;
          precisionModeRef.current = computePrecisionMode(
            smoothedPosition.current,
            5.0 / approachDist,
            0,
          );
        }
      }

      const curPos = smoothedPosition.current;
      let curFocusDist = Math.max(MIN_FOCUS_DIST, smoothedFocusDist.current);
      const targetFocusDist = targetCam.focusDist;
      let refScale = Math.max(1e-30, Math.min(curFocusDist, targetFocusDist));
      let posDist = Math.hypot(
        targetCam.position[0] - curPos[0],
        targetCam.position[1] - curPos[1],
        targetCam.position[2] - curPos[2],
      );
      let relPosDiff = posDist / refScale;
      let logScaleDiff = Math.abs(Math.log(curFocusDist / targetFocusDist));
      const rotDiff = smoothedRotation.current.angleTo(targetCam.rotation);

      let posUlpFloor =
        Math.max(
          1.0,
          Math.abs(curPos[0]),
          Math.abs(curPos[1]),
          Math.abs(curPos[2]),
          Math.abs(targetCam.position[0]),
          Math.abs(targetCam.position[1]),
          Math.abs(targetCam.position[2]),
        ) * 1e-14;
      let posConverged = posDist <= Math.max(refScale * SMOOTH_EPSILON, posUlpFloor);

      // Programmatic distant same-fractal deep-pocket jumps (Step Back / #v= / debugBridge.setView)
      // avoid 3s blind interior tunneling without falsely firing on free-hand panning or diving.
      const jumpId = p.cameraJumpId ?? 0;
      const isProgrammaticJump = jumpId !== lastHandledJumpIdRef.current;
      if (isProgrammaticJump) {
        lastHandledJumpIdRef.current = jumpId;
        if (relPosDiff > 50 && curFocusDist < 0.05 && curFocusDist < targetFocusDist * 5) {
          const approachMult = targetFocusDist >= 0.5 ? 1.35 : 10;
          const approachDist = Math.min(MAX_FOCUS_DIST, targetFocusDist * approachMult);
          tempForward.set(0, 0, 1).applyQuaternion(targetCam.rotation);
          const backoff = approachDist - targetFocusDist;
          smoothedFocusDist.current = approachDist;
          curPos[0] = targetCam.position[0] - tempForward.x * backoff;
          curPos[1] = targetCam.position[1] - tempForward.y * backoff;
          curPos[2] = targetCam.position[2] - tempForward.z * backoff;
          precisionModeRef.current = computePrecisionMode(curPos, 5.0 / approachDist, 0);
          curFocusDist = Math.max(MIN_FOCUS_DIST, smoothedFocusDist.current);
          refScale = Math.max(1e-30, Math.min(curFocusDist, targetFocusDist));
          posDist = Math.hypot(
            targetCam.position[0] - curPos[0],
            targetCam.position[1] - curPos[1],
            targetCam.position[2] - curPos[2],
          );
          relPosDiff = posDist / refScale;
          logScaleDiff = Math.abs(Math.log(curFocusDist / targetFocusDist));
          posUlpFloor =
            Math.max(
              1.0,
              Math.abs(curPos[0]),
              Math.abs(curPos[1]),
              Math.abs(curPos[2]),
              Math.abs(targetCam.position[0]),
              Math.abs(targetCam.position[1]),
              Math.abs(targetCam.position[2]),
            ) * 1e-14;
          posConverged = posDist <= Math.max(refScale * SMOOTH_EPSILON, posUlpFloor);
        }
      }

      const targetFocalLength =
        typeof p.focalLength === 'number' && Number.isFinite(p.focalLength) && p.focalLength > 0.1
          ? p.focalLength
          : 1.5;
      const focalDiff = Math.abs(targetFocalLength - smoothedFocalLength.current);
      const focalConverged = focalDiff <= 1e-4;

      const isStillSmoothing =
        !posConverged || logScaleDiff > SMOOTH_EPSILON || rotDiff > SMOOTH_EPSILON || !focalConverged;
      isStillSmoothingRef.current = isStillSmoothing;

      const isActivelyMoving = p.isInteracting || isStillSmoothing;
      const wantsDirectBranch =
        isActivelyMoving ||
        !isDprSettledRef.current ||
        p.isSettledQualityLocked ||
        screenDirtyRef.current ||
        !accumRTRef.current;

      // Reset frame timestamp when transitioning from settled accumulation back to direct/interactive
      // rendering so Frame 1 after a mid-slice interruption never feeds a 60–350ms gap into onFrameTime.
      if (wasSettledPassRef.current && wantsDirectBranch) {
        lastFrameTimeRef.current = null;
        wasSettledPassRef.current = false;
      }

      const rawDelta =
        lastFrameTimeRef.current === null
          ? 1 / 60
          : Math.max(0, (now - lastFrameTimeRef.current) / 1000);
      lastFrameTimeRef.current = now;

      const lerpFactor =
        p.isInteracting && (p.interactionType === 1 || p.interactionType === 2)
          ? 1.0 - Math.exp(-22 * rawDelta)
          : 1.0 - Math.exp(-12 * rawDelta);
      smoothedFocalLength.current = focalConverged
        ? targetFocalLength
        : THREE.MathUtils.lerp(smoothedFocalLength.current, targetFocalLength, lerpFactor);
      const zoomLerpFactor =
        logScaleDiff > 8.0 || relPosDiff > 3000 ? 1.0 - Math.exp(-28 * rawDelta) : lerpFactor;

      let nextFocusDist: number;
      if (logScaleDiff <= SMOOTH_EPSILON) {
        nextFocusDist = targetFocusDist;
      } else {
        nextFocusDist = Math.exp(
          THREE.MathUtils.lerp(Math.log(curFocusDist), Math.log(targetFocusDist), zoomLerpFactor),
        );
      }

      let posAlpha = zoomLerpFactor;
      const focusSpan = targetFocusDist - curFocusDist;
      if (logScaleDiff > SMOOTH_EPSILON && Math.abs(focusSpan) > 1e-30) {
        posAlpha = Math.max(0, Math.min(1, (nextFocusDist - curFocusDist) / focusSpan));
      }

      if (rotDiff <= SMOOTH_EPSILON) {
        tempNextRot.copy(targetCam.rotation);
      } else {
        tempNextRot.copy(smoothedRotation.current).slerp(targetCam.rotation, lerpFactor).normalize();
      }

      const wallSlideId = p.wallSlideId ?? 0;
      if (wallSlideId !== lastHandledWallSlideIdRef.current) {
        lastHandledWallSlideIdRef.current = wallSlideId;
        disableArcUntilConvergedRef.current = true;
      }

      if (posConverged && rotDiff <= SMOOTH_EPSILON) {
        disableArcUntilConvergedRef.current = false;
      }

      if (posConverged) {
        curPos[0] = targetCam.position[0];
        curPos[1] = targetCam.position[1];
        curPos[2] = targetCam.position[2];
      } else {
        let usedArc = false;
        if (
          !disableArcUntilConvergedRef.current &&
          logScaleDiff <= SMOOTH_EPSILON &&
          rotDiff > 1e-4 &&
          rotDiff < 3.05
        ) {
          tempCurRotInv.copy(smoothedRotation.current).invert();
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

      smoothedFocusDist.current = nextFocusDist;
      smoothedRotation.current.copy(tempNextRot);

      const effectiveFocusDist = Math.max(MIN_FOCUS_DIST, smoothedFocusDist.current);
      const zoomVal = 5.0 / effectiveFocusDist;
      const limbs = splitVec3To3Limbs(curPos);

      const prevRawMode = precisionModeRef.current;
      const rawMode = computePrecisionMode(curPos, zoomVal, prevRawMode);
      precisionModeRef.current = rawMode;
      const rawPrecisionChanged = rawMode !== prevRawMode;
      const isDf64Now = rawMode === 1;
      if (isDf64Now !== lastReportedDf64Ref.current) {
        lastReportedDf64Ref.current = isDf64Now;
        onPrecisionModeChangeRef.current?.(isDf64Now);
      }
      const maxAbsOrigin = Math.max(
        Math.abs(curPos[0]),
        Math.abs(curPos[1]),
        Math.abs(curPos[2]),
      );
      const precisionDemand = zoomVal * Math.max(1.0, maxAbsOrigin);
      const requestedMode: 0 | 1 =
        isActivelyMoving && p.forceInteractiveF32 && precisionDemand < MAX_F32_FALLBACK_ZOOM
          ? 0
          : rawMode;
      if (
        !hasWarmedAltRef.current &&
        ((rawMode === 1 && (!df64InteractiveReadyRef.current || !df64AccumReadyRef.current)) ||
          (rawMode === 0 && (!f32InteractiveReadyRef.current || !f32AccumReadyRef.current)) ||
          (requestedMode === 0 && (!f32InteractiveReadyRef.current || !f32AccumReadyRef.current)) ||
          (rawMode === 0 && precisionDemand >= 200) ||
          (rawMode === 1 && zoomVal <= 8000))
      ) {
        warmAltPipelinesRef.current?.();
      }
      let effectivePrecisionMode: 0 | 1 = requestedMode;
      if (effectivePrecisionMode === 1) {
        const needDf64Accum = !wantsDirectBranch;
        const df64Ready =
          df64InteractiveReadyRef.current && (!needDf64Accum || df64AccumReadyRef.current);
        if (
          !df64Ready &&
          f32InteractiveReadyRef.current &&
          (!needDf64Accum || f32AccumReadyRef.current)
        ) {
          effectivePrecisionMode = 0;
        }
      } else {
        const needF32Accum = !wantsDirectBranch;
        const f32Ready =
          f32InteractiveReadyRef.current && (!needF32Accum || f32AccumReadyRef.current);
        if (
          !f32Ready &&
          df64InteractiveReadyRef.current &&
          (!needF32Accum || df64AccumReadyRef.current)
        ) {
          effectivePrecisionMode = 1;
        }
      }

      const mustWaitForPrecision =
        requestedMode !== effectivePrecisionMode ||
        (!wantsDirectBranch &&
          (effectivePrecisionMode === 1
            ? !df64AccumReadyRef.current
            : !f32AccumReadyRef.current));

      uniforms.uniformType.value = Math.floor(p.fractalType);
      uniforms.uniformOriginHi.value.set(limbs.hi[0], limbs.hi[1], limbs.hi[2]);
      uniforms.uniformOriginLo.value.set(limbs.lo[0], limbs.lo[1], limbs.lo[2]);
      uniforms.uniformOriginSub.value.set(limbs.sub[0], limbs.sub[1], limbs.sub[2]);
      uniforms.uniformWorldScale.value = effectiveFocusDist / 5.0;
      uniforms.uniformLog2Zoom.value = Math.log2(zoomVal);
      uniforms.uniformRotation.value.setFromMatrix4(
        tempMat4.makeRotationFromQuaternion(smoothedRotation.current),
      );
      uniforms.uniformZeroGuard.value = 0.0;
      uniforms.uniformPrecisionMode.value = effectivePrecisionMode;
      uniforms.uniformInteractionType.value = Math.floor(p.interactionType);
      uniforms.uniformAdaptiveIterations.value = p.adaptiveIterations;
      uniforms.uniformAdaptiveSettledIterations.value = p.adaptiveSettledIterations;
      uniforms.uniformInteractiveSteps.value = p.interactiveSteps;
      uniforms.uniformSettledSteps.value = p.settledSteps;
      uniforms.uniformInteractiveEpsilon.value = p.interactiveEpsilon;
      uniforms.uniformSettledEpsilon.value = p.settledEpsilon;
      uniforms.uniformSlicerEnabled.value = p.slicerEnabled ? 1.0 : 0.0;
      uniforms.uniformSlicerOffset.value = p.slicerOffset;
      uniforms.uniformSlicerAxis.value = Math.floor(p.slicerAxis);
      uniforms.uniformParameters.value.set(
        smoothedFocalLength.current,
        p.parameters.param1,
        p.parameters.param2,
        p.parameters.param3,
      );
      uniforms.uniformBaseColor.value.set(p.parameters.baseColor || '#ffffff');
      uniforms.uniformAccentColor.value.set(p.parameters.accentColor || '#ffffff');

      const precisionChanged = effectivePrecisionMode !== lastEffectivePrecisionModeRef.current;
      lastEffectivePrecisionModeRef.current = effectivePrecisionMode;
      if ((p.isInteracting || isStillSmoothing) && isDprSettledRef.current) {
        if (dprSettleTimerRef.current !== null) {
          clearTimeout(dprSettleTimerRef.current);
          dprSettleTimerRef.current = null;
        }
        isDprSettledRef.current = false;
        const interactiveScale = p.interactiveResolutionScale ?? 1.0;
        resolutionScaleRef.current = interactiveScale;
        configureViewportSize(false, interactiveScale, rawMode === 1, true);
      } else if (rawPrecisionChanged || precisionChanged) {
        const settledNow = isDprSettledRef.current;
        const targetScale = settledNow
          ? (p.settledResolutionScale ?? 1.0)
          : (p.interactiveResolutionScale ?? 1.0);
        resolutionScaleRef.current = targetScale;
        configureViewportSize(
          settledNow,
          targetScale,
          rawMode === 1,
          !settledNow || screenDirtyRef.current,
        );
      }
      if (!p.isInteracting && isStillSmoothing) {
        if (dprSettleTimerRef.current !== null) {
          clearTimeout(dprSettleTimerRef.current);
          dprSettleTimerRef.current = null;
        }
      } else if (
        !p.isInteracting &&
        !isStillSmoothing &&
        !isDprSettledRef.current &&
        dprSettleTimerRef.current === null
      ) {
        armDprSettleTimer();
      }

      const rendererAny = renderer as any;
      const { physW, physH } = sizeRef.current;
      const activeInteractiveMat =
        effectivePrecisionMode === 1
          ? materialRef.current
          : interactiveF32MaterialRef.current;
      const activeAccumMat =
        effectivePrecisionMode === 1
          ? accumMaterialRef.current
          : accumF32MaterialRef.current;

      // 1. Interactive / smoothing / pre-DPR-settle / locked-repaint / screenDirty / waiting-for-pipeline direct pass
      if (wantsDirectBranch || mustWaitForPrecision) {
        wasSettledPassRef.current = false;
        if (
          p.isSettledQualityLocked &&
          !isActivelyMoving &&
          isDprSettledRef.current &&
          !mustWaitForPrecision
        ) {
          if (accumValidRef.current && accumRTRef.current) {
            blitTexNode.value = accumRTRef.current[lastCompletedTargetRef.current].texture;
            mesh.material = blitMaterialRef.current;
          } else {
            uniforms.uniformInteracting.value = 0.0;
            uniforms.uniformSettleTime.value = p.settleTimeRef.current;
            uniforms.uniformSampleIndex.value = 0;
            uniforms.uniformJitter.value.set(0, 0);
            mesh.material = activeInteractiveMat;
          }
          try {
            flushPendingCanvasResize(renderer);
            renderer.setScissorTest?.(false);
            renderer.setRenderTarget?.(null);
            if (rendererAny.info?.autoReset) rendererAny.info.reset();
            rendererAny._nodes?.nodeFrame?.update?.();
            renderer.render(scene, camera);
            hasPresentedFrameRef.current = true;
          } finally {
            mesh.material = activeInteractiveMat;
          }
          screenDirtyRef.current = false;
          if (isStillSmoothing) {
            scheduleFrame();
          } else {
            lastFrameTimeRef.current = null;
          }
          return;
        }

        // Reset accumulation state while actively interacting/smoothing or waiting for pipeline compile
        sampleIndexRef.current = 0;
        tileIndexRef.current = 0;
        activeTileCountRef.current = 1;
        accumValidRef.current = false;
        accumEpochRef.current += 1;
        if (mustWaitForPrecision && !p.isSettledQualityLocked) {
          p.settleTimeRef.current = 0;
        }

        const isSettledScreenDirtyDf64 =
          !isActivelyMoving &&
          isDprSettledRef.current &&
          !p.isSettledQualityLocked &&
          effectivePrecisionMode === 1;
        const useScreenDirtyF32Preview =
          isSettledScreenDirtyDf64 &&
          precisionDemand < 2000 &&
          f32InteractiveReadyRef.current;
        uniforms.uniformInteracting.value =
          isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision ? 1.0 : 0.0;
        uniforms.uniformSettleTime.value =
          isActivelyMoving || isSettledScreenDirtyDf64 || mustWaitForPrecision
            ? 0.0
            : p.settleTimeRef.current;
        uniforms.uniformSampleIndex.value = 0;
        uniforms.uniformJitter.value.set(0, 0);
        mesh.material = useScreenDirtyF32Preview
          ? interactiveF32MaterialRef.current
          : activeInteractiveMat;

        try {
          flushPendingCanvasResize(renderer);
          renderer.setScissorTest?.(false);
          renderer.setRenderTarget?.(null);
          if (rendererAny.info?.autoReset) rendererAny.info.reset();
          rendererAny._nodes?.nodeFrame?.update?.();
          renderer.render(scene, camera);
          hasPresentedFrameRef.current = true;
        } finally {
          mesh.material = activeInteractiveMat;
        }
        screenDirtyRef.current = false;

        p.onFrameTime?.(Math.min(rawDelta, 1.0), isStillSmoothing, {
          mode: 'interactive',
          completedAccumulation: false,
          tileIndex: 0,
          tileCount: 1,
          sampleIndex: 0,
          targetSamples: 1,
          isMoving: isStillSmoothing,
        });

        const latest = propsRef.current;
        const shouldPauseWaitingForPipeline =
          mustWaitForPrecision && !isStillSmoothing && !latest.isInteracting;
        const shouldPauseWaitingForDprSettle =
          !isStillSmoothing &&
          !latest.isInteracting &&
          !isDprSettledRef.current &&
          !screenDirtyRef.current;
        if (
          !shouldPauseWaitingForPipeline &&
          !shouldPauseWaitingForDprSettle &&
          (isStillSmoothing || latest.isInteracting || !latest.isSettledQualityLocked)
        ) {
          scheduleFrame();
        } else {
          lastFrameTimeRef.current = null;
        }
        return;
      }

      // 2. Settled progressive multi-pass ping-pong accumulation + scissor tiling
      wasSettledPassRef.current = true;
      const accumSig = [
        Math.floor(p.fractalType),
        curPos[0],
        curPos[1],
        curPos[2],
        effectiveFocusDist,
        smoothedRotation.current.x,
        smoothedRotation.current.y,
        smoothedRotation.current.z,
        smoothedRotation.current.w,
        effectivePrecisionMode,
        p.adaptiveSettledIterations,
        p.settledSteps,
        p.settledEpsilon,
        p.slicerEnabled ? 1 : 0,
        p.slicerOffset,
        Math.floor(p.slicerAxis),
        smoothedFocalLength.current,
        p.parameters.param1,
        p.parameters.param2,
        p.parameters.param3,
        p.parameters.baseColor || '#ffffff',
        p.parameters.accentColor || '#ffffff',
        physW,
        physH,
      ].join('|');

      if (lastAccumSignatureRef.current !== accumSig) {
        lastAccumSignatureRef.current = accumSig;
        sampleIndexRef.current = 0;
        tileIndexRef.current = 0;
        activeTileCountRef.current = 1;
        accumValidRef.current = false;
        accumEpochRef.current += 1;
        if (settledSliceInFlightRef.current) {
          pendingSettledWakeRef.current = true;
        }
      }

      if (settledSliceInFlightRef.current) {
        pendingSettledWakeRef.current = true;
        return;
      }

      const accumRT = accumRTRef.current;
      if (!accumRT) return;
      if (accumRtSizeRef.current.physW !== physW || accumRtSizeRef.current.physH !== physH) {
        for (const rt of accumRT) {
          rt.setSize(physW, physH);
          rendererAny?.initRenderTarget?.(rt);
        }
        accumRtSizeRef.current = { physW, physH };
        sampleIndexRef.current = 0;
        tileIndexRef.current = 0;
        activeTileCountRef.current = 1;
        accumValidRef.current = false;
        accumEpochRef.current += 1;
      }

      const rawTileCount =
        typeof p.settledTileCount === 'number' && Number.isFinite(p.settledTileCount)
          ? p.settledTileCount
          : 1;
      const rawRequestedK = Math.max(1, Math.min(32, Math.floor(rawTileCount)));
      const minDf64K =
        effectivePrecisionMode === 1
          ? zoomVal >= 1e5 || Math.floor(p.fractalType) === 2
            ? tierRef.current.id === 'desktop-high'
              ? 16
              : 32
            : tierRef.current.id === 'desktop-high'
              ? 8
              : 16
          : 1;
      const requestedK = Math.min(Math.max(rawRequestedK, minDf64K), Math.max(1, physH));
      if (tileIndexRef.current === 0) {
        activeTileCountRef.current = requestedK;
      } else if (
        requestedK > activeTileCountRef.current &&
        activeTileCountRef.current > 0 &&
        requestedK % activeTileCountRef.current === 0
      ) {
        const ratio = requestedK / activeTileCountRef.current;
        tileIndexRef.current = tileIndexRef.current * ratio;
        activeTileCountRef.current = requestedK;
      }

      const K = Math.min(activeTileCountRef.current, Math.max(1, physH));
      const df64SampleCap = tierRef.current.id === 'desktop-high' ? 4 : 2;
      const rawSampleTarget =
        typeof p.targetSettledSamples === 'number' && Number.isFinite(p.targetSettledSamples)
          ? p.targetSettledSamples
          : tierRef.current.defaultSettledSamples;
      const requestedSamples = Math.max(1, Math.floor(rawSampleTarget));
      const baseTargetSamples =
        effectivePrecisionMode === 1 ? Math.min(requestedSamples, df64SampleCap) : requestedSamples;
      const kCapSamples =
        K >= 16
          ? tierRef.current.id === 'desktop-high'
            ? 3
            : 2
          : K >= 8
            ? 4
            : 8;
      const sliceStartMs = performance.now();
      let effectiveTargetSamples = Math.max(
        sampleIndexRef.current + 1,
        K >= 4 ? Math.min(baseTargetSamples, kCapSamples) : baseTargetSamples,
      );

      const sampleIdx = Math.min(sampleIndexRef.current, effectiveTargetSamples - 1);
      const tileIdx = tileIndexRef.current;
      if (sampleIdx === 0 && tileIdx === 0) {
        accumStartMsRef.current = sliceStartMs;
      }
      if (tileIdx === 0) {
        sampleStartMsRef.current = sliceStartMs;
      }
      const isLastTileOfSample = tileIdx >= K - 1;
      if (
        isLastTileOfSample &&
        K >= 2 &&
        sampleIdx + 1 < effectiveTargetSamples &&
        accumStartMsRef.current > 0 &&
        sampleStartMsRef.current > 0
      ) {
        const sampleElapsedMs = Math.max(0, sliceStartMs - sampleStartMsRef.current);
        const estLastTileMs = tileIdx > 0 ? sampleElapsedMs / tileIdx : 0;
        const estCurrentSampleMs = estLastTileMs * K;
        const estTotalAfterThisSampleMs =
          Math.max(0, sliceStartMs - accumStartMsRef.current) + estLastTileMs;
        const maxSettleBudgetMs = tierRef.current.id === 'desktop-high' ? 4000 : 3000;
        if (estTotalAfterThisSampleMs + estCurrentSampleMs > maxSettleBudgetMs) {
          effectiveTargetSamples = sampleIdx + 1;
        }
      }

      const writeIdx = pingPongRef.current;
      const readIdx: 0 | 1 = writeIdx === 0 ? 1 : 0;
      const writeRT = accumRT[writeIdx];
      const readRT = accumRT[readIdx];

      const jitterX = sampleIdx === 0 ? 0 : halton(sampleIdx, 2) - 0.5;
      const jitterY = sampleIdx === 0 ? 0 : halton(sampleIdx, 3) - 0.5;

      uniforms.uniformInteracting.value = 0.0;
      uniforms.uniformSettleTime.value = 1.0;
      uniforms.uniformSampleIndex.value = sampleIdx;
      uniforms.uniformJitter.value.set(jitterX, jitterY);
      historyTexNode.value = readRT.texture;

      const y0 = Math.floor((tileIdx * physH) / K);
      const y1 = Math.floor(((tileIdx + 1) * physH) / K);
      const tileH = y1 - y0;

      const prevAutoClear = renderer.autoClear;
      const prevToneMapping = renderer.toneMapping;
      const prevColorSpace = renderer.outputColorSpace;
      if (tileH > 0) {
        mesh.material = activeAccumMat;
        try {
          renderer.autoClear = false;
          renderer.toneMapping = THREE.NoToneMapping;
          renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
          renderer.setRenderTarget?.(writeRT);
          if (K > 1) {
            writeRT.scissor?.set(0, y0, physW, tileH);
            renderer.setScissorTest?.(true);
          } else {
            renderer.setScissorTest?.(false);
          }
          if (rendererAny.info?.autoReset) rendererAny.info.reset();
          rendererAny._nodes?.nodeFrame?.update?.();
          renderer.render(scene, camera);
        } finally {
          renderer.setScissorTest?.(false);
          renderer.setRenderTarget?.(null);
          renderer.toneMapping = prevToneMapping;
          renderer.outputColorSpace = prevColorSpace;
          renderer.autoClear = prevAutoClear;
          mesh.material = activeInteractiveMat;
        }
      }

      if (isLastTileOfSample) {
        blitTexNode.value = writeRT.texture;
        mesh.material = blitMaterialRef.current;
        try {
          flushPendingCanvasResize(renderer);
          renderer.setScissorTest?.(false);
          renderer.setRenderTarget?.(null);
          if (rendererAny.info?.autoReset) rendererAny.info.reset();
          rendererAny._nodes?.nodeFrame?.update?.();
          renderer.render(scene, camera);
          hasPresentedFrameRef.current = true;
        } finally {
          mesh.material = activeInteractiveMat;
        }
        lastCompletedTargetRef.current = writeIdx;
        accumValidRef.current = true;
        pingPongRef.current = readIdx;
        tileIndexRef.current = 0;
        sampleIndexRef.current = sampleIdx + 1;
      } else {
        tileIndexRef.current = tileIdx + 1;
      }

      const completedUnits = sampleIdx * K + tileIdx + 1;
      const totalUnits = effectiveTargetSamples * K;
      const progress = Math.min(1.0, completedUnits / Math.max(1, totalUnits));
      p.settleTimeRef.current = progress;

      const completedAccumulation = isLastTileOfSample && sampleIdx + 1 >= effectiveTargetSamples;
      const sliceMeta: FrameTimeSliceMeta = {
        mode: 'settled-slice',
        completedAccumulation,
        tileIndex: tileIdx,
        tileCount: K,
        sampleIndex: sampleIdx,
        targetSamples: effectiveTargetSamples,
        isMoving: false,
      };

      const queue = rendererAny.backend?.device?.queue;
      const sessionToken = rendererSessionRef.current;
      const submittedEpoch = accumEpochRef.current;
      if (queue && typeof queue.onSubmittedWorkDone === 'function') {
        settledSliceInFlightRef.current = true;
        queue.onSubmittedWorkDone().then(
          () => {
            if (rendererSessionRef.current !== sessionToken) return;
            settledSliceInFlightRef.current = false;
            pendingSettledWakeRef.current = false;
            if (!isReadyRef.current) return;
            const latest = propsRef.current;
            if (accumEpochRef.current !== submittedEpoch || screenDirtyRef.current) {
              if (latest.isVisible && !latest.isSettledQualityLocked) {
                scheduleFrame();
              } else {
                lastFrameTimeRef.current = null;
              }
              return;
            }
            if (!latest.isVisible) {
              lastFrameTimeRef.current = null;
              return;
            }
            if (latest.isInteracting || !isDprSettledRef.current) {
              scheduleFrame();
              return;
            }
            const gpuDelta = Math.min(
              1.0,
              Math.max(0.001, (performance.now() - sliceStartMs) / 1000),
            );
            latest.onFrameTime?.(gpuDelta, false, sliceMeta);
            if (!completedAccumulation && latest.isVisible && !latest.isSettledQualityLocked) {
              scheduleFrame();
            } else if (completedAccumulation) {
              lastFrameTimeRef.current = null;
            }
          },
          () => {
            if (rendererSessionRef.current !== sessionToken) return;
            settledSliceInFlightRef.current = false;
            const hadPendingWake = pendingSettledWakeRef.current;
            pendingSettledWakeRef.current = false;
            const latest = propsRef.current;
            if (
              isReadyRef.current &&
              hadPendingWake &&
              latest.isVisible &&
              !latest.isSettledQualityLocked
            ) {
              scheduleFrame();
            } else if (!hadPendingWake || latest.isSettledQualityLocked) {
              lastFrameTimeRef.current = null;
            }
          },
        );
      } else {
        p.onFrameTime?.(Math.min(rawDelta, 1.0), false, sliceMeta);
        const latest = propsRef.current;
        if (!completedAccumulation && latest.isVisible && !latest.isSettledQualityLocked) {
          scheduleFrame();
        } else if (completedAccumulation) {
          lastFrameTimeRef.current = null;
        }
      }
    },
    [
      uniforms,
      historyTexNode,
      blitTexNode,
      armDprSettleTimer,
      configureViewportSize,
      flushPendingCanvasResize,
    ],
  );

  const scheduleFrame = useCallback(() => {
    if (!isReadyRef.current || !propsRef.current.isVisible || rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = window.requestAnimationFrame((timestamp) => {
      rafIdRef.current = null;
      renderFrame(timestamp);
    });
  }, [renderFrame]);
  scheduleFrameRef.current = scheduleFrame;

  const syncSizeAndDpr = useCallback((): boolean => {
    if (!isReadyRef.current || !canvasRef.current) return false;
    const p = propsRef.current;
    const effectiveSettled = isDprSettledRef.current && !p.isInteracting;
    isDprSettledRef.current = effectiveSettled;
    const targetScale = effectiveSettled
      ? (p.settledResolutionScale ?? 1)
      : (p.interactiveResolutionScale ?? 1);
    resolutionScaleRef.current = targetScale;
    if (configureViewportSize(effectiveSettled, targetScale, precisionModeRef.current === 1)) {
      // Pending canvas resize is flushed inside renderFrame right before renderer.render, so scheduling 1 rAF keeps swapchain swaps atomic.
      scheduleFrame();
      return true;
    }
    return false;
  }, [configureViewportSize, scheduleFrame]);
  syncSizeAndDprRef.current = syncSizeAndDpr;

  // Swap shader materials cleanly on Vite HMR edits without disposing across device.lost retries
  useEffect(() => {
    interactiveF32MaterialRef.current = materials.interactiveF32Mat;
    accumF32MaterialRef.current = materials.accumF32Mat;
    materialRef.current = materials.interactiveMat;
    accumMaterialRef.current = materials.accumMat;
    blitMaterialRef.current = materials.blitMat;

    if (meshRef.current) {
      meshRef.current.material =
        precisionModeRef.current === 1 ? materials.interactiveMat : materials.interactiveF32Mat;
    }

    const prev = prevMaterialsRef.current;
    if (prev !== materials) {
      prev.interactiveF32Mat.dispose?.();
      prev.accumF32Mat.dispose?.();
      prev.interactiveMat.dispose?.();
      prev.accumMat.dispose?.();
      prev.blitMat.dispose?.();
      prevMaterialsRef.current = materials;
      sampleIndexRef.current = 0;
      tileIndexRef.current = 0;
      accumValidRef.current = false;
    }
    if (isReadyRef.current) {
      scheduleFrame();
    }
  }, [materials, scheduleFrame]);

  // Dispose materials and placeholder texture first on component unmount (before renderer.dispose)
  useEffect(() => {
    return () => {
      interactiveF32MaterialRef.current.dispose?.();
      accumF32MaterialRef.current.dispose?.();
      materialRef.current.dispose?.();
      accumMaterialRef.current.dispose?.();
      blitMaterialRef.current.dispose?.();
      placeholderTex.dispose?.();
    };
  }, [placeholderTex]);

  // Reset accumulation cleanly and force immediate screen paint on fractal switch
  useEffect(() => {
    sampleIndexRef.current = 0;
    tileIndexRef.current = 0;
    activeTileCountRef.current = 1;
    accumValidRef.current = false;
    accumEpochRef.current += 1;
    screenDirtyRef.current = true;
  }, [props.fractalType]);

  // Sync initial deep-zoom precision state with parent if booting directly into df64
  useEffect(() => {
    if (precisionModeRef.current === 1) {
      onPrecisionModeChangeRef.current?.(true);
    }
  }, []);

  // Ensure any DPR settle timer armed inside renderFrame or effects is cleared on unmount
  useEffect(() => {
    return () => {
      if (dprSettleTimerRef.current !== null) {
        clearTimeout(dprSettleTimerRef.current);
        dprSettleTimerRef.current = null;
      }
    };
  }, []);

  // Initialize WebGPURenderer, ping-pong RenderTargets, pre-warming, StrictMode serialization & device.lost retry
  useEffect(() => {
    if (!canvasRef.current) return;

    lastConfiguredRef.current = null;
    appliedCanvasRef.current = null;
    pendingCanvasResizeRef.current = null;
    hasPresentedFrameRef.current = false;
    settledSliceInFlightRef.current = false;
    pendingSettledWakeRef.current = false;
    wasSettledPassRef.current = false;
    sampleStartMsRef.current = 0;
    hasWarmedAltRef.current = false;
    warmAltPipelinesRef.current = null;
    f32InteractiveReadyRef.current = false;
    f32AccumReadyRef.current = false;
    df64InteractiveReadyRef.current = false;
    df64AccumReadyRef.current = false;
    const sessionToken = ++rendererSessionRef.current;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let localRenderer: WebGPURenderer | null = null;
    let localAccumRT: [RenderTarget, RenderTarget] | null = null;
    let geometry: THREE.PlaneGeometry | null = null;

    const startRenderer = () => {
      if (!active) return;

      const initialWidth = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
      const initialHeight = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
      const initialDprBudget =
        precisionModeRef.current === 1
          ? getDeepZoomDprBudget(tierRef.current.id, tierRef.current.dprBudget)
          : tierRef.current.dprBudget;
      const initialDpr = calculateTargetDpr(
        initialWidth,
        initialHeight,
        window.devicePixelRatio,
        isDprSettledRef.current,
        resolutionScaleRef.current,
        initialDprBudget,
      );
      const preInitW = Math.max(initialWidth, Math.ceil(1 / Math.max(0.01, initialDpr)));
      const preInitH = Math.max(initialHeight, Math.ceil(1 / Math.max(0.01, initialDpr)));

      const r = new WebGPURenderer({ canvas, antialias: false, depth: false });
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      applyRendererBufferSize(r, preInitW, preInitH, initialDpr);

      localRenderer = r;
      rendererRef.current = r;

      const initTask = r.init();
      const chainPromise = initTask
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          if (initChainRef.current === chainPromise) {
            initChainRef.current = null;
          }
        });
      initChainRef.current = chainPromise;

      initTask
        .then(() => {
          const rAny = r as any;
          if (!active) {
            rAny._animation?.stop?.();
            r.dispose?.();
            return;
          }

          rAny._animation?.stop?.();

          if (rAny.backend?.isWebGLBackend) {
            isReadyRef.current = false;
            setIsReady(false);
            setIsErrorStatus(true);
            setStatusMessage('WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.');
            r.dispose?.();
            if (localRenderer === r) localRenderer = null;
            if (rendererRef.current === r) rendererRef.current = null;
            return;
          }

          initFailureCountRef.current = 0;
          setIsErrorStatus(false);

          let deviceLost = false;
          const device = rAny.backend?.device;
          if (device?.lost) {
            device.lost.then((info: any) => {
              deviceLost = true;
              if (!active || info?.reason === 'destroyed') return;
              console.warn(
                `WebGPU Device Lost: ${info?.message}. Reason: ${info?.reason}. Restarting renderer...`,
              );
              isReadyRef.current = false;
              settledSliceInFlightRef.current = false;
              pendingSettledWakeRef.current = false;
              propsRef.current.settleTimeRef.current = 0;
              if (rafIdRef.current !== null) {
                window.cancelAnimationFrame(rafIdRef.current);
                rafIdRef.current = null;
              }
              setIsReady(false);
              onAccumulationInvalidatedRef.current?.();
              setIsErrorStatus(true);
              setStatusMessage('WEBGPU DEVICE LOST. RESTARTING...');
              retryTimer = setTimeout(() => {
                if (active) setRetryCount((c) => c + 1);
              }, 1000);
            });
          }

          const detectedTier = detectGpuTier(r);
          tierRef.current = detectedTier;
          onTierDetectedRef.current?.(detectedTier);

          geometry = new THREE.PlaneGeometry(2, 2);
          const initInteractiveMat =
            precisionModeRef.current === 1
              ? materialRef.current
              : interactiveF32MaterialRef.current;
          const initAccumMat =
            precisionModeRef.current === 1
              ? accumMaterialRef.current
              : accumF32MaterialRef.current;
          const mesh = new THREE.Mesh(geometry, initInteractiveMat);
          const scene = new THREE.Scene();
          scene.add(mesh);
          const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);

          meshRef.current = mesh;
          sceneRef.current = scene;
          cameraRef.current = camera;

          const width = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
          const height = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
          const initDprBudget =
            precisionModeRef.current === 1
              ? getDeepZoomDprBudget(detectedTier.id, detectedTier.dprBudget)
              : detectedTier.dprBudget;
          const dpr = calculateTargetDpr(
            width,
            height,
            window.devicePixelRatio,
            isDprSettledRef.current,
            resolutionScaleRef.current,
            initDprBudget,
          );
          const physW = Math.max(1, Math.floor(width * dpr));
          const physH = Math.max(1, Math.floor(height * dpr));

          const safeInitW = Math.max(width, Math.ceil(1 / Math.max(0.01, dpr)));
          const safeInitH = Math.max(height, Math.ceil(1 / Math.max(0.01, dpr)));
          applyRendererBufferSize(r, safeInitW, safeInitH, dpr);
          uniforms.uniformResolution.value.set(physW, physH);

          const useFloat32 =
            detectedTier.useFloat32Accum &&
            typeof rAny.hasFeature === 'function' &&
            Boolean(rAny.hasFeature('float32-filterable'));
          const rtOptions = {
            type: useFloat32 ? THREE.FloatType : THREE.HalfFloatType,
            format: THREE.RGBAFormat,
            colorSpace: THREE.LinearSRGBColorSpace,
            depthBuffer: false,
            stencilBuffer: false,
            generateMipmaps: false,
            samples: 0,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            wrapS: THREE.ClampToEdgeWrapping,
            wrapT: THREE.ClampToEdgeWrapping,
          };
          const rt0 = new RenderTarget(physW, physH, rtOptions);
          const rt1 = new RenderTarget(physW, physH, rtOptions);
          rAny.initRenderTarget?.(rt0);
          rAny.initRenderTarget?.(rt1);
          localAccumRT = [rt0, rt1];
          accumRTRef.current = localAccumRT;
          accumRtSizeRef.current = { physW, physH };
          pingPongRef.current = 0;
          lastCompletedTargetRef.current = 0;
          sampleIndexRef.current = 0;
          tileIndexRef.current = 0;
          activeTileCountRef.current = 1;
          accumValidRef.current = false;
          screenDirtyRef.current = true;
          historyTexNode.value = rt1.texture;
          blitTexNode.value = rt0.texture;

          lastConfiguredRef.current = { width, height, dpr, physW, physH };
          appliedCanvasRef.current = { width: safeInitW, height: safeInitH, dpr };
          pendingCanvasResizeRef.current = null;
          sizeRef.current = { physW, physH };
          onDprChangeRef.current?.(dpr);

          const sessionActive = () =>
            active && !deviceLost && rendererSessionRef.current === sessionToken;
          const getScreenTarget = () => {
            r.setRenderTarget?.(null);
            return r.toneMapping !== THREE.NoToneMapping ||
              r.outputColorSpace !== THREE.LinearSRGBColorSpace
              ? (rAny._getFrameBufferTarget?.() ?? null)
              : null;
          };

          const warmAltPipelines = () => {
            if (
              hasWarmedAltRef.current ||
              !sessionActive() ||
              typeof rAny.compileAsync !== 'function' ||
              !geometry
            ) {
              return;
            }
            hasWarmedAltRef.current = true;
            const altMode: 0 | 1 = initInteractiveMat === materialRef.current ? 0 : 1;
            const altInteractiveMat =
              altMode === 0
                ? interactiveF32MaterialRef.current
                : materialRef.current;
            const altAccumMat =
              altMode === 0
                ? accumF32MaterialRef.current
                : accumMaterialRef.current;
            const markAltInteractiveReady = () => {
              if (altMode === 1) df64InteractiveReadyRef.current = true;
              else f32InteractiveReadyRef.current = true;
            };
            const markAltAccumReady = () => {
              if (altMode === 1) df64AccumReadyRef.current = true;
              else f32AccumReadyRef.current = true;
            };
            const warmMesh = new THREE.Mesh(geometry, altInteractiveMat);
            const warmScene = new THREE.Scene();
            warmScene.add(warmMesh);
            let warmRT: RenderTarget | null = null;

            (async () => {
              try {
                if (!sessionActive()) return;
                const savedDepth = rAny.depth;
                const savedTone = r.toneMapping;
                const savedColorSpace = r.outputColorSpace;

                let pInteractive: Promise<unknown> | undefined;
                try {
                  r.setRenderTarget?.(getScreenTarget());
                  pInteractive = rAny.compileAsync(warmScene, camera);
                } finally {
                  if (sessionActive()) {
                    if (savedDepth !== undefined) rAny.depth = savedDepth;
                    r.toneMapping = savedTone;
                    r.outputColorSpace = savedColorSpace;
                    r.setRenderTarget?.(null);
                  }
                }
                await pInteractive;
                if (!sessionActive()) return;
                markAltInteractiveReady();
                if (
                  isReadyRef.current &&
                  propsRef.current.isVisible &&
                  (precisionModeRef.current === altMode ||
                    (altMode === 0 && propsRef.current.forceInteractiveF32))
                ) {
                  scheduleFrame();
                }

                warmMesh.material = altAccumMat;
                warmRT = new RenderTarget(1, 1, rtOptions);
                rAny.initRenderTarget?.(warmRT);
                let pAccum: Promise<unknown> | undefined;
                const curDepth = rAny.depth;
                const curTone = r.toneMapping;
                const curColorSpace = r.outputColorSpace;
                try {
                  rAny.depth = false;
                  r.toneMapping = THREE.NoToneMapping;
                  r.outputColorSpace = THREE.LinearSRGBColorSpace;
                  r.setRenderTarget?.(warmRT);
                  pAccum = rAny.compileAsync(warmScene, camera);
                } finally {
                  if (sessionActive()) {
                    if (curDepth !== undefined) rAny.depth = curDepth;
                    r.toneMapping = curTone;
                    r.outputColorSpace = curColorSpace;
                    r.setRenderTarget?.(null);
                  }
                }
                await pAccum;
                if (!sessionActive()) return;
                markAltAccumReady();
                if (isReadyRef.current && precisionModeRef.current === altMode) {
                  lastAccumSignatureRef.current = '';
                  sampleIndexRef.current = 0;
                  tileIndexRef.current = 0;
                  accumValidRef.current = false;
                  accumEpochRef.current += 1;
                  if (
                    propsRef.current.isInteracting ||
                    !isDprSettledRef.current ||
                    !hasPresentedFrameRef.current
                  ) {
                    screenDirtyRef.current = true;
                  }
                  if (propsRef.current.isSettledQualityLocked) {
                    onAccumulationInvalidatedRef.current?.();
                  }
                  if (propsRef.current.isVisible) {
                    scheduleFrame();
                  }
                }
              } catch {
                // Non-fatal pre-warm fallback: alternate precision pipeline compiles on demand
                if (sessionActive()) {
                  markAltInteractiveReady();
                  markAltAccumReady();
                  if (isReadyRef.current && precisionModeRef.current === altMode) {
                    screenDirtyRef.current = true;
                  }
                  if (
                    isReadyRef.current &&
                    propsRef.current.isVisible &&
                    (precisionModeRef.current === altMode ||
                      (altMode === 0 && propsRef.current.forceInteractiveF32))
                  ) {
                    scheduleFrame();
                  }
                }
              } finally {
                warmScene.remove(warmMesh);
                warmRT?.dispose?.();
              }
            })();
          };

          warmAltPipelinesRef.current = warmAltPipelines;

          const markInitInteractiveReady = () => {
            if (initInteractiveMat === materialRef.current) df64InteractiveReadyRef.current = true;
            else f32InteractiveReadyRef.current = true;
          };
          const markInitAccumReady = () => {
            if (initAccumMat === accumMaterialRef.current) df64AccumReadyRef.current = true;
            else f32AccumReadyRef.current = true;
          };

          const finishReady = () => {
            if (!sessionActive()) return;
            if (typeof rAny.compileAsync !== 'function') {
              f32InteractiveReadyRef.current = true;
              f32AccumReadyRef.current = true;
              df64InteractiveReadyRef.current = true;
              df64AccumReadyRef.current = true;
            }
            isReadyRef.current = true;
            lastFrameTimeRef.current = null;
            setIsReady(true);
            scheduleFrame();
          };

          if (typeof rAny.compileAsync === 'function') {
            (async () => {
              const prevDepth = rAny.depth;
              const prevToneMapping = r.toneMapping;
              const prevColorSpace = r.outputColorSpace;
              try {
                r.setRenderTarget?.(getScreenTarget());
                mesh.material = initInteractiveMat;
                await rAny.compileAsync(scene, camera);
                if (!sessionActive()) return;
                markInitInteractiveReady();
                rAny.depth = false;
                r.toneMapping = THREE.NoToneMapping;
                r.outputColorSpace = THREE.LinearSRGBColorSpace;
                r.setRenderTarget?.(rt0);
                mesh.material = initAccumMat;
                await rAny.compileAsync(scene, camera);
                if (!sessionActive()) return;
                markInitAccumReady();
                if (prevDepth !== undefined) rAny.depth = prevDepth;
                r.toneMapping = prevToneMapping;
                r.outputColorSpace = prevColorSpace;
                r.setRenderTarget?.(getScreenTarget());
                mesh.material = blitMaterialRef.current;
                await rAny.compileAsync(scene, camera);
              } catch {
                // Non-fatal pre-warm fallback: pipeline compiles on first render
                if (sessionActive()) {
                  markInitInteractiveReady();
                  markInitAccumReady();
                }
              } finally {
                if (sessionActive()) {
                  if (prevDepth !== undefined) rAny.depth = prevDepth;
                  r.toneMapping = prevToneMapping;
                  r.outputColorSpace = prevColorSpace;
                  r.setRenderTarget?.(null);
                  mesh.material = initInteractiveMat;
                }
              }
              finishReady();
            })();
          } else {
            finishReady();
          }
        })
        .catch((err) => {
          if (!active) return;
          console.error('WebGPU Initialization Failed:', err);
          setIsErrorStatus(true);
          const hasWebGpuApi =
            typeof navigator !== 'undefined' && Boolean((navigator as { gpu?: unknown }).gpu);
          if (!hasWebGpuApi) {
            setStatusMessage('WEBGPU IS NOT AVAILABLE IN THIS BROWSER OR CONTEXT.');
            return;
          }
          initFailureCountRef.current += 1;
          if (initFailureCountRef.current > MAX_INIT_RETRIES) {
            setStatusMessage('WEBGPU INITIALIZATION FAILED. PLEASE RELOAD OR CHECK BROWSER SETTINGS.');
            return;
          }
          setStatusMessage('WEBGPU INITIALIZATION FAILED. RETRYING...');
          retryTimer = setTimeout(() => {
            if (active) setRetryCount((c) => c + 1);
          }, 3000);
        });
    };

    if (initChainRef.current !== null) {
      initChainRef.current.then(() => {
        if (active) startRenderer();
      });
    } else {
      startRenderer();
    }

    return () => {
      active = false;
      isReadyRef.current = false;
      hasPresentedFrameRef.current = false;
      appliedCanvasRef.current = null;
      pendingCanvasResizeRef.current = null;
      settledSliceInFlightRef.current = false;
      pendingSettledWakeRef.current = false;
      wasSettledPassRef.current = false;
      sampleStartMsRef.current = 0;
      lastFrameTimeRef.current = null;
      warmAltPipelinesRef.current = null;
      hasWarmedAltRef.current = false;
      f32InteractiveReadyRef.current = false;
      f32AccumReadyRef.current = false;
      df64InteractiveReadyRef.current = false;
      df64AccumReadyRef.current = false;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (localAccumRT) {
        historyTexNode.value = placeholderTex;
        blitTexNode.value = placeholderTex;
        localAccumRT[0].dispose?.();
        localAccumRT[1].dispose?.();
        if (accumRTRef.current === localAccumRT) {
          accumRTRef.current = null;
        }
        localAccumRT = null;
      }
      geometry?.dispose();
      meshRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      if (localRenderer) {
        if ((localRenderer as any)._initialized !== false) {
          localRenderer.dispose();
        } else {
          (localRenderer as any)._animation?.dispose?.();
          (localRenderer as any).backend?.dispose?.();
        }
      }
      if (rendererRef.current === localRenderer) {
        rendererRef.current = null;
      }
      setIsReady(false);
    };
  }, [retryCount, scheduleFrame, uniforms, historyTexNode, blitTexNode, placeholderTex]);

  // Register ResizeObserver, window.resize, and display DPR listeners once per ready session.
  useEffect(() => {
    if (!isReady || !canvasRef.current) return;

    const container = containerRef.current;
    const onViewportResize = () => {
      syncSizeAndDprRef.current?.();
    };
    window.addEventListener('resize', onViewportResize);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      resizeObserver = new ResizeObserver(onViewportResize);
      resizeObserver.observe(container);
    }

    let cleanupMql: (() => void) | null = null;
    const attachDprListener = () => {
      cleanupMql?.();
      cleanupMql = null;
      if (typeof window.matchMedia !== 'function') return;
      const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      const onChange = () => {
        onViewportResize();
        attachDprListener();
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onChange);
        cleanupMql = () => mql.removeEventListener('change', onChange);
      } else if (typeof (mql as any).addListener === 'function') {
        (mql as any).addListener(onChange);
        cleanupMql = () => (mql as any).removeListener(onChange);
      }
    };
    attachDprListener();

    return () => {
      window.removeEventListener('resize', onViewportResize);
      if (resizeObserver) resizeObserver.disconnect();
      cleanupMql?.();
    };
  }, [isReady]);

  // Sync interactive <-> settled DPR and 150ms settle debounce without tearing down listeners or forcing extra renders.
  useEffect(() => {
    if (!isReady) return;
    if (props.isInteracting) {
      if (dprSettleTimerRef.current !== null) {
        clearTimeout(dprSettleTimerRef.current);
        dprSettleTimerRef.current = null;
      }
      isDprSettledRef.current = false;
      syncSizeAndDprRef.current?.();
      return;
    }
    const resizedOnSync = syncSizeAndDprRef.current?.() ?? false;
    if (!isDprSettledRef.current && !isStillSmoothingRef.current) {
      if (dprSettleTimerRef.current === null) {
        armDprSettleTimer();
      }
    } else if (
      !resizedOnSync &&
      isDprSettledRef.current &&
      !propsRef.current.isSettledQualityLocked
    ) {
      scheduleFrame();
    }
  }, [
    isReady,
    props.isInteracting,
    props.interactiveResolutionScale,
    props.settledResolutionScale,
    armDprSettleTimer,
    scheduleFrame,
  ]);

  // Schedule on-demand frame whenever render-affecting uniforms or visibility change.
  useEffect(() => {
    if (props.isVisible) {
      scheduleFrame();
    } else {
      lastFrameTimeRef.current = null;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    }
  }, [
    isReady,
    props.fractalType,
    props.cameraPosition,
    props.focusDist,
    props.zoom,
    props.offset,
    props.rotation,
    props.isInteracting,
    props.interactionType,
    props.adaptiveIterations,
    props.adaptiveSettledIterations,
    props.interactiveSteps,
    props.settledSteps,
    props.interactiveEpsilon,
    props.settledEpsilon,
    props.settledTileCount,
    props.targetSettledSamples,
    props.forceInteractiveF32,
    props.slicerEnabled,
    props.slicerOffset,
    props.slicerAxis,
    props.isVisible,
    props.focalLength,
    props.parameters.qualityOffset,
    props.parameters.param1,
    props.parameters.param2,
    props.parameters.param3,
    props.parameters.baseColor,
    props.parameters.accentColor,
    props.cameraJumpId,
    scheduleFrame,
  ]);

  // Wake the loop cleanly when settled quality lock is lifted without re-triggering when it locks.
  useEffect(() => {
    if (!props.isSettledQualityLocked && props.isVisible && isReadyRef.current) {
      scheduleFrame();
    }
  }, [props.isSettledQualityLocked, props.isVisible, scheduleFrame]);

  // Deferred idle warm-up for alternate precision pipelines (2.5s after settled lock) so boot stays contention-free.
  useEffect(() => {
    if (!isReady || !props.isSettledQualityLocked || !props.isVisible || hasWarmedAltRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      if (propsRef.current.isSettledQualityLocked && propsRef.current.isVisible) {
        warmAltPipelinesRef.current?.();
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [isReady, props.isSettledQualityLocked, props.isVisible]);

  return (
    <div ref={containerRef} className="w-full h-full bg-black relative">
      <canvas
        key={retryCount}
        ref={canvasRef}
        className="w-full h-full block touch-none"
        onContextMenu={(e) => e.preventDefault()}
        onTouchStart={props.onTouchStart}
        onTouchMove={props.onTouchMove}
        onTouchEnd={props.onTouchEnd}
        onTouchCancel={props.onTouchCancel ?? props.onTouchEnd}
        onMouseDown={props.onMouseDown}
        onMouseMove={props.onMouseMove}
        onMouseUp={props.onMouseUp}
        onDoubleClick={props.onDoubleClick}
      />
      {!isReady && (
        <div
          role={isErrorStatus ? 'alert' : 'status'}
          aria-live={isErrorStatus ? 'assertive' : 'polite'}
          className="absolute inset-0 flex items-center justify-center text-white/55 text-sm font-sans tracking-widest animate-pulse motion-reduce:animate-none text-center px-4"
        >
          {statusMessage}
        </div>
      )}
    </div>
  );
}
