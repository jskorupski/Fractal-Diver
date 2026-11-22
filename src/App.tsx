/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import * as THREE from 'three';
import { Code, Bug, Camera, Loader2, Link2, Check } from 'lucide-react';
import FractalCanvas from './components/FractalCanvas';
import { AnchorReticle, type AnchorReticleHandle } from './components/AnchorReticle';
import DebugPanel from './components/DebugPanel';
import { InteractionInstructions } from './components/InteractionInstructions';
import { FractalSelector } from './components/FractalSelector';
import { SlicerToggle, SlicerPanel } from './components/SlicerControls';
import { ParameterToggle, ParameterPanel } from './components/ParameterControls';
import { FRACTAL_CONFIGS } from './constants/fractals';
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
  computePrecisionMode,
  legacyToCamera,
  resolveOrbitSession,
} from './utils/cpuFractalDE';
import { getDeepZoomDprBudget, getDprBounds } from './utils/dpr';
import type { GpuTierConfig } from './utils/gpuTier';
import { takeWallpaperScreenshot } from './utils/screenshot';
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

function isValidFractalType(type: unknown): type is number {
  return (
    typeof type === 'number' &&
    Number.isInteger(type) &&
    Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, String(type))
  );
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
  if (initialBootRef.current === undefined) {
    initialBootRef.current =
      typeof window !== 'undefined' ? decodeViewHash(window.location.hash) : null;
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
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [viewHistory, setViewHistory] = useState<ViewWaypoint[]>([]);
  const [cameraJumpId, setCameraJumpId] = useState<number>(0);
  const [isInsideFractal, setIsInsideFractal] = useState<boolean>(false);
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'url-updated'>('idle');
  const [copyAnnouncement, setCopyAnnouncement] = useState<string>('');

  // Interaction, tier, and visibility states
  const [isInteracting, setIsInteracting] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  isTransitioningRef.current = isTransitioning;
  const [interactionType, setInteractionType] = useState<number>(0);
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isSettledQualityLocked, setIsSettledQualityLocked] = useState<boolean>(false);
  const [tierInfo, setTierInfo] = useState<GpuTierConfig | null>(null);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: window.innerWidth || 1,
    height: window.innerHeight || 1,
  }));

  // Refs for tracking state across frames without triggering re-renders
  const containerRef = useRef<HTMLElement>(null);
  const reticleRef = useRef<AnchorReticleHandle | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const lastAnnouncementRef = useRef<string>('');
  const viewHistoryRef = useRef<ViewWaypoint[]>(viewHistory);
  viewHistoryRef.current = viewHistory;
  const isCapturingRef = useRef<boolean>(isCapturing);
  isCapturingRef.current = isCapturing;
  const settleTimeRef = useRef<number>(0);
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
  const isDeepZoom = resolvedPrecisionMode === 1;
  const activeDprBudget =
    tierInfo && isDeepZoom
      ? getDeepZoomDprBudget(tierInfo.id, tierInfo.dprBudget)
      : tierInfo?.dprBudget;

  const interactiveDprBounds = getDprBounds(
    viewportSize.width,
    viewportSize.height,
    window.devicePixelRatio || 1,
    false,
    activeDprBudget,
  );
  const settledDprBounds = getDprBounds(
    viewportSize.width,
    viewportSize.height,
    window.devicePixelRatio || 1,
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

        return {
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
    resetSettledTiles();
  }, [resetSettledTiles]);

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

  const handleReticleCue = useCallback((x: number, y: number, kind: 'dive' | 'phase') => {
    reticleRef.current?.show(x, y, kind);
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
    setFractalViews,
    settleTimeRef,
    setIsSettledQualityLocked,
    containerRef,
    adaptiveIterations: interactiveIterations,
    currentView,
    onGestureWaypoint: handleGestureWaypoint,
    onBeforeDive: handleGestureWaypoint,
    onStartTransition: startCameraTransition,
    onReticleCue: handleReticleCue,
    onInteriorChange: setIsInsideFractal,
    cameraJumpId,
  });

  // Keep latest snapshots in refs so window.__FRACTAL_DIVER_DEBUG__ & history helpers stay fresh
  const fractalTypeRef = useRef(fractalType);
  fractalTypeRef.current = fractalType;
  const fractalViewsRef = useRef(fractalViews);
  fractalViewsRef.current = fractalViews;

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
      setIsInsideFractal(false);

      setFractalViews((prev) => {
        const existing = prev[targetType];
        if (!existing) return prev;
        const synced = applyCameraUpdate(existing, {
          position: nextView.position,
          focusDist: nextView.focusDist,
          rotation: rotQuat,
        });
        return {
          ...prev,
          [targetType]: {
            ...existing,
            ...synced,
            parameters: { ...nextView.parameters },
            slicer: { ...nextView.slicer },
          },
        };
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
      resetSettledTiles();
      startCameraTransition();
      updateCurrentView({
        zoom: config.zoom,
        offset: new THREE.Vector3(...config.offset),
        rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        parameters: { qualityOffset: 0, ...config.parameters },
        slicer: { ...config.slicer },
      });
    }
  }, [fractalType, pushViewToHistory, resetSettledTiles, startCameraTransition, updateCurrentView]);

  const handleCopyShareLink = useCallback(async () => {
    const activeType = fractalTypeRef.current;
    const activeView = fractalViewsRef.current[activeType];
    if (!activeView) return;

    const hash = encodeViewHash(activeType, activeView);
    let shareUrl = hash;
    if (typeof window !== 'undefined') {
      shareUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
      try {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}${hash}`
        );
      } catch {
        // Ignore history restrictions in sandboxed/opaque origins
      }
    }

    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        ok = true;
      }
    } catch {
      ok = false;
    }

    if (!isMountedRef.current) return;

    if (!ok && typeof document !== 'undefined') {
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
      }
    }

    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    setShareState(ok ? 'copied' : 'url-updated');
    let msg = ok ? 'Copied shareable view link' : 'Updated address bar view link';
    if (msg === lastAnnouncementRef.current) {
      msg += '\u00A0';
    }
    lastAnnouncementRef.current = msg;
    setCopyAnnouncement(msg);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (!isMountedRef.current) return;
      setShareState('idle');
      setCopyAnnouncement('');
    }, 2000);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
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
      if (isCapturingRef.current) return;
      const isBackKey =
        (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey) ||
        (e.key === 'ArrowLeft' && e.altKey && !e.metaKey && !e.ctrlKey);
      if (!isBackKey) return;
      const target = e.target as Element | null;
      if (
        target &&
        ((typeof target.matches === 'function' &&
          target.matches('input, textarea, select, [contenteditable="true"]')) ||
          (typeof target.closest === 'function' &&
            Boolean(target.closest('[contenteditable="true"]'))))
      ) {
        return;
      }
      if (document.querySelector('[role="listbox"]')) return;
      if (viewHistoryRef.current.length === 0) return;
      e.preventDefault();
      handleStepBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleStepBack]);

  // --- Lifecycle Hooks ---

  useEffect(() => {
    setIsSettledQualityLocked(false);
  }, [fractalType]);

  useEffect(() => {
    if (activeInteracting) {
      setIsSettledQualityLocked(false);
      settleTimeRef.current = 0;
    }
  }, [activeInteracting]);

  useEffect(() => {
    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;
    let lastDpr = window.devicePixelRatio || 1;
    const handleResize = () => {
      const newWidth = window.innerWidth;
      const newHeight = window.innerHeight;
      const newDpr = window.devicePixelRatio || 1;
      if (
        Math.abs(newWidth - lastWidth) > 5 ||
        Math.abs(newHeight - lastHeight) > 5 ||
        Math.abs(newDpr - lastDpr) > 1e-3
      ) {
        settleTimeRef.current = 0;
        setIsSettledQualityLocked(false);
        setViewportSize({ width: newWidth || 1, height: newHeight || 1 });
        lastWidth = newWidth;
        lastHeight = newHeight;
        lastDpr = newDpr;
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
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
    window.addEventListener('pointerup', clearDragState);
    window.addEventListener('pointercancel', clearDragState);
    window.addEventListener('mouseup', clearDragState);
    window.addEventListener('contextmenu', clearDragState);
    window.addEventListener('touchend', clearDragState);
    window.addEventListener('touchcancel', clearDragState);
    window.addEventListener('blur', clearDragState);
    return () => {
      window.removeEventListener('pointerup', clearDragState);
      window.removeEventListener('pointercancel', clearDragState);
      window.removeEventListener('mouseup', clearDragState);
      window.removeEventListener('contextmenu', clearDragState);
      window.removeEventListener('touchend', clearDragState);
      window.removeEventListener('touchcancel', clearDragState);
      window.removeEventListener('blur', clearDragState);
    };
  }, [draggingParam, isDragging]);

  useEffect(() => {
    const container = containerRef.current;
    const onWheel = (e: WheelEvent) => {
      if (isCapturingRef.current) {
        e.preventDefault();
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
    const applyFractalType = (nextType: number) => {
      if (!isValidFractalType(nextType)) return;
      fractalTypeRef.current = nextType;
      startCameraTransition();
      setFractalType(nextType);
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
      setFractalType: applyFractalType,
      setView: (updates) => {
        const targetType =
          updates.fractalType !== undefined ? updates.fractalType : fractalTypeRef.current;
        if (!isValidFractalType(targetType)) return;
        const hasCamUpdate =
          updates.position !== undefined ||
          updates.focusDist !== undefined ||
          updates.zoom !== undefined ||
          updates.offset !== undefined ||
          updates.rotation !== undefined ||
          updates.rotationEuler !== undefined;

        if (updates.fractalType !== undefined) {
          applyFractalType(targetType);
        } else if (hasCamUpdate) {
          startCameraTransition();
        } else {
          settleTimeRef.current = 0;
          setIsSettledQualityLocked(false);
        }
        if (hasCamUpdate) {
          setCameraJumpId((n) => n + 1);
        }

        const curSnap = fractalViewsRef.current[targetType];
        if (curSnap && (hasCamUpdate || updates.slicer || updates.parameters)) {
          const patch: CameraUpdateInput = {
            ...(updates.position !== undefined ? { position: updates.position } : {}),
            ...(updates.focusDist !== undefined ? { focusDist: updates.focusDist } : {}),
            ...(updates.zoom !== undefined ? { zoom: updates.zoom } : {}),
            ...(updates.offset !== undefined ? { offset: updates.offset } : {}),
            ...(updates.rotation !== undefined ? { rotation: updates.rotation } : {}),
            ...(updates.rotationEuler !== undefined
              ? { rotationEuler: updates.rotationEuler }
              : {}),
          };
          const nextCamSnap = hasCamUpdate
            ? applyCameraUpdate(curSnap, patch)
            : {
                position: curSnap.position,
                focusDist: curSnap.focusDist,
                rotation: curSnap.rotation,
              };
          const nextParamsSnap = updates.parameters
            ? { ...curSnap.parameters, ...updates.parameters }
            : curSnap.parameters;
          const nextSlicerSnap = updates.slicer
            ? { ...curSnap.slicer, ...updates.slicer }
            : curSnap.slicer;
          const baseIterSnap =
            FRACTAL_CONFIGS[targetType.toString()]?.defaultInteractiveIterations ?? 16;
          const resolvedOrbit = resolveOrbitSession(
            targetType,
            {
              position: nextCamSnap.position,
              focusDist: nextCamSnap.focusDist,
              rotation: nextCamSnap.rotation,
            },
            nextParamsSnap,
            baseIterSnap,
            nextSlicerSnap
          );
          setIsInsideFractal(resolvedOrbit.isInside);
        }

        setFractalViews((prev) => {
          const current = prev[targetType];
          if (!current) return prev;

          const cameraPatch: CameraUpdateInput = {
            ...(updates.position !== undefined ? { position: updates.position } : {}),
            ...(updates.focusDist !== undefined ? { focusDist: updates.focusDist } : {}),
            ...(updates.zoom !== undefined ? { zoom: updates.zoom } : {}),
            ...(updates.offset !== undefined ? { offset: updates.offset } : {}),
            ...(updates.rotation !== undefined ? { rotation: updates.rotation } : {}),
            ...(updates.rotationEuler !== undefined
              ? { rotationEuler: updates.rotationEuler }
              : {}),
          };
          const synced = hasCamUpdate ? applyCameraUpdate(current, cameraPatch) : null;

          return {
            ...prev,
            [targetType]: {
              ...current,
              ...(synced ?? {}),
              parameters: updates.parameters
                ? { ...current.parameters, ...updates.parameters }
                : current.parameters,
              slicer: updates.slicer ? { ...current.slicer, ...updates.slicer } : current.slicer,
            },
          };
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
        viewHistoryRef.current = [];
        setViewHistory([]);
        setIsInsideFractal(false);
        resetSettledTiles();
        applyFractalType(targetType);
        setFractalViews((prev) => ({
          ...prev,
          [targetType]: buildDefaultViewState(configKey),
        }));
      },
    };

    window.__FRACTAL_DIVER_DEBUG__ = bridge;
    return () => {
      if (window.__FRACTAL_DIVER_DEBUG__ === bridge) {
        delete window.__FRACTAL_DIVER_DEBUG__;
      }
    };
  }, [resetSettledTiles, startCameraTransition]);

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

      // FPS Tracking (Updated every 1000ms)
      renderCountRef.current = (renderCountRef.current + 1) % 100;
      framesSinceLastFpsRef.current++;
      if (now - lastFpsTimeRef.current >= 1000) {
        fpsRef.current = Math.round(
          (framesSinceLastFpsRef.current * 1000) / (now - lastFpsTimeRef.current),
        );
        framesSinceLastFpsRef.current = 0;
        lastFpsTimeRef.current = now;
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

  const handleScreenshot = async () => {
    if (isCapturingRef.current) return;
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
    } finally {
      isCapturingRef.current = false;
      if (isMountedRef.current) {
        setIsCapturing(false);
      }
    }
  };

  return (
    <main
      className="w-full h-[100dvh] bg-black relative overflow-hidden"
      ref={containerRef}
      data-testid="app-container"
    >
      <InteractionInstructions
        isDragging={isDragging || (isInteracting && interactionType === 1)}
        focusDist={focusDist}
        isInside={isInsideFractal}
      />

      <AnchorReticle ref={reticleRef} />

      {isCapturing && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-md text-cyan-400">
          <Loader2
            size={48}
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none mb-6"
          />
          <h2 className="text-xl sm:text-2xl font-light tracking-widest uppercase mb-2">
            Rendering Wallpaper
          </h2>
          <p className="text-white/60 text-sm tracking-wide">
            Processing at native device resolution...
          </p>
        </div>
      )}

      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-30 flex items-center gap-2">
        <button
          type="button"
          onClick={handleCopyShareLink}
          aria-label={
            shareState === 'copied'
              ? 'Copied shareable view link'
              : shareState === 'url-updated'
                ? 'URL Ready in address bar'
                : 'Share view link'
          }
          title={
            shareState === 'copied'
              ? 'Copied shareable view link'
              : shareState === 'url-updated'
                ? 'URL Ready in address bar'
                : 'Share view link'
          }
          className="flex items-center justify-center gap-2 w-11 h-11 sm:w-auto sm:px-3 sm:h-9 rounded-lg bg-black/50 backdrop-blur-md border border-white/15 hover:border-cyan-500/30 text-white/75 hover:text-cyan-400/80 transition-all duration-300 text-[10px] font-mono uppercase tracking-wider shadow-lg cursor-pointer"
        >
          {shareState === 'copied' ? (
            <Check size={16} aria-hidden="true" className="text-cyan-400" />
          ) : (
            <Link2
              size={16}
              aria-hidden="true"
              className={shareState === 'url-updated' ? 'text-cyan-400' : undefined}
            />
          )}
          <span className="hidden sm:inline">
            {shareState === 'copied'
              ? 'Copied'
              : shareState === 'url-updated'
                ? 'URL Ready'
                : 'Share'}
          </span>
        </button>
        <span role="status" className="sr-only">
          {copyAnnouncement}
        </span>

        <a
          href="https://github.com/jskorupski/Fractal-Diver"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Source Code on GitHub"
          className="flex items-center justify-center sm:justify-start gap-2 w-11 h-11 sm:w-auto sm:px-3 sm:h-9 rounded-lg bg-black/50 backdrop-blur-md border border-white/15 hover:border-cyan-500/30 text-white/75 hover:text-cyan-400/80 transition-all duration-300 group text-[10px] font-mono uppercase tracking-wider shadow-lg"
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
            className={`flex items-center justify-center w-11 h-11 sm:w-9 sm:h-9 rounded-lg backdrop-blur-md border transition-all duration-300 group shadow-lg ${
              debugExpanded
                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400'
                : 'bg-black/50 border-white/15 text-white/75 hover:text-cyan-400 hover:border-cyan-500/30'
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
        onMouseLeave={handleMouseUp}
        onDoubleClick={handleDoubleClick}
        cameraJumpId={cameraJumpId}
      />

      <div
        data-testid="ui-controls-overlay"
        className={`absolute bottom-8 right-4 left-4 sm:left-auto sm:bottom-6 sm:right-6 z-10 flex flex-col items-end gap-3 sm:w-[520px] transition-opacity duration-300 ${
          isDragging && !draggingParam ? 'opacity-20' : 'opacity-100'
        }`}
      >
        <div
          data-testid="main-controls-group"
          className={`flex items-center justify-between sm:justify-start gap-1 p-1 bg-black/60 backdrop-blur-2xl border border-cyan-500/40 rounded-xl shadow-[0_0_30px_rgba(6,182,212,0.25)] w-full overflow-x-auto no-scrollbar transition-opacity duration-300 ${
            draggingParam ? 'opacity-20 pointer-events-none' : 'opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={handleScreenshot}
            disabled={isCapturing}
            aria-label="Download Ultra-HD Wallpaper"
            className={`flex items-center justify-center w-9 sm:w-11 h-11 shrink-0 rounded-lg transition-all duration-300 group ${
              isCapturing
                ? 'bg-cyan-500/20 text-cyan-400 cursor-wait'
                : 'text-white/60 hover:text-cyan-400 hover:bg-cyan-500/10'
            }`}
            title="Download Ultra-HD Wallpaper"
          >
            {isCapturing ? (
              <Loader2
                size={18}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : (
              <Camera size={18} aria-hidden="true" className="group-hover:scale-110 transition-transform duration-300" />
            )}
          </button>

          <div className="w-[1px] h-6 bg-cyan-500/20 shrink-0" />

          <FractalSelector
            fractalType={fractalType}
            onFractalChange={(type) => {
              if (type === fractalTypeRef.current) return;
              const curType = fractalTypeRef.current;
              pushViewToHistory(curType, fractalViewsRef.current[curType]);
              fractalTypeRef.current = type;
              setIsInsideFractal(false);
              startCameraTransition();
              setFractalType(type);
              const savedSlicerEnabled =
                fractalViewsRef.current[type]?.slicer?.enabled ??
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
              updateCurrentView({ slicer: { enabled: newState } });
              if (newState) setSlicerExpanded(true);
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
          onUpdate={(updates) => updateCurrentView({ slicer: updates })}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />

        <ParameterPanel
          fractalType={fractalType}
          parameters={parameters}
          enabled={paramsEnabled}
          onUpdate={(updates) => updateCurrentView({ parameters: updates })}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      </div>
    </main>
  );
}
