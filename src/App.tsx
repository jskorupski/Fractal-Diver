/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import * as THREE from 'three';
import { Code, Bug, Camera, Loader2, Share2, Check } from 'lucide-react';
import FractalCanvas from './components/FractalCanvas';
import { AnchorReticle, type AnchorReticleHandle } from './components/AnchorReticle';
import DebugPanel from './components/DebugPanel';
import { HelpDialog } from './components/HelpDialog';
import { InteractionInstructions } from './components/InteractionInstructions';
import { FractalSelector } from './components/FractalSelector';
import { SlicerToggle, SlicerPanel } from './components/SlicerControls';
import { ParameterToggle, ParameterPanel } from './components/ParameterControls';
import { FRACTAL_CONFIGS, FRACTAL_NAMES, clampFractalParams } from './constants/fractals';
import {
  usePerformanceAdaptation,
  type FrameTimeSliceMeta,
} from './hooks/usePerformanceAdaptation';
import { useFractalInteraction } from './hooks/useFractalInteraction';
import {
  type Vec3Tuple,
  type CameraUpdateInput,
  applyCameraUpdate,
  cameraToLegacy,
  computeFlyStep,
  computeOverviewTarget,
  computePrecisionMode,
  computeRollStep,
  computeStepInsideTarget,
  computeSurfaceTarget,
  getCameraBasis,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  legacyToCamera,
  resolveOrbitSession,
} from './utils/cpuFractalDE';
import { getDeepZoomDprBudget, getDprBounds } from './utils/dpr';
import type { GpuTierConfig } from './utils/gpuTier';
import { takeWallpaperScreenshot } from './utils/screenshot';
import { PWA_RELOAD_VIEW_STORAGE_KEY, setPwaReloadHooks } from './utils/pwa';
import {
  type DecodedViewHash,
  type ViewWaypoint,
  cameraNeedsGlide,
  createWaypoint,
  decodeViewHash,
  encodeViewHash,
  isWaypointDistinct,
  pushWaypoint,
} from './utils/viewHistory';

export interface FractalViewDebugUpdate {
  fractalType?: number;
  position?: [number, number, number];
  focusDist?: number;
  zoom?: number;
  offset?: [number, number, number];
  rotation?: [number, number, number, number];
  rotationEuler?: [number, number, number];
  parameters?: Partial<{
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor: string;
    accentColor: string;
  }>;
  slicer?: Partial<{
    enabled: boolean;
    offset: number;
    axis: number;
  }>;
}

export interface FractalPanelsDebugUpdate {
  paramsEnabled?: boolean;
  slicerExpanded?: boolean;
  debugExpanded?: boolean;
}

export interface FractalDiverDebugBridge {
  getState: () => {
    fractalType: number;
    isSettledQualityLocked: boolean;
    settleTime: number;
    renderCount: number;
    fps: number;
    dpr: number;
    viewportSize: { width: number; height: number };
    panels: {
      paramsEnabled: boolean;
      slicerExpanded: boolean;
      debugExpanded: boolean;
    };
    view: {
      position: [number, number, number];
      focusDist: number;
      zoom: number;
      offset: [number, number, number];
      rotation: [number, number, number, number];
      parameters: {
        qualityOffset: number;
        param1: number;
        param2: number;
        param3: number;
        baseColor?: string;
        accentColor?: string;
      };
      slicer: {
        enabled: boolean;
        offset: number;
        axis: number;
      };
    } | null;
  };
  setFractalType: (type: number) => void;
  setView: (updates: FractalViewDebugUpdate) => void;
  setPanels: (panels: FractalPanelsDebugUpdate) => void;
  resetView: (type?: number) => void;
}

declare global {
  interface Window {
    __FRACTAL_DIVER_DEBUG__?: FractalDiverDebugBridge;
  }
}

interface FractalViewState {
  position: Vec3Tuple;
  focusDist: number;
  zoom: number;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicer: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as { standalone?: boolean }).standalone,
  );
}

function clearStaleViewHash(): void {
  if (typeof window === 'undefined' || isStandaloneDisplayMode()) return;
  if (!window.location.hash.startsWith('#v=')) return;
  try {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  } catch {
    // Ignore history restrictions in sandboxed/opaque origins
  }
}

function isFiniteTuple3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function isFiniteTuple4(v: unknown): v is [number, number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 4 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    typeof v[3] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2]) &&
    Number.isFinite(v[3]) &&
    Math.hypot(v[0], v[1], v[2], v[3]) > 1e-12
  );
}

function sanitizeDebugViewUpdates(
  targetType: number,
  current: FractalViewState,
  updates: FractalViewDebugUpdate,
): {
  cameraPatch: CameraUpdateInput;
  hasCamUpdate: boolean;
  parameters?: FractalViewState['parameters'];
  slicer?: FractalViewState['slicer'];
} {
  const cameraPatch: CameraUpdateInput = {};
  if (isFiniteTuple3(updates.position)) {
    cameraPatch.position = [
      Math.max(-1e5, Math.min(1e5, updates.position[0])),
      Math.max(-1e5, Math.min(1e5, updates.position[1])),
      Math.max(-1e5, Math.min(1e5, updates.position[2])),
    ];
  }
  if (typeof updates.focusDist === 'number' && Number.isFinite(updates.focusDist) && updates.focusDist > 0) {
    cameraPatch.focusDist = updates.focusDist;
  }
  if (typeof updates.zoom === 'number' && Number.isFinite(updates.zoom) && updates.zoom > 0) {
    cameraPatch.zoom = updates.zoom;
  }
  if (isFiniteTuple3(updates.offset)) {
    cameraPatch.offset = [
      Math.max(-1e5, Math.min(1e5, updates.offset[0])),
      Math.max(-1e5, Math.min(1e5, updates.offset[1])),
      Math.max(-1e5, Math.min(1e5, updates.offset[2])),
    ];
  }
  if (isFiniteTuple4(updates.rotation)) {
    cameraPatch.rotation = updates.rotation;
  }
  if (isFiniteTuple3(updates.rotationEuler)) {
    cameraPatch.rotationEuler = updates.rotationEuler;
  }

  const hasCamUpdate = Object.keys(cameraPatch).length > 0;

  let parameters: FractalViewState['parameters'] | undefined;
  if (updates.parameters && typeof updates.parameters === 'object') {
    const p = updates.parameters;
    const clamped = clampFractalParams(targetType, {
      param1: p.param1 !== undefined ? p.param1 : current.parameters.param1,
      param2: p.param2 !== undefined ? p.param2 : current.parameters.param2,
      param3: p.param3 !== undefined ? p.param3 : current.parameters.param3,
    });
    const nextQuality =
      typeof p.qualityOffset === 'number' && Number.isFinite(p.qualityOffset)
        ? Math.max(-8, Math.min(8, p.qualityOffset))
        : current.parameters.qualityOffset;
    parameters = {
      ...current.parameters,
      qualityOffset: nextQuality,
      param1: clamped.param1,
      param2: clamped.param2,
      param3: clamped.param3,
      ...(typeof p.baseColor === 'string' && HEX_COLOR_RE.test(p.baseColor)
        ? { baseColor: p.baseColor }
        : {}),
      ...(typeof p.accentColor === 'string' && HEX_COLOR_RE.test(p.accentColor)
        ? { accentColor: p.accentColor }
        : {}),
    };
  }

  let slicer: FractalViewState['slicer'] | undefined;
  if (updates.slicer && typeof updates.slicer === 'object') {
    const s = updates.slicer;
    slicer = {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : current.slicer.enabled,
      axis:
        s.axis === 0 || s.axis === 1 || s.axis === 2
          ? s.axis
          : current.slicer.axis,
      offset:
        typeof s.offset === 'number' && Number.isFinite(s.offset)
          ? Math.max(-2, Math.min(2, s.offset))
          : current.slicer.offset,
    };
  }

  return { cameraPatch, hasCamUpdate, parameters, slicer };
}

function isValidFractalType(type: unknown): type is number {
  return (
    typeof type === 'number' &&
    Number.isInteger(type) &&
    Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, String(type))
  );
}

const SHARE_UI: Record<'idle' | 'copied' | 'shared' | 'failed', readonly [string, string]> = {
  idle: ['Share', 'Share view link'],
  copied: ['Copied', 'Copied shareable view link'],
  shared: ['Shared', 'Shared view link'],
  failed: ['Link Ready', 'Copy failed — view link ready'],
};

function getCpuNavIterations(fractalType: number, interactiveIters?: number): number {
  const config = FRACTAL_CONFIGS[String(fractalType)];
  const settledBaseline =
    config?.defaultSettledIterations ?? config?.defaultInteractiveIterations ?? 10;
  return Math.max(interactiveIters ?? settledBaseline, settledBaseline);
}

function resolveViewInside(
  fractalType: number,
  cam: {
    position: Vec3Tuple;
    focusDist: number;
    rotation: THREE.Quaternion | readonly [number, number, number, number];
  },
  parameters: FractalViewState['parameters'],
  slicer: FractalViewState['slicer'],
  baseIters?: number,
): boolean {
  const rot = Array.isArray(cam.rotation)
    ? new THREE.Quaternion(cam.rotation[0], cam.rotation[1], cam.rotation[2], cam.rotation[3]).normalize()
    : (cam.rotation as THREE.Quaternion);
  return resolveOrbitSession(
    fractalType,
    { position: cam.position, focusDist: cam.focusDist, rotation: rot },
    parameters,
    getCpuNavIterations(fractalType, baseIters),
    slicer,
  ).isInside;
}

function buildDefaultViewState(configKey: string): FractalViewState {
  const config = FRACTAL_CONFIGS[configKey];
  const rot = new THREE.Quaternion().setFromEuler(config.rotation);
  const cam = legacyToCamera({
    zoom: config.zoom,
    offset: new THREE.Vector3(...config.offset),
    rotation: rot,
  });
  const legacy = cameraToLegacy(cam);
  return {
    position: cam.position,
    focusDist: cam.focusDist,
    zoom: legacy.zoom,
    offset: legacy.offset,
    rotation: legacy.rotation,
    parameters: { qualityOffset: 0, ...config.parameters },
    slicer: { ...config.slicer },
  };
}

/**
 * Main Application Component.
 * Manages per-fractal canonical/legacy camera views, hardware tier detection,
 * closed-loop performance adaptation, progressive slice locking, and debug automation.
 */
export default function App() {
  const initialBootRef = useRef<DecodedViewHash | null | undefined>(undefined);
  const bootedFromSessionRef = useRef<boolean>(false);
  if (initialBootRef.current === undefined) {
    let decoded: DecodedViewHash | null = null;
    if (typeof window !== 'undefined') {
      try {
        const saved = window.sessionStorage?.getItem(PWA_RELOAD_VIEW_STORAGE_KEY);
        if (saved) {
          decoded = decodeViewHash(saved);
          if (decoded) bootedFromSessionRef.current = true;
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
      if (!decoded) {
        decoded = decodeViewHash(window.location.hash);
      }
    }
    initialBootRef.current = decoded;
  }
  const bootView = initialBootRef.current;

  const [fractalType, setFractalType] = useState<number>(() => bootView?.fractalType ?? 0);

  const [fractalViews, setFractalViews] = useState<Record<number, FractalViewState>>(() => {
    const initial: Record<number, FractalViewState> = {};
    Object.keys(FRACTAL_CONFIGS).forEach((key) => {
      initial[parseInt(key, 10)] = buildDefaultViewState(key);
    });
    if (bootView && initial[bootView.fractalType]) {
      initial[bootView.fractalType] = {
        ...bootView.view,
      };
    }
    return initial;
  });

  // UI Panel & Navigation UX states
  const [paramsEnabled, setParamsEnabled] = useState<boolean>(false);
  const [draggingParam, setDraggingParam] = useState<string | null>(null);
  const [slicerExpanded, setSlicerExpanded] = useState<boolean>(() => {
    const sl = bootView ? bootView.view.slicer : FRACTAL_CONFIGS['0']?.slicer;
    return !sl?.enabled;
  });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [debugExpanded, setDebugExpanded] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [viewHistory, setViewHistory] = useState<ViewWaypoint[]>([]);
  const [cameraJumpId, setCameraJumpId] = useState<number>(0);
  const [keyboardDragResetNonce, setKeyboardDragResetNonce] = useState<number>(0);
  const [activeDf64, setActiveDf64] = useState<boolean>(false);
  const [isInsideFractal, setIsInsideFractal] = useState<boolean>(() =>
    bootView
      ? resolveViewInside(
          bootView.fractalType,
          bootView.view,
          bootView.view.parameters,
          bootView.view.slicer,
        )
      : false,
  );
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'shared' | 'failed'>('idle');
  const [fallbackShareUrl, setFallbackShareUrl] = useState<string | null>(null);
  const [copyAnnouncement, setCopyAnnouncement] = useState<string>('');

  // Interaction, tier, and visibility states
  const [isInteracting, setIsInteracting] = useState<boolean>(false);
  const isInteractingRef = useRef<boolean>(false);
  isInteractingRef.current = isInteracting;
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  isTransitioningRef.current = isTransitioning;
  const [interactionType, setInteractionType] = useState<number>(0);
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isSettledQualityLocked, setIsSettledQualityLocked] = useState<boolean>(false);
  const [tierInfo, setTierInfo] = useState<GpuTierConfig | null>(null);
  const [devicePixelRatio, setDevicePixelRatio] = useState<number>(() =>
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  );
  const [viewportSize, setViewportSize] = useState(() => ({
    width: window.innerWidth || 1,
    height: window.innerHeight || 1,
  }));

  // Refs for tracking state across frames without triggering re-renders
  const containerRef = useRef<HTMLElement>(null);
  const reticleRef = useRef<AnchorReticleHandle | null>(null);
  const shareButtonRef = useRef<HTMLButtonElement | null>(null);
  const fallbackShareInputRef = useRef<HTMLInputElement | null>(null);
  const captureOverlayRef = useRef<HTMLDivElement | null>(null);
  const preCaptureFocusRef = useRef<HTMLElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const captureErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const isSharingRef = useRef<boolean>(false);
  const prevIsDraggingRef = useRef<boolean>(false);
  const lastAnnouncementRef = useRef<string>('');
  const viewHistoryRef = useRef<ViewWaypoint[]>(viewHistory);
  viewHistoryRef.current = viewHistory;
  const isCapturingRef = useRef<boolean>(isCapturing);
  isCapturingRef.current = isCapturing;
  const settleTimeRef = useRef<number>(0);
  const lastFlyWaypointTimeRef = useRef<number>(0);
  const lastRollWaypointTimeRef = useRef<number>(0);
  const renderCountRef = useRef<number>(0);
  const fpsRef = useRef<number>(0);
  const dprRef = useRef<number>(1);
  const tileCountRef = useRef<number>(1);
  const lastFpsTimeRef = useRef<number>(0);
  const framesSinceLastFpsRef = useRef<number>(0);

  // --- Performance Adaptation ---
  const precisionHysteresisRef = useRef<Record<number, 0 | 1>>({});
  const activeInteracting = isInteracting || isDragging || isTransitioning;
  const currentView = fractalViews[fractalType];
  const prevPrecisionMode = precisionHysteresisRef.current[fractalType] ?? 0;
  const precisionDemand = currentView
    ? currentView.zoom *
      Math.max(
        1.0,
        Math.abs(currentView.position[0]),
        Math.abs(currentView.position[1]),
        Math.abs(currentView.position[2]),
      )
    : 1;
  const resolvedPrecisionMode = currentView
    ? computePrecisionMode(currentView.position, currentView.zoom, prevPrecisionMode)
    : 0;
  useEffect(() => {
    precisionHysteresisRef.current[fractalType] = resolvedPrecisionMode;
  }, [fractalType, resolvedPrecisionMode]);
  const targetIsDeepZoom = resolvedPrecisionMode === 1;
  const isDeepZoom = targetIsDeepZoom || activeDf64;
  const activeDprBudget =
    tierInfo && isDeepZoom
      ? getDeepZoomDprBudget(tierInfo.id, tierInfo.dprBudget)
      : tierInfo?.dprBudget;

  const interactiveDprBounds = getDprBounds(
    viewportSize.width,
    viewportSize.height,
    devicePixelRatio,
    false,
    activeDprBudget,
  );
  const settledDprBounds = getDprBounds(
    viewportSize.width,
    viewportSize.height,
    devicePixelRatio,
    true,
    activeDprBudget,
  );
  const minInteractiveScale = interactiveDprBounds.minDpr / interactiveDprBounds.maxDpr;
  const minSettledScale = settledDprBounds.minDpr / settledDprBounds.maxDpr;

  const {
    interactiveResolutionScale,
    settledResolutionScale,
    interactiveSteps,
    settledSteps,
    interactiveEpsilon,
    settledEpsilon,
    interactiveIterations,
    settledIterations,
    settledTileCount,
    targetSettledSamples,
    forceInteractiveF32,
    onFrameTime,
    overrideKnobs,
    resetKnobs,
    resetSettledTiles,
  } = usePerformanceAdaptation(fractalType, activeInteracting, {
    minInteractiveScale,
    minSettledScale,
    ...(tierInfo
      ? {
          tierId: tierInfo.id,
          interactiveTargetMs: tierInfo.interactiveTargetMs,
          sliceBudgetMs: tierInfo.sliceBudgetMs,
          maxTileCount: tierInfo.maxTileCount,
          defaultSettledSamples: tierInfo.defaultSettledSamples,
          allowInteractiveF32Fallback: tierInfo.allowInteractiveF32Fallback,
          isDeepZoom,
          zoom: currentView?.zoom,
          precisionDemand,
        }
      : {}),
  });

  const showNavNotice = useCallback((msg: string) => {
    if (navNoticeTimerRef.current !== null) {
      clearTimeout(navNoticeTimerRef.current);
    }
    setNavNotice(msg);
    navNoticeTimerRef.current = setTimeout(() => {
      navNoticeTimerRef.current = null;
      if (isMountedRef.current) setNavNotice(null);
    }, 2200);
  }, []);

  const showCaptureError = useCallback((msg: string) => {
    if (captureErrorTimerRef.current !== null) {
      clearTimeout(captureErrorTimerRef.current);
    }
    setCaptureError(msg);
    captureErrorTimerRef.current = setTimeout(() => {
      captureErrorTimerRef.current = null;
      if (isMountedRef.current) setCaptureError(null);
    }, 5000);
  }, []);

  const resetTilesAndRef = useCallback(() => {
    tileCountRef.current = 1;
    resetSettledTiles();
  }, [resetSettledTiles]);

  /**
   * Updates the current fractal view state while keeping canonical & legacy camera views synced.
   */
  const updateCurrentView = useCallback(
    (
      updates: Partial<{
        position: Vec3Tuple;
        focusDist: number;
        zoom: number;
        offset: THREE.Vector3;
        rotation: THREE.Quaternion;
        parameters: Partial<{
          qualityOffset: number;
          param1: number;
          param2: number;
          param3: number;
          baseColor: string;
          accentColor: string;
        }>;
        slicer: Partial<{ enabled: boolean; offset: number; axis: number }>;
      }>,
    ) => {
      clearStaleViewHash();
      if (updates.parameters || updates.slicer) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }

      const hasCamChange =
        updates.position !== undefined ||
        updates.focusDist !== undefined ||
        updates.zoom !== undefined ||
        updates.offset !== undefined ||
        updates.rotation !== undefined;

      const curSnap = fractalViewsRef.current[fractalType];
      if (curSnap) {
        const snapCam = hasCamChange
          ? applyCameraUpdate(curSnap, {
              position: updates.position,
              focusDist: updates.focusDist,
              zoom: updates.zoom,
              offset: updates.offset,
              rotation: updates.rotation,
            })
          : null;
        fractalViewsRef.current = {
          ...fractalViewsRef.current,
          [fractalType]: {
            ...curSnap,
            ...(snapCam ?? {}),
            parameters: updates.parameters
              ? { ...curSnap.parameters, ...updates.parameters }
              : curSnap.parameters,
            slicer: updates.slicer ? { ...curSnap.slicer, ...updates.slicer } : curSnap.slicer,
          },
        };
      }

      setFractalViews((prev) => {
        const current = prev[fractalType];
        const nextCam = hasCamChange
          ? applyCameraUpdate(current, {
              position: updates.position,
              focusDist: updates.focusDist,
              zoom: updates.zoom,
              offset: updates.offset,
              rotation: updates.rotation,
            })
          : null;

        const next = {
          ...prev,
          [fractalType]: {
            ...current,
            ...(nextCam ?? {}),
            parameters: updates.parameters
              ? { ...current.parameters, ...updates.parameters }
              : current.parameters,
            slicer: updates.slicer ? { ...current.slicer, ...updates.slicer } : current.slicer,
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [fractalType],
  );

  /**
   * Enters interactive mode for programmatic camera transitions (fractal switch, view reset, or
   * debug camera jump) so camera damping glides at interactive quality/DPR before settling.
   */
  const startCameraTransition = useCallback(() => {
    const epoch = ++transitionEpochRef.current;
    settleTimeRef.current = 0;
    isTransitioningRef.current = true;
    setIsTransitioning(true);
    setIsSettledQualityLocked(false);
    if (transitionTimerRef.current !== null) {
      clearTimeout(transitionTimerRef.current);
    }
    transitionTimerRef.current = setTimeout(() => {
      transitionTimerRef.current = null;
      if (isMountedRef.current && transitionEpochRef.current === epoch && isTransitioningRef.current) {
        isTransitioningRef.current = false;
        setIsTransitioning(false);
      }
    }, 2500);
  }, []);

  /**
   * Unlocks settled quality cleanly when an accumulation buffer is invalidated (e.g. physical resize).
   */
  const handleAccumulationInvalidated = useCallback(() => {
    settleTimeRef.current = 0;
    setIsSettledQualityLocked(false);
    resetTilesAndRef();
  }, [resetTilesAndRef]);

  const pushViewToHistory = useCallback((targetType: number, snapView?: FractalViewState) => {
    if (!snapView) return;
    const wp = createWaypoint(targetType, snapView);
    const nextStack = pushWaypoint(viewHistoryRef.current, wp);
    if (nextStack !== viewHistoryRef.current) {
      viewHistoryRef.current = nextStack;
      setViewHistory(nextStack);
    }
  }, []);

  const handleGestureWaypoint = useCallback(
    (snapView: any) => {
      pushViewToHistory(fractalType, snapView);
    },
    [fractalType, pushViewToHistory]
  );

  const handleReticleCue = useCallback(
    (x: number, y: number, kind: 'dive' | 'phase' | 'surface') => {
      reticleRef.current?.show(x, y, kind);
    },
    [],
  );

  const interactiveIterationsRef = useRef<number>(interactiveIterations);
  interactiveIterationsRef.current = interactiveIterations;
  const fractalTypeRef = useRef(fractalType);
  fractalTypeRef.current = fractalType;
  const fractalViewsRef = useRef(fractalViews);
  fractalViewsRef.current = fractalViews;

  const commitSurfaceCam = useCallback(
    (
      curType: number,
      curView: FractalViewState,
      targetCam: { position: Vec3Tuple; focusDist: number; rotation: THREE.Quaternion },
      baseIters: number,
      rx: number,
      ry: number,
    ) => {
      clearStaleViewHash();
      pushViewToHistory(curType, curView);
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      setIsInsideFractal(
        resolveViewInside(curType, targetCam, curView.parameters, curView.slicer, baseIters),
      );
      reticleRef.current?.show(rx, ry, 'surface');
      const nextSnap = {
        ...curView,
        ...applyCameraUpdate(curView, targetCam),
      };
      fractalViewsRef.current = {
        ...fractalViewsRef.current,
        [curType]: nextSnap,
      };
      setFractalViews((prev) => {
        const current = prev[curType];
        if (!current) return prev;
        const next = {
          ...prev,
          [curType]: {
            ...current,
            ...applyCameraUpdate(current, targetCam),
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [pushViewToHistory, startCameraTransition],
  );

  const handleSurfaceOneLevel = useCallback(
    (screenX?: number, screenY?: number) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const targetCam = computeSurfaceTarget(
        curType,
        curView,
        curView.parameters,
        baseIters,
        curView.slicer,
      );
      if (!targetCam) return;
      const rx =
        typeof screenX === 'number' && Number.isFinite(screenX)
          ? screenX
          : (viewportSizeRef.current?.width ?? window.innerWidth ?? 800) * 0.5;
      const ry =
        typeof screenY === 'number' && Number.isFinite(screenY)
          ? screenY
          : (viewportSizeRef.current?.height ?? window.innerHeight ?? 600) * 0.5;
      commitSurfaceCam(curType, curView, targetCam, baseIters, rx, ry);
    },
    [commitSurfaceCam],
  );

  const handleSurfaceToOverview = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const targetCam = computeOverviewTarget(curType, curView, curView.slicer);
    if (!targetCam) return;
    const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
    commitSurfaceCam(
      curType,
      curView,
      targetCam,
      baseIters,
      (viewportSizeRef.current?.width ?? window.innerWidth ?? 800) * 0.5,
      (viewportSizeRef.current?.height ?? window.innerHeight ?? 600) * 0.5,
    );
  }, [commitSurfaceCam]);

  const handleStepInside = useCallback(
    (screenX?: number, screenY?: number, rayDir?: THREE.Vector3) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const allowOriginFallback = rayDir === undefined;
      const targetRay = rayDir ?? getCameraBasis(curView.rotation).forward;
      const result = computeStepInsideTarget(
        curType,
        curView,
        targetRay,
        curView.parameters,
        baseIters,
        curView.slicer,
        { allowOriginFallback },
      );
      if (!result) {
        showNavNotice('Aim at fractal to step inside');
        return;
      }

      clearStaleViewHash();
      pushViewToHistory(curType, curView);
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      const nextSlicer = result.disableSlicer
        ? { ...curView.slicer, enabled: false }
        : curView.slicer;
      setIsInsideFractal(
        resolveViewInside(curType, result.cam, curView.parameters, nextSlicer, baseIters),
      );
      const rx =
        typeof screenX === 'number' && Number.isFinite(screenX)
          ? screenX
          : (viewportSizeRef.current?.width ?? window.innerWidth ?? 800) * 0.5;
      const ry =
        typeof screenY === 'number' && Number.isFinite(screenY)
          ? screenY
          : (viewportSizeRef.current?.height ?? window.innerHeight ?? 600) * 0.5;
      reticleRef.current?.show(rx, ry, 'phase');
      const nextSnap = {
        ...curView,
        ...applyCameraUpdate(curView, result.cam),
        slicer: nextSlicer,
      };
      fractalViewsRef.current = {
        ...fractalViewsRef.current,
        [curType]: nextSnap,
      };
      setFractalViews((prev) => {
        const current = prev[curType];
        if (!current) return prev;
        const next = {
          ...prev,
          [curType]: {
            ...current,
            ...applyCameraUpdate(current, result.cam),
            slicer: result.disableSlicer
              ? { ...current.slicer, enabled: false }
              : current.slicer,
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [pushViewToHistory, showNavNotice, startCameraTransition],
  );

  const handleStepInsideClick = useCallback(() => {
    handleStepInside();
  }, [handleStepInside]);

  const handleSurfaceOneLevelClick = useCallback(() => {
    handleSurfaceOneLevel();
  }, [handleSurfaceOneLevel]);

  const setFractalViewsFromInteraction = useCallback<
    React.Dispatch<React.SetStateAction<Record<number, FractalViewState>>>
  >((action) => {
    clearStaleViewHash();
    setFractalViews((prev) => {
      const next = typeof action === 'function' ? action(prev) : action;
      if (next !== prev) {
        fractalViewsRef.current = next;
      }
      return next;
    });
  }, []);

  // --- Interaction Logic ---
  const {
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleWheel,
    handleDoubleClick,
    lastActualMoveTimeRef,
  } = useFractalInteraction({
    fractalType,
    isInteracting,
    isInside: isInsideFractal,
    setIsInteracting,
    setInteractionType,
    updateCurrentView,
    setFractalViews: setFractalViewsFromInteraction,
    settleTimeRef,
    setIsSettledQualityLocked,
    containerRef,
    adaptiveIterations: getCpuNavIterations(fractalType, interactiveIterations),
    currentView,
    onGestureWaypoint: handleGestureWaypoint,
    onBeforeDive: handleGestureWaypoint,
    onStartTransition: startCameraTransition,
    onReticleCue: handleReticleCue,
    onSurfaceOneLevel: handleSurfaceOneLevel,
    onStepInsideAt: (x, y, dRay) => handleStepInside(x, y, dRay),
    onInteriorChange: setIsInsideFractal,
    cameraJumpId: cameraJumpId + keyboardDragResetNonce,
  });

  const handleFlyStep = useCallback(
    (directionSign: 1 | -1, isRepeat: boolean) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const result = computeFlyStep(
        curType,
        curView,
        directionSign,
        0.22,
        curView.parameters,
        baseIters,
        curView.slicer,
      );
      if (!result) return;
      clearStaleViewHash();
      const now = performance.now();
      if (!isRepeat && now - lastFlyWaypointTimeRef.current > 800) {
        pushViewToHistory(curType, curView);
        lastFlyWaypointTimeRef.current = now;
      }
      startCameraTransition();
      lastActualMoveTimeRef.current = now;
      if (isInteractingRef.current) {
        setKeyboardDragResetNonce((n) => n + 1);
      }
      setIsInsideFractal(result.isInside);
      const nextSnap = {
        ...curView,
        ...applyCameraUpdate(curView, result.cam),
      };
      fractalViewsRef.current = {
        ...fractalViewsRef.current,
        [curType]: nextSnap,
      };
      setFractalViews((prev) => {
        const current = prev[curType];
        if (!current) return prev;
        const next = {
          ...prev,
          [curType]: {
            ...current,
            ...applyCameraUpdate(current, {
              position: result.cam.position,
              focusDist: result.cam.focusDist,
              rotation: current.rotation,
            }),
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [lastActualMoveTimeRef, pushViewToHistory, startCameraTransition],
  );

  const handleRollStep = useCallback(
    (directionSign: 1 | -1, isRepeat: boolean) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      clearStaleViewHash();
      const nextCam = computeRollStep(curView, directionSign, 0.12);
      const now = performance.now();
      if (!isRepeat && now - lastRollWaypointTimeRef.current > 800) {
        pushViewToHistory(curType, curView);
        lastRollWaypointTimeRef.current = now;
      }
      startCameraTransition();
      lastActualMoveTimeRef.current = now;
      if (isInteractingRef.current) {
        setKeyboardDragResetNonce((n) => n + 1);
      }
      const nextSnap = {
        ...curView,
        ...applyCameraUpdate(curView, nextCam),
      };
      fractalViewsRef.current = {
        ...fractalViewsRef.current,
        [curType]: nextSnap,
      };
      setFractalViews((prev) => {
        const current = prev[curType];
        if (!current) return prev;
        const rolled = computeRollStep(current, directionSign, 0.12);
        const next = {
          ...prev,
          [curType]: {
            ...current,
            ...applyCameraUpdate(current, {
              position: current.position,
              focusDist: current.focusDist,
              rotation: rolled.rotation,
            }),
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [lastActualMoveTimeRef, pushViewToHistory, startCameraTransition],
  );

  const restoreDecodedView = useCallback(
    (
      targetType: number,
      nextView: {
        position: Vec3Tuple;
        focusDist: number;
        rotation: THREE.Quaternion | readonly [number, number, number, number];
        parameters: FractalViewState['parameters'];
        slicer: FractalViewState['slicer'];
      }
    ) => {
      if (!Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, String(targetType))) return;
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      const rotQuat = Array.isArray(nextView.rotation)
        ? new THREE.Quaternion(
            nextView.rotation[0],
            nextView.rotation[1],
            nextView.rotation[2],
            nextView.rotation[3]
          ).normalize()
        : (nextView.rotation as THREE.Quaternion).clone().normalize();

      const needsGlide =
        targetType !== curType ||
        !curView ||
        cameraNeedsGlide(curView, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        });

      if (needsGlide) {
        startCameraTransition();
        setCameraJumpId((n) => n + 1);
      } else {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }

      if (targetType !== curType) {
        fractalTypeRef.current = targetType;
        setFractalType(targetType);
        setSlicerExpanded(!nextView.slicer.enabled);
      } else if (nextView.slicer.enabled && !curView?.slicer.enabled) {
        setSlicerExpanded(true);
      }
      setIsInsideFractal(
        resolveViewInside(
          targetType,
          { position: nextView.position, focusDist: nextView.focusDist, rotation: rotQuat },
          nextView.parameters,
          nextView.slicer,
        ),
      );

      const curSnap = fractalViewsRef.current[targetType];
      if (curSnap) {
        const syncedSnap = applyCameraUpdate(curSnap, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        });
        fractalViewsRef.current = {
          ...fractalViewsRef.current,
          [targetType]: {
            ...curSnap,
            ...syncedSnap,
            parameters: { ...nextView.parameters },
            slicer: { ...nextView.slicer },
          },
        };
      }

      setFractalViews((prev) => {
        const existing = prev[targetType];
        if (!existing) return prev;
        const synced = applyCameraUpdate(existing, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        });
        const next = {
          ...prev,
          [targetType]: {
            ...existing,
            ...synced,
            parameters: { ...nextView.parameters },
            slicer: { ...nextView.slicer },
          },
        };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [startCameraTransition]
  );

  const handleStepBack = useCallback(() => {
    const stack = viewHistoryRef.current;
    if (stack.length === 0) return;
    const wp = stack[stack.length - 1];
    const nextStack = stack.slice(0, -1);
    viewHistoryRef.current = nextStack;
    setViewHistory(nextStack);
    clearStaleViewHash();
    restoreDecodedView(wp.fractalType, wp);
  }, [restoreDecodedView]);

  /**
   * Resets the camera view and slicer to the default configuration, saving current view first.
   */
  const resetView = useCallback(() => {
    const configKey = fractalType.toString();
    const config = FRACTAL_CONFIGS[configKey];
    if (config) {
      const curView = fractalViewsRef.current[fractalType];
      if (
        curView &&
        isWaypointDistinct(
          createWaypoint(fractalType, curView),
          createWaypoint(fractalType, buildDefaultViewState(configKey))
        )
      ) {
        pushViewToHistory(fractalType, curView);
      }
      setIsInsideFractal(false);
      resetTilesAndRef();
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      updateCurrentView({
        zoom: config.zoom,
        offset: new THREE.Vector3(...config.offset),
        rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        parameters: { qualityOffset: 0, ...config.parameters },
        slicer: { ...config.slicer },
      });
    }
  }, [fractalType, pushViewToHistory, resetTilesAndRef, startCameraTransition, updateCurrentView]);

  const handleCopyShareLink = useCallback(async () => {
    if (isSharingRef.current) return;
    const activeType = fractalTypeRef.current;
    const activeView = fractalViewsRef.current[activeType];
    if (!activeView) return;

    isSharingRef.current = true;
    try {
      const hash = encodeViewHash(activeType, activeView);
      const win = typeof window !== 'undefined' ? window : null;
      const shareUrl = win ? `${win.location.origin}${win.location.pathname}${hash}` : hash;

      const announceShare = (nextState: 'copied' | 'shared' | 'failed', message: string) => {
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        setShareState(nextState);
        const msg = message === lastAnnouncementRef.current ? `${message}\u00A0` : message;
        lastAnnouncementRef.current = msg;
        setCopyAnnouncement(msg);
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          if (!isMountedRef.current) return;
          setShareState('idle');
          setCopyAnnouncement('');
        }, 2000);
      };

      const isStandalone = isStandaloneDisplayMode();

      if (win && !isStandalone) {
        try {
          win.history.replaceState(null, '', `${win.location.pathname}${hash}`);
        } catch {
          // Ignore history restrictions in sandboxed/opaque origins
        }
      }

      if (typeof navigator.share === 'function' && win?.matchMedia?.('(pointer: coarse)').matches) {
        try {
          await navigator.share({
            title: `Fractal Diver — ${FRACTAL_NAMES[String(activeType)] ?? '3D Fractal'}`,
            url: shareUrl,
          });
          if (!isMountedRef.current) return;
          setFallbackShareUrl(null);
          announceShare('shared', 'Shared');
          return;
        } catch (err) {
          if (!isMountedRef.current || (err as { name?: string } | null)?.name === 'AbortError') {
            return;
          }
        }
      }

      let ok = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(shareUrl);
          ok = true;
        }
      } catch {
        ok = false;
      }

      if (!isMountedRef.current) return;

      if (!ok) {
        const prevActive = document.activeElement as HTMLElement | null;
        const field = document.createElement('textarea');
        try {
          field.value = shareUrl;
          field.setAttribute('readonly', '');
          field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
          document.body.append(field);
          field.select();
          ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        } catch {
          ok = false;
        } finally {
          field.remove();
          if (ok) {
            const restoreTarget = shareButtonRef.current ?? prevActive;
            if (restoreTarget && restoreTarget.isConnected && typeof restoreTarget.focus === 'function') {
              restoreTarget.focus();
            }
          }
        }
      }

      if (ok) {
        setFallbackShareUrl(null);
        announceShare('copied', 'Copied');
      } else {
        setFallbackShareUrl(shareUrl);
        announceShare('failed', 'Copy failed');
      }
    } finally {
      isSharingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!fallbackShareUrl) return;
    fallbackShareInputRef.current?.focus();
    fallbackShareInputRef.current?.select();
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFallbackShareUrl(null);
        shareButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [fallbackShareUrl]);

  useEffect(() => {
    isMountedRef.current = true;
    if (bootedFromSessionRef.current && typeof window !== 'undefined') {
      try {
        window.sessionStorage?.removeItem(PWA_RELOAD_VIEW_STORAGE_KEY);
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
    setPwaReloadHooks({
      canReload: () => !isCapturingRef.current,
      beforeReload: () => {
        const activeType = fractalTypeRef.current;
        const activeView = fractalViewsRef.current[activeType];
        if (!activeView || typeof window === 'undefined') return;
        try {
          const hash = encodeViewHash(activeType, activeView);
          window.sessionStorage?.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, hash);
        } catch {
          // Ignore sessionStorage quota/security errors
        }
      },
    });
    return () => {
      isMountedRef.current = false;
      setPwaReloadHooks(null);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (navNoticeTimerRef.current !== null) {
        clearTimeout(navNoticeTimerRef.current);
        navNoticeTimerRef.current = null;
      }
      if (captureErrorTimerRef.current !== null) {
        clearTimeout(captureErrorTimerRef.current);
        captureErrorTimerRef.current = null;
      }
      if (transitionTimerRef.current !== null) {
        clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const decoded = decodeViewHash(window.location.hash);
      if (!decoded) return;
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (
        curView &&
        isWaypointDistinct(
          createWaypoint(curType, curView),
          createWaypoint(decoded.fractalType, decoded.view)
        )
      ) {
        pushViewToHistory(curType, curView);
      }
      restoreDecodedView(decoded.fractalType, decoded.view);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [pushViewToHistory, restoreDecodedView]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCapturingRef.current) {
        if (e.key === 'Tab') {
          e.preventDefault();
        }
        return;
      }
      const keyLower = e.key.toLowerCase();
      const noMods = !e.metaKey && !e.ctrlKey && !e.altKey;
      const isHelpKey = e.key === '?' && noMods;
      const isBackKey =
        (e.key === 'Backspace' && noMods) ||
        (e.key === 'ArrowLeft' && e.altKey && !e.metaKey && !e.ctrlKey);
      const isSurfaceKey = (e.key === '-' || e.key === '[') && noMods;
      const isOverviewKey = e.key === '0' && noMods;
      const isInsideKey = keyLower === 'i' && noMods && !e.shiftKey;
      const isFlyFwdKey = (keyLower === 'w' || e.key === 'ArrowUp') && noMods && !e.shiftKey;
      const isFlyBackKey = (keyLower === 's' || e.key === 'ArrowDown') && noMods && !e.shiftKey;
      const isRollLeftKey = keyLower === 'q' && noMods && !e.shiftKey;
      const isRollRightKey = keyLower === 'e' && noMods && !e.shiftKey;
      if (
        !isHelpKey &&
        !isBackKey &&
        !isSurfaceKey &&
        !isOverviewKey &&
        !isInsideKey &&
        !isFlyFwdKey &&
        !isFlyBackKey &&
        !isRollLeftKey &&
        !isRollRightKey
      ) {
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        ((typeof target.matches === 'function' &&
          target.matches('input, textarea, select, [role="combobox"], [contenteditable="true"]')) ||
          (typeof target.closest === 'function' &&
            Boolean(target.closest('[contenteditable="true"]'))))
      ) {
        return;
      }
      if (document.querySelector('[role="listbox"]')) return;
      if (isHelpKey) {
        if (e.repeat) return;
        e.preventDefault();
        setHelpOpen((prev) => !prev);
        return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (isBackKey) {
        if (e.repeat || viewHistoryRef.current.length === 0) return;
        e.preventDefault();
        handleStepBack();
      } else if (isSurfaceKey) {
        if (e.repeat) return;
        e.preventDefault();
        handleSurfaceOneLevel();
      } else if (isOverviewKey) {
        if (e.repeat) return;
        e.preventDefault();
        handleSurfaceToOverview();
      } else if (isInsideKey) {
        if (e.repeat) return;
        e.preventDefault();
        handleStepInside();
      } else if (isFlyFwdKey) {
        e.preventDefault();
        handleFlyStep(1, e.repeat);
      } else if (isFlyBackKey) {
        e.preventDefault();
        handleFlyStep(-1, e.repeat);
      } else if (isRollLeftKey) {
        e.preventDefault();
        handleRollStep(1, e.repeat);
      } else if (isRollRightKey) {
        e.preventDefault();
        handleRollStep(-1, e.repeat);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleFlyStep,
    handleRollStep,
    handleStepBack,
    handleStepInside,
    handleSurfaceOneLevel,
    handleSurfaceToOverview,
  ]);

  // --- Lifecycle Hooks ---

  useEffect(() => {
    setIsSettledQualityLocked(false);
    tileCountRef.current = 1;
  }, [fractalType]);

  useEffect(() => {
    if (activeInteracting) {
      setIsSettledQualityLocked(false);
      settleTimeRef.current = 0;
      tileCountRef.current = 1;
    }
  }, [activeInteracting]);

  // Refresh Inside badge cleanly after finishing a Slicer/Parameter slider drag
  useEffect(() => {
    const wasDragging = prevIsDraggingRef.current;
    prevIsDraggingRef.current = isDragging;
    if (wasDragging && !isDragging) {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (curView) {
        setIsInsideFractal(
          resolveViewInside(
            curType,
            curView,
            curView.parameters,
            curView.slicer,
            interactiveIterationsRef.current,
          ),
        );
      }
    }
  }, [isDragging]);

  // Focus wallpaper capture dialog while capturing and restore previous focus afterward
  useEffect(() => {
    if (isCapturing) {
      const active = document.activeElement;
      preCaptureFocusRef.current = active instanceof HTMLElement ? active : null;
      captureOverlayRef.current?.focus();
    } else if (preCaptureFocusRef.current) {
      const prev = preCaptureFocusRef.current;
      preCaptureFocusRef.current = null;
      if (prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [isCapturing]);

  useEffect(() => {
    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;
    let lastDpr = window.devicePixelRatio || 1;
    const handleResize = () => {
      const newWidth = window.innerWidth;
      const newHeight = window.innerHeight;
      const newDpr = window.devicePixelRatio || 1;
      const sizeChanged =
        Math.abs(newWidth - lastWidth) > 5 || Math.abs(newHeight - lastHeight) > 5;
      const dprChanged = Math.abs(newDpr - lastDpr) > 1e-3;
      if (sizeChanged || dprChanged) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
        if (sizeChanged) {
          setViewportSize({ width: newWidth || 1, height: newHeight || 1 });
        }
        if (dprChanged) {
          setDevicePixelRatio(newDpr);
        }
        lastWidth = newWidth;
        lastHeight = newHeight;
        lastDpr = newDpr;
      }
    };
    window.addEventListener('resize', handleResize);

    let cleanupMql: (() => void) | null = null;
    const attachDprListener = () => {
      cleanupMql?.();
      cleanupMql = null;
      if (typeof window.matchMedia !== 'function') return;
      const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onDprChange = () => {
        handleResize();
        attachDprListener();
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onDprChange);
        cleanupMql = () => mql.removeEventListener('change', onDprChange);
      } else if (typeof (mql as { addListener?: (fn: () => void) => void }).addListener === 'function') {
        (mql as { addListener: (fn: () => void) => void }).addListener(onDprChange);
        cleanupMql = () =>
          (mql as { removeListener?: (fn: () => void) => void }).removeListener?.(onDprChange);
      }
    };
    attachDprListener();

    return () => {
      window.removeEventListener('resize', handleResize);
      cleanupMql?.();
    };
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => setIsVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  useEffect(() => {
    if (draggingParam === null && !isDragging) return;
    const clearDragState = () => {
      setIsDragging(false);
      setDraggingParam(null);
    };
    const clearOnHidden = () => {
      if (document.hidden) clearDragState();
    };
    window.addEventListener('pointerup', clearDragState);
    window.addEventListener('pointercancel', clearDragState);
    window.addEventListener('mouseup', clearDragState);
    window.addEventListener('contextmenu', clearDragState);
    window.addEventListener('touchend', clearDragState);
    window.addEventListener('touchcancel', clearDragState);
    window.addEventListener('blur', clearDragState);
    document.addEventListener('visibilitychange', clearOnHidden);
    return () => {
      window.removeEventListener('pointerup', clearDragState);
      window.removeEventListener('pointercancel', clearDragState);
      window.removeEventListener('mouseup', clearDragState);
      window.removeEventListener('contextmenu', clearDragState);
      window.removeEventListener('touchend', clearDragState);
      window.removeEventListener('touchcancel', clearDragState);
      window.removeEventListener('blur', clearDragState);
      document.removeEventListener('visibilitychange', clearOnHidden);
    };
  }, [draggingParam, isDragging]);

  useEffect(() => {
    const container = containerRef.current;
    const onWheel = (e: WheelEvent) => {
      if (isCapturingRef.current) {
        e.preventDefault();
        return;
      }
      if (document.querySelector('dialog[open]')) {
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest(
          'dialog, [data-testid="ui-controls-overlay"], [data-testid="debug-panel"], [data-testid="top-right-controls"], [data-testid="scale-readout"], [role="listbox"]',
        )
      ) {
        return;
      }
      handleWheel(e);
    };
    if (container) {
      container.addEventListener('wheel', onWheel, { passive: false });
    }
    return () => {
      if (container) container.removeEventListener('wheel', onWheel);
    };
  }, [handleWheel]);

  const isSettledQualityLockedRef = useRef(isSettledQualityLocked);
  isSettledQualityLockedRef.current = isSettledQualityLocked;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const panelsRef = useRef({ paramsEnabled, slicerExpanded, debugExpanded });
  panelsRef.current = { paramsEnabled, slicerExpanded, debugExpanded };

  useEffect(() => {
    const applyFractalType = (nextType: number, syncPanelAndInside = true) => {
      if (!isValidFractalType(nextType)) return;
      fractalTypeRef.current = nextType;
      startCameraTransition();
      setFractalType(nextType);
      if (syncPanelAndInside) {
        const targetView = fractalViewsRef.current[nextType];
        const savedSlicerEnabled =
          targetView?.slicer?.enabled ?? FRACTAL_CONFIGS[nextType.toString()]?.slicer.enabled;
        setSlicerExpanded(!savedSlicerEnabled);
        setIsInsideFractal(
          targetView
            ? resolveViewInside(
                nextType,
                targetView,
                targetView.parameters,
                targetView.slicer,
              )
            : false,
        );
      }
    };

    const bridge: FractalDiverDebugBridge = {
      getState: () => {
        const activeType = fractalTypeRef.current;
        const activeView = fractalViewsRef.current[activeType];
        return {
          fractalType: activeType,
          isSettledQualityLocked: isSettledQualityLockedRef.current,
          settleTime: settleTimeRef.current,
          renderCount: renderCountRef.current,
          fps: fpsRef.current,
          dpr: dprRef.current,
          viewportSize: { ...viewportSizeRef.current },
          panels: { ...panelsRef.current },
          view: activeView
            ? {
                position: [
                  activeView.position[0],
                  activeView.position[1],
                  activeView.position[2],
                ],
                focusDist: activeView.focusDist,
                zoom: activeView.zoom,
                offset: [activeView.offset.x, activeView.offset.y, activeView.offset.z],
                rotation: [
                  activeView.rotation.x,
                  activeView.rotation.y,
                  activeView.rotation.z,
                  activeView.rotation.w,
                ],
                parameters: { ...activeView.parameters },
                slicer: { ...activeView.slicer },
              }
            : null,
        };
      },
      setFractalType: (nextType: number) => applyFractalType(nextType, true),
      setView: (updates) => {
        const targetType =
          updates.fractalType !== undefined ? updates.fractalType : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const curSnap = fractalViewsRef.current[targetType];
        if (!curSnap) return;

        const sanitized = sanitizeDebugViewUpdates(targetType, curSnap, updates);
        const { cameraPatch, hasCamUpdate } = sanitized;

        if (updates.fractalType !== undefined) {
          applyFractalType(targetType, false);
          const nextSlicerEnabled =
            sanitized.slicer?.enabled ??
            curSnap.slicer.enabled ??
            FRACTAL_CONFIGS[targetType.toString()]?.slicer.enabled;
          setSlicerExpanded(!nextSlicerEnabled);
        } else if (hasCamUpdate) {
          startCameraTransition();
        } else {
          settleTimeRef.current = 0;
          setIsSettledQualityLocked(false);
        }
        if (hasCamUpdate) {
          setCameraJumpId((n) => n + 1);
        }

        if (hasCamUpdate || sanitized.slicer || sanitized.parameters) {
          const nextCamSnap = hasCamUpdate
            ? applyCameraUpdate(curSnap, cameraPatch)
            : {
                position: curSnap.position,
                focusDist: curSnap.focusDist,
                rotation: curSnap.rotation,
              };
          const nextParamsSnap = sanitized.parameters ?? curSnap.parameters;
          const nextSlicerSnap = sanitized.slicer ?? curSnap.slicer;
          setIsInsideFractal(
            resolveViewInside(targetType, nextCamSnap, nextParamsSnap, nextSlicerSnap),
          );
          fractalViewsRef.current = {
            ...fractalViewsRef.current,
            [targetType]: {
              ...curSnap,
              ...(hasCamUpdate ? applyCameraUpdate(curSnap, cameraPatch) : {}),
              parameters: nextParamsSnap,
              slicer: nextSlicerSnap,
            },
          };
        } else if (updates.fractalType !== undefined) {
          setIsInsideFractal(
            resolveViewInside(targetType, curSnap, curSnap.parameters, curSnap.slicer),
          );
        }

        setFractalViews((prev) => {
          const current = prev[targetType];
          if (!current) return prev;
          const nextSanitized = sanitizeDebugViewUpdates(targetType, current, updates);
          const synced = nextSanitized.hasCamUpdate
            ? applyCameraUpdate(current, nextSanitized.cameraPatch)
            : null;

          const next = {
            ...prev,
            [targetType]: {
              ...current,
              ...(synced ?? {}),
              parameters: nextSanitized.parameters ?? current.parameters,
              slicer: nextSanitized.slicer ?? current.slicer,
            },
          };
          fractalViewsRef.current = next;
          return next;
        });
      },
      setPanels: (panels) => {
        if (panels.paramsEnabled !== undefined) setParamsEnabled(panels.paramsEnabled);
        if (panels.slicerExpanded !== undefined) setSlicerExpanded(panels.slicerExpanded);
        if (panels.debugExpanded !== undefined) setDebugExpanded(panels.debugExpanded);
      },
      resetView: (type) => {
        const targetType = type !== undefined ? type : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const configKey = targetType.toString();
        const defaultView = buildDefaultViewState(configKey);
        viewHistoryRef.current = [];
        setViewHistory([]);
        setIsInsideFractal(false);
        resetTilesAndRef();
        setCameraJumpId((n) => n + 1);
        applyFractalType(targetType, false);
        setSlicerExpanded(!defaultView.slicer.enabled);
        fractalViewsRef.current = {
          ...fractalViewsRef.current,
          [targetType]: defaultView,
        };
        setFractalViews((prev) => {
          const next = {
            ...prev,
            [targetType]: defaultView,
          };
          fractalViewsRef.current = next;
          return next;
        });
      },
    };

    window.__FRACTAL_DIVER_DEBUG__ = bridge;
    return () => {
      if (window.__FRACTAL_DIVER_DEBUG__ === bridge) {
        delete window.__FRACTAL_DIVER_DEBUG__;
      }
    };
  }, [resetTilesAndRef, startCameraTransition]);

  /**
   * Callback for frame/slice timings from the renderer.
   */
  const handleFrameTime = useCallback(
    (delta: number, isMoving: boolean, meta?: FrameTimeSliceMeta) => {
      const now = performance.now();

      let currentlyTransitioning = isTransitioningRef.current || isTransitioning;
      if (isTransitioning && !isMoving && meta?.mode !== 'settled-slice') {
        currentlyTransitioning = false;
        isTransitioningRef.current = false;
        transitionEpochRef.current += 1;
        if (transitionTimerRef.current !== null) {
          clearTimeout(transitionTimerRef.current);
          transitionTimerRef.current = null;
        }
        setIsTransitioning(false);
      }
      const effectiveInteracting = isInteracting || isDragging || currentlyTransitioning;

      if (!effectiveInteracting && isSettledQualityLocked && !isMoving) {
        return;
      }

      // FPS Tracking (Updated every 1000ms, re-baselining cleanly after >= 1.5s idle wakeups)
      renderCountRef.current = (renderCountRef.current + 1) % 100;
      const elapsedSinceFps = now - lastFpsTimeRef.current;
      if (lastFpsTimeRef.current === 0 || elapsedSinceFps > 1500) {
        lastFpsTimeRef.current = now;
        framesSinceLastFpsRef.current = 0;
        if (Number.isFinite(delta) && delta > 0 && delta < 1.0) {
          fpsRef.current = Math.max(1, Math.round(1 / delta));
        }
      } else {
        framesSinceLastFpsRef.current++;
        if (elapsedSinceFps >= 1000) {
          fpsRef.current = Math.round((framesSinceLastFpsRef.current * 1000) / elapsedSinceFps);
          framesSinceLastFpsRef.current = 0;
          lastFpsTimeRef.current = now;
        }
      }

      const isActuallyMoving = now - lastActualMoveTimeRef.current < 100 || isMoving;

      if (meta?.mode === 'settled-slice') {
        if (meta.tileCount !== undefined) {
          tileCountRef.current = meta.tileCount;
        }
        onFrameTime(delta, now, meta);
        if (
          !effectiveInteracting &&
          !isMoving &&
          meta.completedAccumulation &&
          settleTimeRef.current >= 1.0
        ) {
          setIsSettledQualityLocked(true);
        }
        return;
      }

      if (effectiveInteracting || isMoving) {
        settleTimeRef.current = 0;
      } else if (meta === undefined) {
        settleTimeRef.current = Math.min(1.0, settleTimeRef.current + delta * 2.5);
      }

      const updated = onFrameTime(delta, now, meta);

      if (meta === undefined) {
        if (
          !effectiveInteracting &&
          (updated === false || delta >= 0.2) &&
          settleTimeRef.current >= 1.0 &&
          !isActuallyMoving
        ) {
          setIsSettledQualityLocked(true);
        }
      }
    },
    [
      isInteracting,
      isDragging,
      isTransitioning,
      onFrameTime,
      isSettledQualityLocked,
      lastActualMoveTimeRef,
    ],
  );

  // --- Render Calculations ---
  // Shader's coneOctaves * itersPerOctave scales detail continuously across 1x..10^13x zoom,
  // so pass base adaptive iterations directly without legacy +6/+16 zoom-boost clamps.
  const { position, focusDist, zoom, offset, rotation, parameters, slicer } = currentView;
  const finalInteractiveIterations = interactiveIterations;
  const finalSettledIterations = settledIterations;
  const finalInteractiveEpsilon = interactiveEpsilon;

  const isWebGpuUnavailable =
    (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE !== 'test' &&
    typeof navigator !== 'undefined' &&
    !('gpu' in navigator);

  const handleScreenshot = async () => {
    if (isCapturingRef.current || isWebGpuUnavailable) return;
    setCaptureError(null);
    isCapturingRef.current = true;
    setIsCapturing(true);
    try {
      await takeWallpaperScreenshot({
        fractalType,
        cameraPosition: position,
        focusDist,
        zoom,
        offset,
        rotation,
        parameters,
        slicerEnabled: slicer.enabled,
        slicerOffset: slicer.offset,
        slicerAxis: slicer.axis,
        adaptiveSettledIterations: finalSettledIterations,
        settledSteps,
        interactiveSteps,
        interactiveEpsilon: finalInteractiveEpsilon,
        settledEpsilon,
      });
    } catch (e) {
      console.error('Screenshot failed', e);
      if (isMountedRef.current) {
        showCaptureError('Wallpaper export failed — WebGPU unavailable or GPU busy.');
      }
    } finally {
      isCapturingRef.current = false;
      if (isMountedRef.current) {
        setIsCapturing(false);
      }
    }
  };

  const canSurface = focusDist < getMaxFocusDist(fractalType) * (1 - 1e-6);
  const isAtPrecisionLimit = focusDist <= getPrecisionMinFocusDist(fractalType, position) * 1.05;
  const canOverview = Boolean(
    computeOverviewTarget(
      fractalType,
      {
        position,
        focusDist,
        rotation,
      },
      slicer,
    ),
  );

  const isCanvasInteracting = isInteracting && (interactionType === 1 || interactionType === 2);
  const isSliderDragging = isDragging && draggingParam !== null;
  const isUiFaded = isCanvasInteracting || isDragging;

  const [shareText, shareAriaLabel] = SHARE_UI[shareState];

  return (
    <main
      className="w-full h-[100dvh] bg-black relative overflow-hidden"
      ref={containerRef}
      data-testid="app-container"
    >
      <InteractionInstructions
        isDragging={isUiFaded}
        isSliderDragging={isSliderDragging}
        focusDist={focusDist}
        isInside={isInsideFractal}
        isAtPrecisionLimit={isAtPrecisionLimit}
        slicerEnabled={slicer.enabled}
        navNotice={navNotice}
        canSurface={canSurface}
        canOverview={canOverview}
        onStepInside={handleStepInsideClick}
        onSurfaceOneLevel={handleSurfaceOneLevelClick}
        onSurfaceToOverview={handleSurfaceToOverview}
      />

      <AnchorReticle ref={reticleRef} />

      <HelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />

      {isCapturing && (
        <div
          ref={captureOverlayRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-busy="true"
          aria-labelledby="capture-overlay-title"
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/85 backdrop-blur-md text-cyan-300 outline-none"
        >
          <Loader2
            size={48}
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none mb-6"
          />
          <h2
            id="capture-overlay-title"
            className="text-xl sm:text-2xl font-light tracking-widest uppercase mb-2"
          >
            Rendering Wallpaper
          </h2>
          <p className="text-white/80 text-sm tracking-wide">
            Processing at native device resolution...
          </p>
        </div>
      )}

      {captureError && (
        <div
          role="alert"
          data-testid="capture-error-alert"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-black/90 backdrop-blur-md border border-rose-400/50 text-rose-200 font-mono text-[11px] shadow-xl"
        >
          <span>{captureError}</span>
          <button
            type="button"
            onClick={() => setCaptureError(null)}
            aria-label="Dismiss wallpaper error"
            className="min-w-7 min-h-7 flex items-center justify-center rounded text-rose-200 hover:bg-rose-500/20 cursor-pointer focus-visible:outline-1 focus-visible:outline-rose-300"
          >
            ×
          </button>
        </div>
      )}

      <div
        data-testid="top-right-controls"
        className={`fd-hud-top-right fixed top-4 right-4 max-[379px]:top-3 max-[379px]:right-3 max-[379px]:gap-1 sm:top-6 sm:right-6 z-30 flex items-center gap-1.5 sm:gap-2 transition-opacity duration-300 ${
          isUiFaded && !fallbackShareUrl && !helpOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <button
          type="button"
          data-testid="help-button"
          onClick={() => setHelpOpen(true)}
          aria-label="Navigation Guide"
          aria-haspopup="dialog"
          aria-expanded={helpOpen}
          title="Navigation Guide (?)"
          className={`flex items-center justify-center w-11 h-11 max-[379px]:w-10 max-[379px]:h-10 sm:w-9 sm:h-9 rounded-lg backdrop-blur-md border transition-all duration-300 shadow-lg cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
            helpOpen
              ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200'
              : 'bg-black/70 border-white/20 text-white/90 hover:text-cyan-300 hover:border-cyan-400/40'
          }`}
        >
          <svg
            aria-hidden="true"
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="pointer-events-none"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
            <path d="M12 17h.01" />
          </svg>
        </button>

        <span className="relative inline-flex">
          <button
            ref={shareButtonRef}
            type="button"
            data-testid="share-button"
            onClick={handleCopyShareLink}
            aria-label={shareAriaLabel}
            title={shareAriaLabel}
            className="flex items-center justify-center gap-2 min-w-11 min-h-11 max-[379px]:min-w-10 max-[379px]:min-h-10 sm:min-w-[92px] sm:px-3 sm:min-h-9 rounded-lg bg-black/70 backdrop-blur-md border border-white/20 hover:border-cyan-400/40 text-white/90 hover:text-cyan-300 transition-all duration-300 text-[10px] font-mono uppercase tracking-wider shadow-lg cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
          >
            {shareState === 'copied' || shareState === 'shared' ? (
              <Check size={16} aria-hidden="true" className="text-cyan-300" />
            ) : (
              <Share2
                size={16}
                aria-hidden="true"
                className={shareState === 'failed' ? 'text-cyan-300' : undefined}
              />
            )}
            <span className="hidden sm:inline">{shareText}</span>
          </button>
          <span
            role="status"
            data-testid="share-status-bubble"
            className={`absolute top-full right-0 mt-1.5 px-2 py-1 rounded-lg bg-black/85 backdrop-blur-md border border-cyan-500/40 text-[10px] font-mono uppercase tracking-wider text-cyan-200 whitespace-nowrap shadow-lg pointer-events-none transition-opacity duration-200 ${
              copyAnnouncement ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {copyAnnouncement}
          </span>
        </span>

        <a
          href="https://github.com/jskorupski/Fractal-Diver"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Source Code on GitHub"
          className="flex items-center justify-center sm:justify-start gap-2 w-11 h-11 max-[379px]:w-10 max-[379px]:h-10 sm:w-auto sm:px-3 sm:h-9 rounded-lg bg-black/70 backdrop-blur-md border border-white/20 hover:border-cyan-400/40 text-white/90 hover:text-cyan-300 transition-all duration-300 group text-[10px] font-mono uppercase tracking-wider shadow-lg focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
          title="Source Code on GitHub"
        >
          <Code
            size={16}
            aria-hidden="true"
            className="group-hover:rotate-12 motion-reduce:transform-none transition-transform duration-300"
          />
          <span className="hidden sm:inline">Source Code</span>
        </a>

        {(import.meta as any).env?.MODE !== 'test' && (
          <button
            type="button"
            onClick={() => setDebugExpanded(!debugExpanded)}
            aria-expanded={debugExpanded}
            aria-label={debugExpanded ? 'Close Debug Panel' : 'Open Debug Panel'}
            className={`flex items-center justify-center w-11 h-11 max-[379px]:w-10 max-[379px]:h-10 sm:w-9 sm:h-9 rounded-lg backdrop-blur-md border transition-all duration-300 group shadow-lg cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
              debugExpanded
                ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-200'
                : 'bg-black/70 border-white/20 text-white/90 hover:text-cyan-300 hover:border-cyan-400/40'
            }`}
            title={debugExpanded ? 'Close Debug Panel' : 'Open Debug Panel'}
          >
            <Bug
              size={16}
              aria-hidden="true"
              className={`${
                debugExpanded ? 'scale-110' : 'group-hover:scale-110'
              } motion-reduce:transform-none transition-transform duration-300`}
            />
          </button>
        )}

        {fallbackShareUrl && (
          <div
            data-testid="share-fallback-popover"
            className="absolute top-full right-0 mt-10 w-64 max-w-[calc(100vw-2rem)] p-2 rounded-lg bg-black/85 backdrop-blur-md border border-cyan-500/40 shadow-lg flex items-center gap-1.5 z-40"
          >
            <input
              ref={fallbackShareInputRef}
              type="text"
              readOnly
              aria-label="Shareable view URL"
              value={fallbackShareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 bg-white/5 rounded px-1.5 py-1 text-[10px] font-mono text-cyan-200 focus-visible:outline-1 focus-visible:outline-cyan-400"
            />
            <button
              type="button"
              onClick={() => {
                setFallbackShareUrl(null);
                shareButtonRef.current?.focus();
              }}
              aria-label="Close share link"
              className="min-w-8 min-h-8 flex items-center justify-center rounded text-white/80 hover:text-cyan-300 hover:bg-white/10 text-sm font-mono cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
            >
              ×
            </button>
          </div>
        )}
      </div>

      {(import.meta as any).env?.MODE !== 'test' && (
        <DebugPanel
          expanded={debugExpanded}
          onClose={() => setDebugExpanded(false)}
          currentInteractiveIterations={finalInteractiveIterations}
          currentSettledIterations={finalSettledIterations}
          settleTimeRef={settleTimeRef}
          fractalType={fractalType}
          renderCountRef={renderCountRef}
          fpsRef={fpsRef}
          dprRef={dprRef}
          tileCountRef={tileCountRef}
          gpuTierId={tierInfo?.id}
          isInteracting={activeInteracting}
          performanceKnobs={{
            interactiveSteps,
            settledSteps,
            interactiveEpsilon,
            settledEpsilon,
          }}
          onUpdateKnobs={(knobs) => {
            overrideKnobs(knobs);
            if (
              knobs.settledIterations !== undefined ||
              knobs.settledEpsilon !== undefined ||
              knobs.settledSteps !== undefined
            ) {
              // Unlock so FractalCanvas re-accumulates clean slices using protected manual overrides
              settleTimeRef.current = 0;
              setIsSettledQualityLocked(false);
            }
          }}
          onResetKnobs={() => {
            resetKnobs?.();
            resetTilesAndRef();
            settleTimeRef.current = 0;
            setIsSettledQualityLocked(false);
          }}
        />
      )}

      <FractalCanvas
        {...currentView}
        cameraPosition={position}
        focusDist={focusDist}
        fractalType={fractalType}
        isInteracting={activeInteracting}
        interactionType={interactionType}
        isSettledQualityLocked={isSettledQualityLocked}
        adaptiveIterations={finalInteractiveIterations}
        adaptiveSettledIterations={finalSettledIterations}
        interactiveSteps={interactiveSteps}
        settledSteps={settledSteps}
        interactiveEpsilon={finalInteractiveEpsilon}
        settledEpsilon={settledEpsilon}
        interactiveResolutionScale={interactiveResolutionScale}
        settledResolutionScale={settledResolutionScale}
        settledTileCount={settledTileCount}
        targetSettledSamples={targetSettledSamples}
        forceInteractiveF32={forceInteractiveF32}
        onDprChange={(dpr) => {
          dprRef.current = dpr;
        }}
        onTierDetected={setTierInfo}
        onPrecisionModeChange={setActiveDf64}
        onAccumulationInvalidated={handleAccumulationInvalidated}
        onFrameTime={handleFrameTime}
        settleTimeRef={settleTimeRef}
        isVisible={isVisible}
        slicerEnabled={slicer.enabled}
        slicerOffset={slicer.offset}
        slicerAxis={slicer.axis}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onDoubleClick={handleDoubleClick}
        cameraJumpId={cameraJumpId}
        wallSlideId={(currentView as { orbitWallSlideId?: number } | undefined)?.orbitWallSlideId}
      />

      <div
        data-testid="ui-controls-overlay"
        className={`fd-hud-overlay absolute bottom-8 right-4 left-4 max-[379px]:bottom-4 max-[379px]:left-3 max-[379px]:right-3 sm:left-auto sm:bottom-6 sm:right-6 z-10 flex flex-col items-end gap-3 max-h-[calc(100dvh-5.5rem)] sm:w-[520px] transition-opacity duration-300 ${
          isCanvasInteracting || (isDragging && !draggingParam)
            ? 'opacity-0 pointer-events-none'
            : 'opacity-100'
        }`}
      >
        <div
          data-testid="main-controls-group"
          className={`flex items-center justify-between sm:justify-start gap-1 p-1 bg-black/75 backdrop-blur-2xl border border-cyan-500/40 rounded-xl shadow-[0_0_30px_rgba(6,182,212,0.25)] w-full shrink-0 overflow-x-auto no-scrollbar transition-opacity duration-300 ${
            draggingParam ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={handleScreenshot}
            disabled={isCapturing || isWebGpuUnavailable}
            aria-label="Download Ultra-HD Wallpaper"
            className={`flex items-center justify-center w-9 min-[380px]:w-10 sm:w-11 h-11 shrink-0 rounded-lg transition-all duration-300 group focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
              isCapturing
                ? 'bg-cyan-500/20 text-cyan-300 cursor-wait'
                : isWebGpuUnavailable
                  ? 'text-white/35 cursor-not-allowed'
                  : 'text-white/85 hover:text-cyan-300 hover:bg-cyan-500/15 cursor-pointer'
            }`}
            title={
              isWebGpuUnavailable
                ? 'WebGPU unavailable — wallpaper export disabled'
                : 'Download Ultra-HD Wallpaper'
            }
          >
            {isCapturing ? (
              <Loader2
                size={18}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <Camera
                size={18}
                aria-hidden="true"
                className="group-hover:scale-110 motion-reduce:transform-none transition-transform duration-300"
              />
            )}
          </button>

          <div className="w-[1px] h-6 bg-cyan-500/20 shrink-0" />

          <FractalSelector
            fractalType={fractalType}
            onFractalChange={(type) => {
              if (type === fractalTypeRef.current) return;
              clearStaleViewHash();
              const curType = fractalTypeRef.current;
              pushViewToHistory(curType, fractalViewsRef.current[curType]);
              fractalTypeRef.current = type;
              const targetView = fractalViewsRef.current[type];
              setIsInsideFractal(
                targetView
                  ? resolveViewInside(
                      type,
                      targetView,
                      targetView.parameters,
                      targetView.slicer,
                    )
                  : false,
              );
              startCameraTransition();
              setFractalType(type);
              const savedSlicerEnabled =
                targetView?.slicer?.enabled ??
                FRACTAL_CONFIGS[type.toString()]?.slicer.enabled;
              setSlicerExpanded(!savedSlicerEnabled);
            }}
            onResetView={resetView}
            canStepBack={viewHistory.length > 0}
            onStepBack={handleStepBack}
          />

          <SlicerToggle
            enabled={slicer.enabled}
            onToggle={() => {
              const newState = !slicer.enabled;
              const nextSlicer = { ...slicer, enabled: newState };
              updateCurrentView({ slicer: { enabled: newState } });
              if (newState) setSlicerExpanded(true);
              setIsInsideFractal(
                resolveViewInside(
                  fractalType,
                  currentView,
                  parameters,
                  nextSlicer,
                  finalInteractiveIterations,
                ),
              );
            }}
          />

          <ParameterToggle
            enabled={paramsEnabled}
            onToggle={() => setParamsEnabled(!paramsEnabled)}
          />
        </div>

        <SlicerPanel
          {...slicer}
          expanded={slicerExpanded}
          onExpandToggle={() => setSlicerExpanded(!slicerExpanded)}
          onUpdate={(updates) => {
            updateCurrentView({ slicer: updates });
            if (!isDragging || updates.axis !== undefined) {
              const nextSlicer = { ...slicer, ...updates };
              setIsInsideFractal(
                resolveViewInside(
                  fractalType,
                  currentView,
                  parameters,
                  nextSlicer,
                  finalInteractiveIterations,
                ),
              );
            }
          }}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />

        <ParameterPanel
          fractalType={fractalType}
          parameters={parameters}
          enabled={paramsEnabled}
          onUpdate={(updates) => {
            updateCurrentView({ parameters: updates });
            if (
              !isDragging &&
              (updates.param1 !== undefined ||
                updates.param2 !== undefined ||
                updates.param3 !== undefined)
            ) {
              const nextParams = { ...parameters, ...updates };
              setIsInsideFractal(
                resolveViewInside(
                  fractalType,
                  currentView,
                  nextParams,
                  slicer,
                  finalInteractiveIterations,
                ),
              );
            }
          }}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      </div>
    </main>
  );
}
