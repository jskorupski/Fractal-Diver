/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useEffect, useCallback, useMemo, useId, type CSSProperties } from 'react';
import * as THREE from 'three';
import FractalCanvas from './components/FractalCanvas';
import { AnchorReticle, type AnchorReticleHandle } from './components/AnchorReticle';
import DebugPanel from './components/DebugPanel';
import { HelpDialog } from './components/HelpDialog';
import { InteractionInstructions } from './components/InteractionInstructions';
import { FractalSelectorTrigger, FractalWorldGallery } from './components/FractalSelector';
import { SlicerToggle, SlicerPanel } from './components/SlicerControls';
import { ParameterToggle, ParameterPanel } from './components/ParameterControls';
import { Icon } from './components/Icons';
import { FRACTAL_CONFIGS, FRACTAL_NAMES, clampFractalParams } from './constants/fractals';
import { resolveAdaptiveTheme, STOP_HUD_PROPS } from './utils/theme';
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
  computeFitEscapeTarget,
  computeFlyStep,
  computeOverviewTarget,
  computePrecisionMode,
  computeRollStep,
  computeStrafeStep,
  computeSurfaceTarget,
  computeZoomInTarget,
  getCameraBasis,
  getCameraFocalLength,
  getHomeFocusDist,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  isFiniteFractal,
  legacyToCamera,
  resolveOrbitSession,
} from './utils/cpuFractalDE';
import { getDeepZoomDprBudget, getDprBounds } from './utils/dpr';
import type { Df64KernelMode, GpuTierConfig } from './utils/gpuTier';
import { getWallpaperDimensions, takeWallpaperScreenshot } from './utils/screenshot';
import { PWA_RELOAD_VIEW_STORAGE_KEY, setPwaReloadHooks } from './utils/pwa';
import {
  type DecodedViewHash,
  type ViewWaypoint,
  cameraNeedsGlide,
  createWaypoint,
  decodeViewHash,
  encodeViewHash,
  formatScaleReadout,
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

function isFiniteTuple(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

const clampVec3 = (v: number[]): [number, number, number] => [
  Math.max(-1e5, Math.min(1e5, v[0])),
  Math.max(-1e5, Math.min(1e5, v[1])),
  Math.max(-1e5, Math.min(1e5, v[2])),
];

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
  if (isFiniteTuple(updates.position, 3)) cameraPatch.position = clampVec3(updates.position);
  if (typeof updates.focusDist === 'number' && Number.isFinite(updates.focusDist) && updates.focusDist > 0) {
    cameraPatch.focusDist = updates.focusDist;
  }
  if (typeof updates.zoom === 'number' && Number.isFinite(updates.zoom) && updates.zoom > 0) {
    cameraPatch.zoom = updates.zoom;
  }
  if (isFiniteTuple(updates.offset, 3)) cameraPatch.offset = clampVec3(updates.offset);
  if (isFiniteTuple(updates.rotation, 4) && Math.hypot(...updates.rotation) > 1e-12) {
    cameraPatch.rotation = updates.rotation as [number, number, number, number];
  }
  if (isFiniteTuple(updates.rotationEuler, 3)) {
    cameraPatch.rotationEuler = updates.rotationEuler as [number, number, number];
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
        s.axis === 0 || s.axis === 1 || s.axis === 2 || s.axis === 3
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
  focalLength?: number,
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
    focalLength,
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
  const [slicerExpanded, setSlicerExpanded] = useState<boolean>(false);
  const [worldPickerOpen, setWorldPickerOpen] = useState<boolean>(false);
  const [overflowOpen, setOverflowOpen] = useState<boolean>(false);
  const [uiHidden, setUiHidden] = useState<boolean>(false);
  const [whisperDismissed, setWhisperDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      return window.localStorage?.getItem('fd-whisper-dismissed') === '1';
    } catch {
      return true;
    }
  });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [debugExpanded, setDebugExpanded] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const worldListboxId = useId();
  const worldTriggerRef = useRef<HTMLButtonElement | null>(null);
  const worldInitialFocusRef = useRef<number | null>(null);
  const worldOpenedViaSpaceRef = useRef<boolean>(false);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const topRightRef = useRef<HTMLDivElement | null>(null);
  const dockOverlayRef = useRef<HTMLDivElement | null>(null);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [captureDims, setCaptureDims] = useState<{ finalWidth: number; finalHeight: number } | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [navMode, setNavMode] = useState<'inspect' | 'fly'>('inspect');
  const navModeRef = useRef<'inspect' | 'fly'>(navMode);
  navModeRef.current = navMode;
  const [viewHistory, setViewHistory] = useState<ViewWaypoint[]>([]);
  const [redoHistory, setRedoHistory] = useState<ViewWaypoint[]>([]);
  const [cameraJumpId, setCameraJumpId] = useState<number>(0);
  const [keyboardDragResetNonce, setKeyboardDragResetNonce] = useState<number>(0);
  const [activeDf64, setActiveDf64] = useState<boolean>(false);
  const [df64Kernel, setDf64Kernel] = useState<Df64KernelMode>('split');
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
  const isInsideFractalRef = useRef<boolean>(isInsideFractal);
  isInsideFractalRef.current = isInsideFractal;
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches),
  );
  useEffect(() => {
    const mql = typeof window !== 'undefined' ? window.matchMedia?.('(pointer: coarse)') : undefined;
    if (!mql?.addEventListener) return;
    const onChange = (e: MediaQueryListEvent) => setIsTouchDevice(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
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
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;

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
  const redoHistoryRef = useRef<ViewWaypoint[]>(redoHistory);
  redoHistoryRef.current = redoHistory;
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
    maxInteractiveDpr: interactiveDprBounds.maxDpr,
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

  const patchFractalView = useCallback(
    (targetType: number, updater: (cur: FractalViewState) => FractalViewState) => {
      const curSnap = fractalViewsRef.current[targetType];
      if (!curSnap) return;
      const nextView = updater(curSnap);
      if (nextView === curSnap) return;
      fractalViewsRef.current = { ...fractalViewsRef.current, [targetType]: nextView };
      setFractalViews((prev) => {
        const cur = prev[targetType];
        if (!cur) return prev;
        if (cur === curSnap) {
          return { ...prev, [targetType]: nextView };
        }
        const resolved = updater(cur);
        const next = { ...prev, [targetType]: resolved };
        fractalViewsRef.current = next;
        return next;
      });
    },
    [],
  );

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

      patchFractalView(fractalType, (current) => ({
        ...current,
        ...(hasCamChange ? applyCameraUpdate(current, updates) : {}),
        parameters: updates.parameters ? { ...current.parameters, ...updates.parameters } : current.parameters,
        slicer: updates.slicer ? { ...current.slicer, ...updates.slicer } : current.slicer,
      }));
    },
    [fractalType, patchFractalView],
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
      if (redoHistoryRef.current.length > 0) {
        redoHistoryRef.current = [];
        setRedoHistory([]);
      }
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

  const getActiveFocalLength = useCallback(
    () =>
      getCameraFocalLength(
        navModeRef.current,
        viewportSizeRef.current.width,
        viewportSizeRef.current.height,
      ),
    [],
  );

  const syncInsideForView = useCallback(
    (
      type: number,
      cam: {
        position: Vec3Tuple;
        focusDist: number;
        rotation: THREE.Quaternion | readonly [number, number, number, number];
      },
      params: FractalViewState['parameters'],
      sl: FractalViewState['slicer'],
      baseIters?: number,
    ) => {
      const inside = resolveViewInside(type, cam, params, sl, baseIters, getActiveFocalLength());
      isInsideFractalRef.current = inside;
      setIsInsideFractal(inside);
    },
    [getActiveFocalLength],
  );

  const commitNavCam = useCallback(
    (
      curType: number,
      curView: FractalViewState,
      targetCam: { position: Vec3Tuple; focusDist: number; rotation: THREE.Quaternion },
      baseIters: number,
      reticleKind: 'dive' | 'phase' | 'surface',
      screenX?: number,
      screenY?: number,
      nextSlicer?: FractalViewState['slicer'],
    ) => {
      clearStaleViewHash();
      pushViewToHistory(curType, curView);
      startCameraTransition();
      setCameraJumpId((n) => n + 1);
      syncInsideForView(curType, targetCam, curView.parameters, nextSlicer ?? curView.slicer, baseIters);
      const rx =
        typeof screenX === 'number' && Number.isFinite(screenX)
          ? screenX
          : (viewportSizeRef.current?.width ?? window.innerWidth ?? 800) * 0.5;
      const ry =
        typeof screenY === 'number' && Number.isFinite(screenY)
          ? screenY
          : (viewportSizeRef.current?.height ?? window.innerHeight ?? 600) * 0.5;
      reticleRef.current?.show(rx, ry, reticleKind);
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, targetCam),
        ...(nextSlicer ? { slicer: { ...nextSlicer } } : {}),
      }));
    },
    [patchFractalView, pushViewToHistory, startCameraTransition, syncInsideForView],
  );

  const handleZoomInOneLevel = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
    const targetCam = computeZoomInTarget(
      curType,
      curView,
      curView.parameters,
      baseIters,
      curView.slicer,
      getActiveFocalLength(),
    );
    if (!targetCam) {
      if (curView.focusDist > getPrecisionMinFocusDist(curType, curView.position) * 1.05) {
        showNavNotice('Aim at fractal to zoom in');
      }
      return;
    }
    commitNavCam(curType, curView, targetCam, baseIters, 'dive');
  }, [commitNavCam, getActiveFocalLength, showNavNotice]);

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
        getActiveFocalLength(),
      );
      if (!targetCam) return;
      commitNavCam(curType, curView, targetCam, baseIters, 'surface', screenX, screenY);
    },
    [commitNavCam, getActiveFocalLength],
  );

  const handleSurfaceToOverview = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
    const res = computeFitEscapeTarget(
      curType,
      curView,
      curView.parameters,
      baseIters,
      curView.slicer,
      getActiveFocalLength(),
    );
    if (!res) return;
    commitNavCam(curType, curView, res.cam, baseIters, 'surface');
  }, [commitNavCam, getActiveFocalLength]);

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
    navMode,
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
    onInteriorChange: setIsInsideFractal,
    cameraJumpId: cameraJumpId + keyboardDragResetNonce,
  });

  const [flyHoldDir, setFlyHoldDir] = useState<0 | 1 | -1>(0);
  const isFlyHolding = flyHoldDir !== 0;
  const flyHoldRef = useRef<{
    active: boolean;
    holding: boolean;
    dir: 1 | -1;
    rafId: number | null;
    downTs: number;
    lastTs: number;
    cleanupListeners: (() => void) | null;
  }>({ active: false, holding: false, dir: 1, rafId: null, downTs: 0, lastTs: 0, cleanupListeners: null });
  const flyPointerHandledRef = useRef<0 | 1 | -1>(0);

  const handleMoveStep = useCallback(
    (mode: 'fly' | 'strafe', directionSign: 1 | -1, isRepeat: boolean, stepOverride?: number) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      const baseIters = getCpuNavIterations(curType, interactiveIterationsRef.current);
      const fn = mode === 'fly' ? computeFlyStep : computeStrafeStep;
      const stepFrac = stepOverride ?? (mode === 'fly' ? 0.18 : 0.16);
      const result = fn(
        curType,
        curView,
        directionSign,
        stepFrac,
        curView.parameters,
        baseIters,
        curView.slicer,
        {
          skipInsideResolve: isRepeat || curView.slicer.enabled,
          curInsideHint: isInsideFractalRef.current,
          focalLength: getActiveFocalLength(),
        },
      );
      if (!result) return;
      clearStaleViewHash();
      const now = performance.now();
      if (!isRepeat && now - lastFlyWaypointTimeRef.current > 800) {
        pushViewToHistory(curType, curView);
        lastFlyWaypointTimeRef.current = now;
      }
      if (!flyHoldRef.current.holding) {
        startCameraTransition();
      }
      lastActualMoveTimeRef.current = now;
      if (isInteractingRef.current && !flyHoldRef.current.active) {
        setKeyboardDragResetNonce((n) => n + 1);
      }
      if (result.isInside !== isInsideFractalRef.current) {
        isInsideFractalRef.current = result.isInside;
        setIsInsideFractal(result.isInside);
      }
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, {
          position: result.cam.position,
          focusDist: result.cam.focusDist,
          rotation: current.rotation,
        }),
      }));
    },
    [getActiveFocalLength, lastActualMoveTimeRef, patchFractalView, pushViewToHistory, startCameraTransition],
  );

  const stopFlyHold = useCallback(
    (refreshOnStop = true) => {
      const state = flyHoldRef.current;
      if (!state.active) return;
      state.active = false;
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      state.cleanupListeners?.();
      state.cleanupListeners = null;
      if (state.holding) {
        state.holding = false;
        setFlyHoldDir(0);
        setIsInteracting(false);
        setInteractionType(0);
        if (refreshOnStop && isMountedRef.current) {
          startCameraTransition();
          const curType = fractalTypeRef.current;
          const curView = fractalViewsRef.current[curType];
          if (curView && !curView.slicer.enabled) {
            syncInsideForView(curType, curView, curView.parameters, curView.slicer, interactiveIterationsRef.current);
          }
        }
      }
    },
    [startCameraTransition, syncInsideForView],
  );

  useEffect(() => () => stopFlyHold(false), [stopFlyHold]);
  useEffect(() => {
    stopFlyHold(false);
  }, [fractalType, stopFlyHold]);

  const toggleNavMode = useCallback(() => {
    stopFlyHold();
    startCameraTransition();
    setNavMode((prev) => {
      const next = prev === 'fly' ? 'inspect' : 'fly';
      if (next === 'fly') {
        showNavNotice(
          typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
            ? 'Fly mode · Drag to look · Hold ▲ / ▼'
            : 'Fly mode · Drag to look · WASD or ▲ / ▼',
        );
      }
      return next;
    });
  }, [showNavNotice, startCameraTransition, stopFlyHold]);

  const handleFlyPointerDown = useCallback(
    (dir: 1 | -1) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stopFlyHold();
      flyPointerHandledRef.current = dir;
      handleMoveStep('fly', dir, false, 0.18);

      const now = performance.now();
      const state = flyHoldRef.current;
      state.active = true;
      state.holding = false;
      state.dir = dir;
      state.downTs = now;
      state.lastTs = now;

      const onRelease = () => stopFlyHold();
      window.addEventListener('pointerup', onRelease);
      window.addEventListener('pointercancel', onRelease);
      window.addEventListener('blur', onRelease);
      state.cleanupListeners = () => {
        window.removeEventListener('pointerup', onRelease);
        window.removeEventListener('pointercancel', onRelease);
        window.removeEventListener('blur', onRelease);
      };

      const tick = (ts: number) => {
        if (!state.active) return;
        const dt = Math.min(0.05, Math.max(0.004, (ts - state.lastTs) / 1000));
        state.lastTs = ts;
        if (!state.holding && ts - state.downTs >= 160) {
          state.holding = true;
          setFlyHoldDir(state.dir);
          setIsInteracting(true);
          setInteractionType(2);
        }
        if (state.holding) {
          handleMoveStep('fly', state.dir, true, dt * 0.55);
        }
        state.rafId = requestAnimationFrame(tick);
      };
      state.rafId = requestAnimationFrame(tick);
    },
    [handleMoveStep, stopFlyHold],
  );

  const handleFlyClick = useCallback(
    (dir: 1 | -1) => () => {
      if (flyPointerHandledRef.current === dir) {
        flyPointerHandledRef.current = 0;
        return;
      }
      handleMoveStep('fly', dir, false, 0.18);
    },
    [handleMoveStep],
  );

  const handleRollStep = useCallback(
    (directionSign: 1 | -1, isRepeat: boolean) => {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (!curView) return;
      clearStaleViewHash();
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
      patchFractalView(curType, (current) => ({
        ...current,
        ...applyCameraUpdate(current, {
          position: current.position,
          focusDist: current.focusDist,
          rotation: computeRollStep(current, directionSign, 0.12).rotation,
        }),
      }));
    },
    [lastActualMoveTimeRef, patchFractalView, pushViewToHistory, startCameraTransition],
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
        setSlicerExpanded(false);
        setWorldPickerOpen(false);
      }
      syncInsideForView(
        targetType,
        { position: nextView.position, focusDist: nextView.focusDist, rotation: rotQuat },
        nextView.parameters,
        nextView.slicer,
      );

      patchFractalView(targetType, (existing) => ({
        ...existing,
        ...applyCameraUpdate(existing, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        }),
        parameters: { ...nextView.parameters },
        slicer: { ...nextView.slicer },
      }));
    },
    [patchFractalView, startCameraTransition, syncInsideForView],
  );

  const stepHistory = useCallback(
    (direction: 'back' | 'forward') => {
      const srcRef = direction === 'back' ? viewHistoryRef : redoHistoryRef;
      const dstRef = direction === 'back' ? redoHistoryRef : viewHistoryRef;
      const setSrc = direction === 'back' ? setViewHistory : setRedoHistory;
      const setDst = direction === 'back' ? setRedoHistory : setViewHistory;
      const stack = srcRef.current;
      if (stack.length === 0) return;
      const wp = stack[stack.length - 1];
      const nextSrc = stack.slice(0, -1);
      srcRef.current = nextSrc;
      setSrc(nextSrc);

      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (curView) {
        const nextDst = pushWaypoint(dstRef.current, createWaypoint(curType, curView));
        dstRef.current = nextDst;
        setDst(nextDst);
      }

      clearStaleViewHash();
      restoreDecodedView(wp.fractalType, wp);
    },
    [restoreDecodedView],
  );

  const handleStepBack = useCallback(() => stepHistory('back'), [stepHistory]);
  const handleStepForward = useCallback(() => stepHistory('forward'), [stepHistory]);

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
      for (const ref of [copyTimerRef, navNoticeTimerRef, captureErrorTimerRef, transitionTimerRef]) {
        if (ref.current !== null) {
          clearTimeout(ref.current);
          ref.current = null;
        }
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

  const dismissWhisper = useCallback(() => {
    setWhisperDismissed((prev) => {
      if (prev) return prev;
      try {
        window.localStorage?.setItem('fd-whisper-dismissed', '1');
      } catch {
        // Ignore storage restrictions
      }
      return true;
    });
  }, []);

  const closeOverlays = useCallback((keep?: 'world' | 'params' | 'slicer' | 'overflow') => {
    if (keep !== 'world') setWorldPickerOpen(false);
    if (keep !== 'params') setParamsEnabled(false);
    if (keep !== 'slicer') setSlicerExpanded(false);
    if (keep !== 'overflow') setOverflowOpen(false);
  }, []);

  const handleSelectFractal = useCallback(
    (type: number) => {
      if (!isValidFractalType(type) || type === fractalTypeRef.current) return;
      clearStaleViewHash();
      const curType = fractalTypeRef.current;
      const prevView = fractalViewsRef.current[curType];
      pushViewToHistory(curType, prevView);
      fractalTypeRef.current = type;
      const targetView = fractalViewsRef.current[type];
      if (targetView) {
        syncInsideForView(type, targetView, targetView.parameters, targetView.slicer);
      } else {
        isInsideFractalRef.current = false;
        setIsInsideFractal(false);
      }
      if (!prevView || !targetView || cameraNeedsGlide(prevView, targetView)) {
        startCameraTransition();
      } else {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }
      setFractalType(type);
      setSlicerExpanded(false);
      setWorldPickerOpen(false);
    },
    [pushViewToHistory, startCameraTransition, syncInsideForView],
  );

  const handleToggleSlicerPopover = useCallback(() => {
    closeOverlays('slicer');
    setSlicerExpanded((wasOpen) => {
      const nextOpen = !wasOpen;
      if (nextOpen) {
        const curType = fractalTypeRef.current;
        const curView = fractalViewsRef.current[curType];
        if (curView && !curView.slicer.enabled) {
          updateCurrentView({ slicer: { enabled: true } });
          syncInsideForView(
            curType,
            curView,
            curView.parameters,
            { ...curView.slicer, enabled: true },
            interactiveIterationsRef.current,
          );
        }
      }
      return nextOpen;
    });
  }, [closeOverlays, syncInsideForView, updateCurrentView]);

  const handleToggleSculptPopover = useCallback(() => {
    closeOverlays('params');
    setParamsEnabled((prev) => !prev);
  }, [closeOverlays]);

  const handleResetParams = useCallback(() => {
    const curType = fractalTypeRef.current;
    const cfg = FRACTAL_CONFIGS[String(curType)];
    const curView = fractalViewsRef.current[curType];
    if (!cfg || !curView) return;
    const { param1, param2, param3, baseColor, accentColor } = cfg.parameters;
    const resetParams = { param1, param2, param3, baseColor, accentColor };
    updateCurrentView({ parameters: resetParams });
    syncInsideForView(
      curType,
      curView,
      { ...curView.parameters, ...resetParams },
      curView.slicer,
      interactiveIterationsRef.current,
    );
  }, [syncInsideForView, updateCurrentView]);

  useEffect(() => {
    if (isInteracting && !whisperDismissed) dismissWhisper();
  }, [isInteracting, whisperDismissed, dismissWhisper]);

  useEffect(() => {
    if (!worldPickerOpen && !paramsEnabled && !slicerExpanded && !overflowOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (overflowOpen && topRightRef.current && !topRightRef.current.contains(target)) {
        setOverflowOpen(false);
      }
      if (
        (worldPickerOpen || paramsEnabled || slicerExpanded) &&
        dockOverlayRef.current &&
        !dockOverlayRef.current.contains(target)
      ) {
        setWorldPickerOpen(false);
        setParamsEnabled(false);
        setSlicerExpanded(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [worldPickerOpen, paramsEnabled, slicerExpanded, overflowOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isCapturingRef.current) {
        if (e.key === 'Tab') e.preventDefault();
        return;
      }
      const target = e.target as Element | null;
      if (
        target &&
        (target.matches?.('input,textarea,select,[role="combobox"],[contenteditable="true"]') ||
          target.closest?.('[contenteditable="true"]'))
      ) {
        return;
      }

      const k = e.key.toLowerCase();
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;

      if (e.key === 'Escape') {
        if (document.querySelector('dialog[open]')) return;
        if (worldPickerOpen || paramsEnabled || slicerExpanded || overflowOpen || uiHidden) {
          e.preventDefault();
          const hadOverflow = overflowOpen;
          closeOverlays();
          setUiHidden(false);
          if (hadOverflow) moreButtonRef.current?.focus();
        } else if (navMode === 'fly') {
          e.preventDefault();
          stopFlyHold();
          startCameraTransition();
          setNavMode('inspect');
        }
        return;
      }
      if (document.querySelector('[role="listbox"]')) return;
      if (e.key === '?' && plain) {
        if (e.repeat) return;
        e.preventDefault();
        setOverflowOpen(false);
        setHelpOpen((prev) => !prev);
        return;
      }
      if (document.querySelector('dialog[open]')) return;

      const once = (fn: () => void) => {
        if (!e.repeat) {
          e.preventDefault();
          fn();
        }
      };

      if (
        (mod && !e.shiftKey && k === 'z') ||
        (plain && !e.shiftKey && e.key === 'Backspace') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft')
      ) {
        if (viewHistoryRef.current.length > 0) once(handleStepBack);
      } else if (
        (mod && e.shiftKey && k === 'z') ||
        (mod && !e.shiftKey && k === 'y') ||
        (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')
      ) {
        if (redoHistoryRef.current.length > 0) once(handleStepForward);
      } else if (k === 'd' && e.altKey && !e.metaKey && !e.ctrlKey) {
        once(() => {
          setOverflowOpen(false);
          setDebugExpanded((p) => !p);
        });
      } else if (plain && e.shiftKey && k === 'r') {
        once(resetView);
      } else if (plain && (e.key === '+' || (!e.shiftKey && (e.key === '=' || e.key === ']')))) {
        once(handleZoomInOneLevel);
      } else if (plain && !e.shiftKey) {
        if (e.key >= '1' && e.key <= '6') {
          once(() => handleSelectFractal(Number(e.key) - 1));
        } else if (k === 'x') {
          once(() => {
            setUiHidden(false);
            handleToggleSlicerPopover();
          });
        } else if (k === 'p') {
          once(() => {
            setUiHidden(false);
            handleToggleSculptPopover();
          });
        } else if (k === 'h') {
          once(() => {
            closeOverlays();
            setUiHidden((p) => !p);
          });
        } else if (e.key === '-' || e.key === '[') {
          once(handleSurfaceOneLevel);
        } else if (k === 'm') {
          once(toggleNavMode);
        } else if (k === 'f' || e.key === '0') {
          once(handleSurfaceToOverview);
        } else if (k === 'w' || e.key === 'ArrowUp') {
          e.preventDefault();
          handleMoveStep('fly', 1, e.repeat);
        } else if (k === 's' || e.key === 'ArrowDown') {
          e.preventDefault();
          handleMoveStep('fly', -1, e.repeat);
        } else if (k === 'a' || e.key === 'ArrowLeft') {
          e.preventDefault();
          handleMoveStep('strafe', -1, e.repeat);
        } else if (k === 'd' || e.key === 'ArrowRight') {
          e.preventDefault();
          handleMoveStep('strafe', 1, e.repeat);
        } else if (k === 'q') {
          e.preventDefault();
          handleRollStep(1, e.repeat);
        } else if (k === 'e') {
          e.preventDefault();
          handleRollStep(-1, e.repeat);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    closeOverlays,
    handleMoveStep,
    handleRollStep,
    handleSelectFractal,
    handleStepBack,
    handleStepForward,
    handleSurfaceOneLevel,
    handleSurfaceToOverview,
    handleToggleSculptPopover,
    handleToggleSlicerPopover,
    handleZoomInOneLevel,
    navMode,
    overflowOpen,
    paramsEnabled,
    resetView,
    slicerExpanded,
    startCameraTransition,
    stopFlyHold,
    toggleNavMode,
    uiHidden,
    worldPickerOpen,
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
        syncInsideForView(curType, curView, curView.parameters, curView.slicer, interactiveIterationsRef.current);
      }
    }
  }, [isDragging, syncInsideForView]);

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
    const winEvents = ['pointerup', 'pointercancel', 'mouseup', 'contextmenu', 'touchend', 'touchcancel', 'blur'] as const;
    for (const ev of winEvents) window.addEventListener(ev, clearDragState);
    document.addEventListener('visibilitychange', clearOnHidden);
    return () => {
      for (const ev of winEvents) window.removeEventListener(ev, clearDragState);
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
          'dialog, [data-testid="ui-controls-overlay"], [data-testid="camera-rail"], [data-testid="debug-panel"], [data-testid="top-right-controls"], [data-testid="scale-readout"], [role="listbox"]',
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
        setSlicerExpanded(false);
        setWorldPickerOpen(false);
        if (targetView) {
          syncInsideForView(nextType, targetView, targetView.parameters, targetView.slicer);
        } else {
          isInsideFractalRef.current = false;
          setIsInsideFractal(false);
        }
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
                position: [...activeView.position] as [number, number, number],
                focusDist: activeView.focusDist,
                zoom: activeView.zoom,
                offset: activeView.offset.toArray() as [number, number, number],
                rotation: activeView.rotation.toArray() as [number, number, number, number],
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
          setSlicerExpanded(false);
          setWorldPickerOpen(false);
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
          const syncedCam = hasCamUpdate ? applyCameraUpdate(curSnap, cameraPatch) : null;
          const nextView: FractalViewState = {
            ...curSnap,
            ...(syncedCam ?? {}),
            parameters: sanitized.parameters ?? curSnap.parameters,
            slicer: sanitized.slicer ?? curSnap.slicer,
          };
          syncInsideForView(targetType, nextView, nextView.parameters, nextView.slicer);
          patchFractalView(targetType, (cur) =>
            cur === curSnap
              ? nextView
              : (() => {
                  const s = sanitizeDebugViewUpdates(targetType, cur, updates);
                  return {
                    ...cur,
                    ...(s.hasCamUpdate ? applyCameraUpdate(cur, s.cameraPatch) : {}),
                    parameters: s.parameters ?? cur.parameters,
                    slicer: s.slicer ?? cur.slicer,
                  };
                })(),
          );
        } else if (updates.fractalType !== undefined) {
          syncInsideForView(targetType, curSnap, curSnap.parameters, curSnap.slicer);
        }
      },
      setPanels: (panels) => {
        if (panels.paramsEnabled !== undefined) {
          setParamsEnabled(panels.paramsEnabled);
          if (panels.paramsEnabled) {
            setSlicerExpanded(false);
            setWorldPickerOpen(false);
            setOverflowOpen(false);
          }
        }
        if (panels.slicerExpanded !== undefined) {
          setSlicerExpanded(panels.slicerExpanded);
          if (panels.slicerExpanded) {
            setParamsEnabled(false);
            setWorldPickerOpen(false);
            setOverflowOpen(false);
          }
        }
        if (panels.debugExpanded !== undefined) setDebugExpanded(panels.debugExpanded);
      },
      resetView: (type) => {
        const targetType = type !== undefined ? type : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const configKey = targetType.toString();
        const defaultView = buildDefaultViewState(configKey);
        viewHistoryRef.current = [];
        setViewHistory([]);
        redoHistoryRef.current = [];
        setRedoHistory([]);
        setIsInsideFractal(false);
        resetTilesAndRef();
        setCameraJumpId((n) => n + 1);
        applyFractalType(targetType, false);
        setSlicerExpanded(false);
        setWorldPickerOpen(false);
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
  }, [patchFractalView, resetTilesAndRef, startCameraTransition, syncInsideForView]);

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
        if (!isInteracting && !isDragging) {
          return;
        }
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
      const enrichedMeta = meta ? ({ ...meta, isMoving } as FrameTimeSliceMeta) : undefined;

      if (meta?.mode === 'settled-slice') {
        if (meta.tileCount !== undefined) {
          tileCountRef.current = meta.tileCount;
        }
        onFrameTime(delta, now, enrichedMeta);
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

      const updated = onFrameTime(delta, now, enrichedMeta);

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

  const targetFocalLength = getCameraFocalLength(navMode, viewportSize.width, viewportSize.height);

  const handleScreenshot = async () => {
    if (isCapturingRef.current || isWebGpuUnavailable) return;
    setCaptureError(null);
    const { finalWidth, finalHeight } = getWallpaperDimensions();
    setCaptureDims({ finalWidth, finalHeight });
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
        focalLength: targetFocalLength,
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

  const handleCloseHelp = useCallback(() => setHelpOpen(false), []);
  const handleCloseDebug = useCallback(() => setDebugExpanded(false), []);
  const handleDprChange = useCallback((dpr: number) => {
    dprRef.current = dpr;
  }, []);
  const handleUpdateDebugKnobs = useCallback(
    (knobs: Parameters<typeof overrideKnobs>[0]) => {
      overrideKnobs(knobs);
      if (
        knobs.settledIterations !== undefined ||
        knobs.settledEpsilon !== undefined ||
        knobs.settledSteps !== undefined
      ) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
      }
    },
    [overrideKnobs],
  );
  const handleResetDebugKnobs = useCallback(() => {
    resetKnobs?.();
    resetTilesAndRef();
    settleTimeRef.current = 0;
    setIsSettledQualityLocked(false);
  }, [resetKnobs, resetTilesAndRef]);
  const handleToggleWorldPicker = useCallback(() => {
    closeOverlays('world');
    setWorldPickerOpen((prev) => !prev);
  }, [closeOverlays]);
  const handleOpenWorldPickerWithFocus = useCallback(
    (idx?: number, viaSpace?: boolean) => {
      closeOverlays('world');
      worldInitialFocusRef.current = idx ?? fractalTypeRef.current;
      worldOpenedViaSpaceRef.current = Boolean(viaSpace);
      setWorldPickerOpen(true);
    },
    [closeOverlays],
  );

  const performanceKnobs = useMemo(
    () => ({ interactiveSteps, settledSteps, interactiveEpsilon, settledEpsilon }),
    [interactiveSteps, settledSteps, interactiveEpsilon, settledEpsilon],
  );
  const adaptiveTheme = useMemo(
    () => resolveAdaptiveTheme(fractalType, parameters.baseColor),
    [fractalType, parameters.baseColor],
  );
  const { slicerStates, paletteStates } = useMemo(() => {
    if (!worldPickerOpen) return { slicerStates: undefined, paletteStates: undefined };
    const sl: Record<number, boolean> = {};
    const pal: Record<number, readonly [string | undefined, string | undefined]> = {};
    for (const [k, v] of Object.entries(fractalViews)) {
      const id = Number(k);
      sl[id] = Boolean(v.slicer.enabled);
      pal[id] = [v.parameters.baseColor, v.parameters.accentColor];
    }
    return { slicerStates: sl, paletteStates: pal };
  }, [worldPickerOpen, fractalViews]);

  const isCanvasInteracting = isInteracting && (interactionType === 1 || interactionType === 2);
  const isSliderDragging = isDragging && draggingParam !== null;
  const isUiFaded = isCanvasInteracting || isDragging;
  const hasOpenDockPanel = worldPickerOpen || paramsEnabled || slicerExpanded;

  const finiteWorld = isFiniteFractal(fractalType);
  const canSurface = focusDist < getMaxFocusDist(fractalType) * (1 - 1e-6);
  const isAtPrecisionLimit = focusDist <= getPrecisionMinFocusDist(fractalType, position) * 1.05;
  const apolHomeD = getHomeFocusDist(fractalType);
  const canOverviewRef = useRef<boolean>(false);
  const canOverview = isUiFaded
    ? canOverviewRef.current
    : finiteWorld
      ? Boolean(computeOverviewTarget(fractalType, { position, focusDist, rotation }, slicer))
      : Math.abs(focusDist - apolHomeD) > 0.02 * apolHomeD ||
        (slicer.enabled &&
          slicer.axis !== 3 &&
          (() => {
            const fwd = getCameraBasis(rotation).forward;
            const ax = slicer.axis === 0 || slicer.axis === 1 ? slicer.axis : 2;
            return (ax === 0 ? fwd.x : ax === 1 ? fwd.y : fwd.z) <= 0.25;
          })());
  if (!isUiFaded) {
    canOverviewRef.current = canOverview;
  }

  const scaleReadout = formatScaleReadout(focusDist);
  const isTestMode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test';
  const showWhisper =
    !isTestMode &&
    !whisperDismissed &&
    !hasOpenDockPanel &&
    !debugExpanded &&
    !helpOpen &&
    !overflowOpen &&
    !navNotice &&
    !isUiFaded &&
    !uiHidden;

  const [shareText, shareAriaLabel] = SHARE_UI[shareState];

  const navBtnCls = 'fd-focus fd-icon-btn min-w-11 min-h-11 sm:min-w-9 sm:min-h-9';
  const hideChromeOnDrag = isCanvasInteracting || (isDragging && !draggingParam);
  const fadeOnCanvasDrag = hideChromeOnDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';
  const scaleReadoutOpacityCls = isSliderDragging
    ? 'opacity-0 pointer-events-none'
    : hideChromeOnDrag
      ? 'opacity-30 pointer-events-none'
      : 'opacity-100';
  const syncInside = (nextParams = parameters, nextSlicer = slicer) =>
    syncInsideForView(fractalType, currentView, nextParams, nextSlicer, finalInteractiveIterations);

  return (
    <main
      className="fd-app-stage w-full h-dvh bg-black relative overflow-hidden"
      ref={containerRef}
      data-testid="app-container"
      data-panel-open={hasOpenDockPanel || debugExpanded ? 'true' : undefined}
      data-bright-backdrop={adaptiveTheme.brightBackdrop ? 'true' : undefined}
      style={
        {
          '--fd-accent': adaptiveTheme.accent,
          '--fd-accent-rgb': adaptiveTheme.accentRgb,
          '--fd-hue': String(adaptiveTheme.hue),
        } as CSSProperties
      }
    >
      <InteractionInstructions
        isDragging={isUiFaded}
        isHidden={uiHidden}
        fractalType={fractalType}
        slicerEnabled={slicer.enabled}
        slicerAxis={slicer.axis}
        isInside={isInsideFractal}
        flyMode={navMode === 'fly'}
      />

      <AnchorReticle ref={reticleRef} />
      <HelpDialog open={helpOpen} onClose={handleCloseHelp} />

      {isCapturing && (
        <div
          ref={captureOverlayRef}
          tabIndex={-1}
          role="alertdialog"
          aria-modal="true"
          aria-busy="true"
          aria-labelledby="capture-overlay-title"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 outline-none p-4"
        >
          <div className="fd-surface-dialog px-8 py-7 flex flex-col items-center text-center max-w-sm w-full">
            <Icon name="spinner" size={44} className="fd-accent-text animate-spin motion-reduce:animate-none mb-5" />
            <h2 id="capture-overlay-title" className="font-serif text-2xl font-normal fd-ink mb-1.5">
              Rendering Wallpaper
            </h2>
            <p className="font-sans text-[11px] uppercase tracking-widest fd-muted tabular-nums">
              {captureDims
                ? `${captureDims.finalWidth} × ${captureDims.finalHeight} px`
                : 'Native Resolution'}
            </p>
          </div>
        </div>
      )}

      {captureError && (
        <div
          role="alert"
          data-testid="capture-error-alert"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] flex items-center gap-2.5 px-4 py-2.5 fd-surface-panel border-rose-400/50 text-rose-200 text-xs"
        >
          <span>{captureError}</span>
          <button
            type="button"
            onClick={() => setCaptureError(null)}
            aria-label="Dismiss wallpaper error"
            className="fd-focus fd-icon-btn w-8 h-8 text-rose-200"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}

      {uiHidden && (
        <button
          type="button"
          data-testid="restore-ui-btn"
          onClick={() => setUiHidden(false)}
          aria-label="Show controls"
          className="fd-focus fd-surface-dock fixed bottom-5 right-5 z-30 inline-flex items-center gap-2 min-h-10 px-3.5 text-xs font-medium fd-ink cursor-pointer"
        >
          Show controls <kbd className="fd-kbd">H</kbd>
        </button>
      )}

      <div
        ref={topRightRef}
        data-testid="top-right-controls"
        {...STOP_HUD_PROPS}
        className={`fd-hud-top-right fixed z-30 flex items-center transition-opacity duration-200 ${
          uiHidden || (isUiFaded && !fallbackShareUrl && !helpOpen && !overflowOpen)
            ? 'opacity-0 pointer-events-none'
            : 'opacity-100'
        }`}
      >
        <div className="fd-surface-dock inline-flex items-stretch p-0.5">
          <button
            ref={shareButtonRef}
            type="button"
            data-testid="share-button"
            onClick={handleCopyShareLink}
            aria-label={shareAriaLabel}
            title={shareAriaLabel}
            className="fd-focus fd-pill-btn hidden sm:inline-flex min-h-9 px-3"
          >
            <Icon
              name={shareState === 'copied' || shareState === 'shared' ? 'check' : 'share'}
              size={14}
              className={shareState !== 'idle' ? 'fd-accent-text' : undefined}
            />
            <span>{shareText}</span>
          </button>

          <span aria-hidden="true" className="hidden sm:block fd-divider" />

          <button
            type="button"
            onClick={handleScreenshot}
            disabled={isCapturing || isWebGpuUnavailable}
            aria-label="Save Wallpaper"
            title={
              isWebGpuUnavailable
                ? 'WebGPU unavailable — wallpaper export disabled'
                : 'Save Native-Resolution Wallpaper'
            }
            className={`${navBtnCls} ${isCapturing ? 'fd-accent-text cursor-wait' : ''}`}
          >
            <Icon
              name={isCapturing ? 'spinner' : 'camera'}
              size={18}
              className={isCapturing ? 'animate-spin motion-reduce:animate-none' : undefined}
            />
          </button>

          <span aria-hidden="true" className="fd-divider" />

          <button
            type="button"
            data-testid="help-button"
            onClick={() => {
              setOverflowOpen(false);
              setHelpOpen(true);
            }}
            aria-label="Navigation Guide"
            aria-haspopup="dialog"
            aria-expanded={helpOpen}
            title="Navigation Guide (?)"
            className={`${navBtnCls} ${helpOpen ? 'fd-accent-pill' : ''}`}
          >
            <Icon name="help" size={16} />
          </button>

          <span aria-hidden="true" className="fd-divider" />

          <button
            ref={moreButtonRef}
            type="button"
            data-testid="more-menu-button"
            onClick={() => {
              closeOverlays('overflow');
              setOverflowOpen((prev) => !prev);
            }}
            aria-label="More options"
            aria-expanded={overflowOpen}
            title="More options"
            className={`${navBtnCls} ${overflowOpen || debugExpanded ? 'fd-accent-pill' : ''}`}
          >
            <Icon name="more" size={16} />
          </button>
        </div>

        <span role="status" className="sr-only">
          {copyAnnouncement}
        </span>
        {(copyAnnouncement || shareState !== 'idle') && (
          <span
            aria-hidden="true"
            data-testid="share-status-bubble"
            className={`fd-toast fd-surface-dock absolute top-full right-0 mt-2 ${
              copyAnnouncement ? 'opacity-100' : 'opacity-0'
            }`}
          >
            {copyAnnouncement}
          </span>
        )}

        {fallbackShareUrl && (
          <div
            data-testid="share-fallback-popover"
            className="absolute top-full right-0 mt-12 w-72 max-w-[calc(100vw-2rem)] p-2.5 fd-surface-panel flex items-center gap-2 z-40"
          >
            <input
              ref={fallbackShareInputRef}
              type="text"
              readOnly
              aria-label="Shareable view URL"
              value={fallbackShareUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="fd-focus flex-1 min-w-0 bg-black/50 border rounded-xs px-2 py-1.5 text-[11px] font-mono fd-accent-text"
            />
            <button
              type="button"
              onClick={() => {
                setFallbackShareUrl(null);
                shareButtonRef.current?.focus();
              }}
              aria-label="Close share link"
              className="fd-focus fd-icon-btn w-9 h-9"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}

        {overflowOpen && (
          <div
            data-testid="overflow-menu"
            className="absolute top-full right-0 mt-2.5 w-56 max-w-[calc(100vw-1.75rem)] p-2 fd-surface-panel animate-in fade-in z-40 flex flex-col gap-0.5"
          >
            <button
              type="button"
              onClick={() => {
                setOverflowOpen(false);
                void handleCopyShareLink();
              }}
              className="fd-focus fd-menu-item sm:hidden"
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon name="share" size={15} className="fd-muted" /> Share View
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOverflowOpen(false);
                resetView();
              }}
              aria-label="Reset View"
              title="Reset View (Shift+R)"
              className="fd-focus fd-menu-item"
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon name="reset" size={14} className="fd-muted" /> Reset View
              </span>
              <kbd className="fd-kbd hidden sm:inline-flex">⇧R</kbd>
            </button>

            {!isTestMode && (
              <button
                type="button"
                onClick={() => {
                  setOverflowOpen(false);
                  setDebugExpanded((prev) => !prev);
                }}
                aria-expanded={debugExpanded}
                aria-label={debugExpanded ? 'Close Debug Panel' : 'Open Debug Panel'}
                className="fd-focus fd-menu-item"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon name="activity" size={14} className={debugExpanded ? 'fd-accent-text' : 'fd-muted'} />
                  Engine Telemetry
                </span>
                <kbd className="fd-kbd hidden sm:inline-flex">⌥D</kbd>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setOverflowOpen(false);
                setUiHidden(true);
              }}
              className="fd-focus fd-menu-item"
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon name="eyeOff" size={14} className="fd-muted" /> Hide UI
              </span>
              <kbd className="fd-kbd hidden sm:inline-flex">H</kbd>
            </button>

            <div aria-hidden="true" className="h-px bg-white/10 my-1 mx-2" />

            <a
              href="https://github.com/jskorupski/Fractal-Diver"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Source Code on GitHub"
              onClick={() => setOverflowOpen(false)}
              className="fd-focus fd-menu-item fd-muted"
            >
              <span>GitHub Source</span>
              <Icon name="ext" size={13} />
            </a>
          </div>
        )}
      </div>

      {!isTestMode && (
        <DebugPanel
          expanded={debugExpanded}
          onClose={handleCloseDebug}
          currentInteractiveIterations={finalInteractiveIterations}
          currentSettledIterations={finalSettledIterations}
          settleTimeRef={settleTimeRef}
          fractalType={fractalType}
          renderCountRef={renderCountRef}
          fpsRef={fpsRef}
          dprRef={dprRef}
          tileCountRef={tileCountRef}
          gpuTierId={tierInfo?.id}
          activeDf64={activeDf64}
          df64Kernel={df64Kernel}
          viewportSize={viewportSize}
          isInteracting={debugExpanded && activeInteracting}
          performanceKnobs={performanceKnobs}
          onUpdateKnobs={handleUpdateDebugKnobs}
          onResetKnobs={handleResetDebugKnobs}
        />
      )}

      <FractalCanvas
        {...currentView}
        cameraPosition={position}
        focusDist={focusDist}
        focalLength={targetFocalLength}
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
        onDprChange={handleDprChange}
        onTierDetected={setTierInfo}
        onPrecisionModeChange={setActiveDf64}
        onDf64KernelChange={setDf64Kernel}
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
        ref={dockOverlayRef}
        data-testid="ui-controls-overlay"
        data-panel-open={hasOpenDockPanel ? 'true' : undefined}
        className={`fd-hud-overlay fd-dock-wrap ${
          uiHidden ? 'opacity-0 pointer-events-none' : hideChromeOnDrag ? 'pointer-events-none' : 'opacity-100'
        }`}
      >
        <span
          role="status"
          data-testid="nav-notice"
          className={`fd-toast fd-surface-panel ${navNotice ? 'opacity-100' : 'opacity-0 hidden'}`}
        >
          {navNotice ?? ''}
        </span>

        {showWhisper && (
          <div
            data-testid="gesture-whisper"
            {...STOP_HUD_PROPS}
            className="fd-whisper fd-surface-dock self-start sm:self-center max-w-[calc(100vw-5.25rem)] inline-flex items-center gap-2 pl-3 pr-1.5 py-1 text-xs fd-muted animate-in fade-in"
          >
            <span className="truncate">
              {isTouchDevice
                ? 'Orbit · Pinch · Double-tap to dive'
                : 'Drag to orbit · Scroll to zoom · Double-click to dive'}
            </span>
            <button
              type="button"
              onClick={dismissWhisper}
              aria-label="Dismiss hint"
              className="fd-focus fd-icon-btn w-6 h-6 fd-subtle"
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}

        {worldPickerOpen && (
          <div className="w-full sm:w-auto sm:self-start">
            <FractalWorldGallery
              fractalType={fractalType}
              open={worldPickerOpen}
              listboxId={worldListboxId}
              slicerStates={slicerStates}
              paletteStates={paletteStates}
              initialFocusIndexRef={worldInitialFocusRef}
              openedViaSpaceRef={worldOpenedViaSpaceRef}
              onFractalChange={handleSelectFractal}
              onClose={(restoreFocus) => {
                setWorldPickerOpen(false);
                if (restoreFocus) worldTriggerRef.current?.focus();
              }}
            />
          </div>
        )}

        {slicerExpanded && (
          <div className="w-full sm:w-auto sm:self-end">
            <SlicerPanel
              open={slicerExpanded}
              enabled={slicer.enabled}
              offset={slicer.offset}
              axis={slicer.axis}
              onToggleEnabled={() => {
                const enabled = !slicer.enabled;
                updateCurrentView({ slicer: { enabled } });
                syncInside(parameters, { ...slicer, enabled });
              }}
              onClose={() => setSlicerExpanded(false)}
              onUpdate={(updates) => {
                updateCurrentView({ slicer: updates });
                if (!isDragging || updates.axis !== undefined) syncInside(parameters, { ...slicer, ...updates });
              }}
              isDragging={isDragging}
              draggingParam={draggingParam}
              setIsDragging={setIsDragging}
              setDraggingParam={setDraggingParam}
            />
          </div>
        )}

        {paramsEnabled && (
          <div className="w-full sm:w-auto sm:self-end">
            <ParameterPanel
              fractalType={fractalType}
              parameters={parameters}
              enabled={paramsEnabled}
              onResetParams={handleResetParams}
              onClose={() => setParamsEnabled(false)}
              onUpdate={(updates) => {
                updateCurrentView({ parameters: updates });
                if (!isDragging && (updates.param1 !== undefined || updates.param2 !== undefined || updates.param3 !== undefined)) {
                  syncInside({ ...parameters, ...updates }, slicer);
                }
              }}
              isDragging={isDragging}
              draggingParam={draggingParam}
              setIsDragging={setIsDragging}
              setDraggingParam={setDraggingParam}
            />
          </div>
        )}

        <div
          data-testid="main-controls-group"
          {...STOP_HUD_PROPS}
          className={`fd-mobile-dock-stack fd-dock-bar ${hasOpenDockPanel || debugExpanded ? 'hidden sm:flex' : ''} ${
            hideChromeOnDrag || draggingParam ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          <div className="flex-1 sm:flex-none min-w-0 flex items-center">
            <FractalSelectorTrigger
              fractalType={fractalType}
              open={worldPickerOpen}
              listboxId={worldListboxId}
              triggerRef={worldTriggerRef}
              baseColor={parameters.baseColor}
              accentColor={parameters.accentColor}
              onToggle={handleToggleWorldPicker}
              onOpenWithFocus={handleOpenWorldPickerWithFocus}
            />
          </div>

          <span aria-hidden="true" className="fd-divider" />

          <div className="inline-flex items-stretch shrink-0">
            <button
              type="button"
              data-testid="undo-btn"
              onClick={() => {
                if (viewHistory.length > 0) handleStepBack();
              }}
              aria-label="Undo view"
              aria-disabled={viewHistory.length === 0}
              title="Undo view (⌘Z / Backspace)"
              className={`fd-focus fd-pill-btn fd-dock-pill ${viewHistory.length === 0 ? 'opacity-35 cursor-not-allowed' : ''}`}
            >
              <Icon name="undo" size={15} />
              <span className="fd-dock-label leading-none">Undo</span>
            </button>

            <span aria-hidden="true" className="fd-divider" />

            <button
              type="button"
              data-testid="redo-btn"
              onClick={() => {
                if (redoHistory.length > 0) handleStepForward();
              }}
              aria-label="Redo view"
              aria-disabled={redoHistory.length === 0}
              title="Redo view (⌘⇧Z / Alt+→)"
              className={`fd-focus fd-pill-btn fd-dock-pill ${redoHistory.length === 0 ? 'opacity-35 cursor-not-allowed' : ''}`}
            >
              <Icon name="redo" size={15} />
              <span className="fd-dock-label leading-none">Redo</span>
            </button>
          </div>

          <span aria-hidden="true" className="fd-divider" />

          <div className="inline-flex items-stretch shrink-0">
            <SlicerToggle enabled={slicer.enabled} panelOpen={slicerExpanded} onToggle={handleToggleSlicerPopover} />
            <span aria-hidden="true" className="fd-divider" />
            <ParameterToggle enabled={paramsEnabled} onToggle={handleToggleSculptPopover} />
          </div>
        </div>
      </div>

      <aside
        data-testid="camera-rail"
        data-nav-mode={navMode}
        data-ghost={hideChromeOnDrag ? 'true' : undefined}
        aria-label="Camera navigation"
        {...STOP_HUD_PROPS}
        className={`fd-rail-dock transition-opacity duration-200 ${
          hideChromeOnDrag && !isFlyHolding ? 'pointer-events-none' : ''
        } ${uiHidden || isSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
      >
        {navMode === 'fly' ? (
          <button
            type="button"
            data-testid="fly-forward-btn"
            onPointerDown={handleFlyPointerDown(1)}
            onClick={handleFlyClick(1)}
            aria-label="Fly forward"
            aria-pressed={flyHoldDir === 1}
            title="Tap to step forward · Hold to fly smoothly (W / ↑)"
            className={`fd-focus fd-rail-btn touch-none select-none ${
              flyHoldDir === 1 ? 'fd-accent-pill opacity-100 pointer-events-auto' : fadeOnCanvasDrag
            }`}
          >
            <Icon name="fly" size={14} />
            <span className="fd-rail-lbl">Fwd</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="zoom-in-btn"
            onClick={handleZoomInOneLevel}
            disabled={isAtPrecisionLimit}
            aria-label="Zoom in one level"
            title="Zoom in one level (+ / = / ])"
            className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
          >
            <Icon name="zoomIn" size={15} />
          </button>
        )}

        <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

        <div
          data-testid="scale-readout"
          className={`fd-vernier-readout flex flex-col items-center justify-center text-center transition-opacity ${scaleReadoutOpacityCls}`}
        >
          <span className="fd-scale-value text-[10px] font-medium fd-ink whitespace-nowrap">
            {scaleReadout.exponent !== undefined ? (
              <>
                {scaleReadout.mantissa}×10<sup>{scaleReadout.exponent}</sup>
              </>
            ) : (
              scaleReadout.zoomLabel
            )}
          </span>
          {isAtPrecisionLimit && (
            <span
              data-testid="precision-limit-badge"
              title="Precision limit reached — zoom out to explore wider detail"
              className="fd-badge-max mt-0.5"
            >
              Max
            </span>
          )}
        </div>

        <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

        {navMode === 'fly' ? (
          <button
            type="button"
            data-testid="fly-back-btn"
            onPointerDown={handleFlyPointerDown(-1)}
            onClick={handleFlyClick(-1)}
            aria-label="Fly backward"
            aria-pressed={flyHoldDir === -1}
            title="Tap to step back · Hold to fly backward (S / ↓)"
            className={`fd-focus fd-rail-btn touch-none select-none ${
              flyHoldDir === -1 ? 'fd-accent-pill opacity-100 pointer-events-auto' : fadeOnCanvasDrag
            }`}
          >
            <Icon name="flyBack" size={14} />
            <span className="fd-rail-lbl">Back</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="surface-one-btn"
            onClick={handleSurfaceOneLevelClick}
            disabled={!canSurface}
            aria-label="Zoom out one level"
            title="Zoom out one level (- / [ / 2-Finger Tap)"
            className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
          >
            <Icon name="zoomOut" size={15} />
          </button>
        )}

        <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

        <button
          type="button"
          data-testid="surface-overview-btn"
          onClick={handleSurfaceToOverview}
          disabled={!canOverview}
          aria-label="Fit view"
          title="Fit view (F / 0)"
          className={`fd-focus fd-rail-btn ${fadeOnCanvasDrag}`}
        >
          <Icon name="fit" size={14} />
          <span className="fd-rail-lbl">Fit</span>
        </button>

        <span aria-hidden="true" className={`fd-rail-divider ${fadeOnCanvasDrag}`} />

        <button
          type="button"
          data-testid="fly-mode-btn"
          onClick={toggleNavMode}
          aria-label={navMode === 'fly' ? 'Exit fly mode' : 'Enter fly mode'}
          aria-pressed={navMode === 'fly'}
          title={
            navMode === 'fly'
              ? 'Return to Inspect mode: Orbit & Zoom (M / Esc)'
              : 'Enter Fly mode: 360° look & forward/back thrusters (M)'
          }
          className={`fd-focus fd-rail-btn ${navMode === 'fly' ? 'fd-rail-cta' : ''} ${fadeOnCanvasDrag}`}
        >
          <Icon name="flyMode" size={14} />
          <span className="fd-rail-lbl">Fly</span>
        </button>
      </aside>
    </main>
  );
}
