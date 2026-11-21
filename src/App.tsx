/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import * as THREE from 'three';
import { Code, Bug, Camera, Loader2 } from 'lucide-react';
import FractalCanvas from './components/FractalCanvas';
import DebugPanel from './components/DebugPanel';
import { InteractionInstructions } from './components/InteractionInstructions';
import { FractalSelector } from './components/FractalSelector';
import { SlicerToggle, SlicerPanel } from './components/SlicerControls';
import { ParameterToggle, ParameterPanel } from './components/ParameterControls';
import { FRACTAL_CONFIGS } from './constants/fractals';
import { usePerformanceAdaptation } from './hooks/usePerformanceAdaptation';
import { useFractalInteraction } from './hooks/useFractalInteraction';
import { getDprBounds } from './utils/dpr';
import { takeWallpaperScreenshot } from './utils/screenshot';

export interface FractalViewDebugUpdate {
  fractalType?: number;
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

/**
 * Main Application Component.
 * Manages the state for fractal selection, camera controls, and UI overlays.
 * Orchestrates interaction logic and performance adaptation.
 */
export default function App() {
  // --- State Management ---
  
  // Current fractal type being rendered (0-5)
  const [fractalType, setFractalType] = useState<number>(0);
  
  // Per-fractal view states to store camera parameters separately
  const [fractalViews, setFractalViews] = useState<Record<number, {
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
  }>>(() => {
    const initial: Record<number, any> = {};
    Object.entries(FRACTAL_CONFIGS).forEach(([key, config]) => {
      initial[parseInt(key)] = {
        zoom: config.zoom,
        offset: new THREE.Vector3(...config.offset),
        rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        parameters: { qualityOffset: 0, ...config.parameters },
        slicer: { ...config.slicer }
      };
    });
    return initial;
  });

  // UI Panel states
  const [paramsEnabled, setParamsEnabled] = useState<boolean>(false);
  const [draggingParam, setDraggingParam] = useState<string | null>(null);
  const [slicerExpanded, setSlicerExpanded] = useState<boolean>(() => {
    const config = FRACTAL_CONFIGS["0"];
    return !config?.slicer.enabled;
  });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [debugExpanded, setDebugExpanded] = useState<boolean>(false);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  
  // Interaction and visibility states
  const [isInteracting, setIsInteracting] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const isTransitioningRef = useRef<boolean>(false);
  isTransitioningRef.current = isTransitioning;
  const [interactionType, setInteractionType] = useState<number>(0); // 0: none, 1: pan/rotate, 2: zoom
  const [isVisible, setIsVisible] = useState<boolean>(true);
  const [isSettledQualityLocked, setIsSettledQualityLocked] = useState<boolean>(false);
  const [viewportSize, setViewportSize] = useState(() => ({
    width: window.innerWidth || 1,
    height: window.innerHeight || 1
  }));
  
  // Refs for tracking state across frames without triggering re-renders
  const containerRef = useRef<HTMLElement>(null);
  const settleTimeRef = useRef<number>(0);
  const renderCountRef = useRef<number>(0);
  const fpsRef = useRef<number>(0);
  const dprRef = useRef<number>(1);
  const lastFpsTimeRef = useRef<number>(0);
  const framesSinceLastFpsRef = useRef<number>(0);

  // --- Performance Adaptation ---
  // Treat active slider dragging and programmatic fractal/camera transitions as interactive
  // so parameter tweaks and camera glides stay smooth at 30fps before progressively refining.
  const activeInteracting = isInteracting || isDragging || isTransitioning;

  const interactiveDprBounds = getDprBounds(viewportSize.width, viewportSize.height, window.devicePixelRatio || 1, false);
  const settledDprBounds = getDprBounds(viewportSize.width, viewportSize.height, window.devicePixelRatio || 1, true);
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
    onFrameTime,
    overrideKnobs
  } = usePerformanceAdaptation(fractalType, activeInteracting, {
    minInteractiveScale,
    minSettledScale
  });

  /**
   * Updates the current fractal view state with a partial update.
   */
  const updateCurrentView = useCallback((updates: Partial<{ 
    zoom: number; 
    offset: THREE.Vector3; 
    rotation: THREE.Quaternion;
    parameters: Partial<{ qualityOffset: number; param1: number; param2: number; param3: number; baseColor: string; accentColor: string }>;
    slicer: Partial<{ enabled: boolean; offset: number; axis: number }>;
  }>) => {
    // Reset settled quality lock when parameters change
    if (updates.parameters || updates.slicer) {
      setIsSettledQualityLocked(false);
    }

    setFractalViews(prev => {
      const current = prev[fractalType];
      return {
        ...prev,
        [fractalType]: {
          ...current,
          ...updates,
          parameters: updates.parameters 
            ? { ...current.parameters, ...updates.parameters }
            : current.parameters,
          slicer: updates.slicer
            ? { ...current.slicer, ...updates.slicer }
            : current.slicer
        }
      };
    });
  }, [fractalType]);

  // --- Interaction Logic ---
  const {
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleWheel,
    lastActualMoveTimeRef
  } = useFractalInteraction({
    fractalType,
    isInteracting,
    setIsInteracting,
    setInteractionType,
    updateCurrentView,
    setFractalViews,
    settleTimeRef,
    setIsSettledQualityLocked
  });

  /**
   * Enters interactive mode for programmatic camera transitions (fractal switch, view reset, or
   * debug camera jump) so camera damping glides at interactive quality/DPR before settling.
   */
  const startCameraTransition = useCallback(() => {
    settleTimeRef.current = 0;
    isTransitioningRef.current = true;
    setIsTransitioning(true);
    setIsSettledQualityLocked(false);
  }, []);

  /**
   * Resets the camera view and slicer to the default configuration.
   */
  const resetView = useCallback(() => {
    const config = FRACTAL_CONFIGS[fractalType.toString()];
    if (config) {
      startCameraTransition();
      updateCurrentView({
        zoom: config.zoom,
        offset: new THREE.Vector3(...config.offset),
        rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        parameters: { ...config.parameters },
        slicer: { ...config.slicer }
      });
    }
  }, [fractalType, startCameraTransition, updateCurrentView]);

  // --- Lifecycle Hooks ---

  // Reset settled quality lock when fractal type changes
  useEffect(() => {
    setIsSettledQualityLocked(false);
  }, [fractalType]);

  // Ensure any pointer/slider interaction unlocks settled quality and resets settle progression
  useEffect(() => {
    if (activeInteracting) {
      setIsSettledQualityLocked(false);
      settleTimeRef.current = 0;
    }
  }, [activeInteracting]);

  // Handle window resize to reset settled quality lock and update viewport bounds
  useEffect(() => {
    let lastWidth = window.innerWidth;
    let lastHeight = window.innerHeight;
    const handleResize = () => {
      const newWidth = window.innerWidth;
      const newHeight = window.innerHeight;
      if (Math.abs(newWidth - lastWidth) > 5 || Math.abs(newHeight - lastHeight) > 5) {
        setIsSettledQualityLocked(false);
        setViewportSize({ width: newWidth || 1, height: newHeight || 1 });
        lastWidth = newWidth;
        lastHeight = newHeight;
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Handle Page Visibility API
  useEffect(() => {
    const handleVisibilityChange = () => setIsVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Attach wheel listener to container
  useEffect(() => {
    const container = containerRef.current;
    if (container) {
      container.addEventListener('wheel', handleWheel, { passive: false });
    }
    return () => {
      if (container) container.removeEventListener('wheel', handleWheel);
    };
  }, [handleWheel]);

  // Keep latest snapshots in refs so window.__FRACTAL_DIVER_DEBUG__ never reads stale closures
  const fractalTypeRef = useRef(fractalType);
  fractalTypeRef.current = fractalType;
  const fractalViewsRef = useRef(fractalViews);
  fractalViewsRef.current = fractalViews;
  const isSettledQualityLockedRef = useRef(isSettledQualityLocked);
  isSettledQualityLockedRef.current = isSettledQualityLocked;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const panelsRef = useRef({ paramsEnabled, slicerExpanded, debugExpanded });
  panelsRef.current = { paramsEnabled, slicerExpanded, debugExpanded };

  // Expose typed headless automation & visual-probe debug bridge
  useEffect(() => {
    const applyFractalType = (nextType: number) => {
      if (!FRACTAL_CONFIGS[nextType.toString()]) return;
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
                zoom: activeView.zoom,
                offset: [activeView.offset.x, activeView.offset.y, activeView.offset.z],
                rotation: [
                  activeView.rotation.x,
                  activeView.rotation.y,
                  activeView.rotation.z,
                  activeView.rotation.w
                ],
                parameters: { ...activeView.parameters },
                slicer: { ...activeView.slicer }
              }
            : null
        };
      },
      setFractalType: applyFractalType,
      setView: (updates) => {
        const targetType =
          updates.fractalType !== undefined ? updates.fractalType : fractalTypeRef.current;
        if (!FRACTAL_CONFIGS[targetType.toString()]) return;
        if (updates.fractalType !== undefined) {
          applyFractalType(targetType);
        } else if (
          updates.zoom !== undefined ||
          updates.offset !== undefined ||
          updates.rotation !== undefined ||
          updates.rotationEuler !== undefined
        ) {
          startCameraTransition();
        } else {
          settleTimeRef.current = 0;
          setIsSettledQualityLocked(false);
        }
        setFractalViews((prev) => {
          const current = prev[targetType];
          if (!current) return prev;
          return {
            ...prev,
            [targetType]: {
              ...current,
              ...(updates.zoom !== undefined ? { zoom: updates.zoom } : {}),
              ...(updates.offset ? { offset: new THREE.Vector3(...updates.offset) } : {}),
              ...(updates.rotationEuler
                ? {
                    rotation: new THREE.Quaternion().setFromEuler(
                      new THREE.Euler(...updates.rotationEuler)
                    )
                  }
                : updates.rotation
                  ? { rotation: new THREE.Quaternion(...updates.rotation) }
                  : {}),
              parameters: updates.parameters
                ? { ...current.parameters, ...updates.parameters }
                : current.parameters,
              slicer: updates.slicer ? { ...current.slicer, ...updates.slicer } : current.slicer
            }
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
        const config = FRACTAL_CONFIGS[targetType.toString()];
        if (!config) return;
        applyFractalType(targetType);
        setFractalViews((prev) => ({
          ...prev,
          [targetType]: {
            zoom: config.zoom,
            offset: new THREE.Vector3(...config.offset),
            rotation: new THREE.Quaternion().setFromEuler(config.rotation),
            parameters: { qualityOffset: 0, ...config.parameters },
            slicer: { ...config.slicer }
          }
        }));
      }
    };

    window.__FRACTAL_DIVER_DEBUG__ = bridge;
    return () => {
      if (window.__FRACTAL_DIVER_DEBUG__ === bridge) {
        delete window.__FRACTAL_DIVER_DEBUG__;
      }
    };
  }, [startCameraTransition]);

  /**
   * Callback for frame timings from the renderer.
   * This is the "Pulse" of the application, orchestrating performance adaptation,
   * smooth transitions ("settling"), and background quality locking.
   */
  const handleFrameTime = useCallback((delta: number, isMoving: boolean) => {
    const now = performance.now();

    let currentlyTransitioning = isTransitioningRef.current;
    if (currentlyTransitioning && !isMoving) {
      currentlyTransitioning = false;
      isTransitioningRef.current = false;
      setIsTransitioning(false);
    }
    const effectiveInteracting = isInteracting || isDragging || currentlyTransitioning;

    // Performance optimization: 
    // If not interacting and quality is already locked (maximum quality for current view reached),
    // we stop updating timers and adaptation logic to save CPU/Battery.
    if (!effectiveInteracting && isSettledQualityLocked && !isMoving) {
      return;
    }

    // FPS Tracking (Updated every 1000ms)
    renderCountRef.current = (renderCountRef.current + 1) % 100;
    framesSinceLastFpsRef.current++;
    if (now - lastFpsTimeRef.current >= 1000) {
      fpsRef.current = Math.round((framesSinceLastFpsRef.current * 1000) / (now - lastFpsTimeRef.current));
      framesSinceLastFpsRef.current = 0;
      lastFpsTimeRef.current = now;
    }

    // isActuallyMoving determines if we are still visually updating (momentum zoom, etc)
    const isActuallyMoving = (now - lastActualMoveTimeRef.current < 100) || isMoving;
    
    // Hold settleTime at 0.0 while interacting or while camera smoothing/momentum is moving
    // so transitions glide cleanly at interactive shader precision before progressively refining.
    if (effectiveInteracting || isMoving) {
      settleTimeRef.current = 0;
    } else {
      settleTimeRef.current = Math.min(1.0, settleTimeRef.current + delta * 2.5);
    }

    // Pipe the frame time into the performance adaptation hook
    const updated = onFrameTime(delta, now);

    // Locking Logic:
    // We lock the quality if:
    // 1. User is not interacting (and no camera transition is in flight).
    // 2. The adaptation hook reports it has reached a stable point (updated === false)
    //    or a fully settled frame has already met/exceeded the 200ms (5fps) settled budget.
    // 3. The visual transition to settled mode is complete (settleTime === 1.0).
    // 4. There is no background movement (momentum/animation).
    if (!effectiveInteracting && (updated === false || delta >= 0.2) && settleTimeRef.current >= 1.0 && !isActuallyMoving) {
      setIsSettledQualityLocked(true);
    }
  }, [isInteracting, isDragging, onFrameTime, isSettledQualityLocked, lastActualMoveTimeRef]);

  // --- Render Calculations ---
  const currentView = fractalViews[fractalType];
  const { zoom, offset, rotation, parameters, slicer } = currentView;
  
  // zoomFactor represents the doubling of magnification relative to the fractal's default zoom.
  // Using zoom / defaultZoom ensures fractals with small initial zoom (e.g. Mandelbox at 0.15)
  // still receive proper LOD iteration boosts as you zoom in.
  const currentConfig = FRACTAL_CONFIGS[fractalType.toString()];
  const defaultZoom = currentConfig?.zoom || 1.0;
  const zoomFactor = Math.max(0, Math.log2(Math.max(1, zoom / defaultZoom)));

  // Boost iterations as we zoom in to maintain 3D structural detail at extreme scales,
  // bounded by each fractal's f32 precision ceiling (especially Mandelbulb's 8^k derivative growth).
  const maxZoomIterBoost = fractalType === 0 ? 6 : 16;
  const finalInteractiveIterations = Math.min(
    (currentConfig?.maxInteractiveIterations || 32) + maxZoomIterBoost,
    Math.max(interactiveIterations, interactiveIterations + Math.min(maxZoomIterBoost, Math.floor(zoomFactor * 1.2)))
  );
  const finalSettledIterations = Math.min(
    (currentConfig?.maxSettledIterations || 64) + maxZoomIterBoost,
    Math.max(settledIterations, settledIterations + Math.min(maxZoomIterBoost, Math.floor(zoomFactor * 1.8)))
  );
  
  // Keep interactiveEpsilon proportional to screen-space pixel size across zoom levels
  // (fractalEngine.ts already scales distance by uniformZoom in world space).
  const finalInteractiveEpsilon = interactiveEpsilon;
  
  const handleScreenshot = async () => {
    if (isCapturing) return;
    setIsCapturing(true);
    try {
      await takeWallpaperScreenshot({
        fractalType,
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
        settledEpsilon
      });
    } catch (e) {
      console.error("Screenshot failed", e);
    } finally {
      setIsCapturing(false);
    }
  };

  return (
    <main 
      className="w-full h-[100dvh] bg-black relative touch-none overflow-hidden" 
      ref={containerRef}
      data-testid="app-container"
    >
      <InteractionInstructions isDragging={isDragging} />
      
      {isCapturing && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 backdrop-blur-md text-cyan-400">
          <Loader2 size={48} className="animate-spin mb-6" />
          <h2 className="text-xl sm:text-2xl font-light tracking-widest uppercase mb-2">Rendering Wallpaper</h2>
          <p className="text-white/60 text-sm tracking-wide">Processing at native device resolution...</p>
        </div>
      )}

      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-30 flex items-center gap-2">
        <a
          href="https://github.com/jskorupski/Fractal-Diver"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 px-3 h-9 rounded-lg bg-black/40 backdrop-blur-md border border-white/5 hover:border-cyan-500/30 text-white/30 hover:text-cyan-400/80 transition-all duration-300 group text-[10px] font-mono uppercase tracking-wider shadow-lg"
          title="View source on GitHub"
        >
          <Code size={16} className="group-hover:rotate-12 transition-transform duration-300" />
          <span className="hidden sm:inline">Source Code</span>
        </a>

        {((import.meta as any).env?.MODE !== 'test') && (
          <button
            onClick={() => setDebugExpanded(!debugExpanded)}
            className={`flex items-center justify-center w-9 h-9 rounded-lg backdrop-blur-md border transition-all duration-300 group shadow-lg ${
              debugExpanded 
                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-400' 
                : 'bg-black/40 border-white/5 text-white/30 hover:text-cyan-400 hover:border-cyan-500/30'
            }`}
            title={debugExpanded ? "Close Debug Panel" : "Open Debug Panel"}
          >
            <Bug size={16} className={`${debugExpanded ? 'scale-110' : 'group-hover:scale-110'} transition-transform duration-300`} />
          </button>
        )}
      </div>

      {((import.meta as any).env?.MODE !== 'test') && (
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
          performanceKnobs={{
            interactiveSteps,
            settledSteps,
            interactiveEpsilon,
            settledEpsilon
          }}
          onUpdateKnobs={(knobs) => {
            overrideKnobs(knobs);
            if (
              knobs.settledIterations !== undefined ||
              knobs.settledEpsilon !== undefined ||
              knobs.settledSteps !== undefined
            ) {
              // Lock settled quality so the automatic controller does not immediately overwrite manual debug overrides
              setIsSettledQualityLocked(true);
            }
          }}
        />
      )}

      <FractalCanvas 
        {...currentView}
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
        onDprChange={(dpr) => { dprRef.current = dpr; }}
        onFrameTime={handleFrameTime}
        settleTimeRef={settleTimeRef}
        isVisible={isVisible}
        slicerEnabled={slicer.enabled}
        slicerOffset={slicer.offset}
        slicerAxis={slicer.axis}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      />

      <div 
        data-testid="ui-controls-overlay"
        className={`absolute bottom-8 right-4 left-4 sm:left-auto sm:bottom-6 sm:right-6 z-10 flex flex-col items-end gap-3 sm:w-[480px] transition-opacity duration-300 ${isDragging && !draggingParam ? 'opacity-20' : 'opacity-100'}`}
      >
        <div 
          data-testid="main-controls-group"
          className={`flex items-center justify-between sm:justify-start gap-1 p-1 bg-black/60 backdrop-blur-2xl border border-cyan-500/40 rounded-xl shadow-[0_0_30px_rgba(6,182,212,0.25)] w-full overflow-x-auto no-scrollbar transition-opacity duration-300 ${draggingParam ? 'opacity-20 pointer-events-none' : 'opacity-100'}`}
        >
          <button
            onClick={handleScreenshot}
            disabled={isCapturing}
            className={`flex items-center justify-center w-11 h-11 shrink-0 rounded-lg transition-all duration-300 group ${
              isCapturing
                ? 'bg-cyan-500/20 text-cyan-400 cursor-wait'
                : 'text-white/60 hover:text-cyan-400 hover:bg-cyan-500/10'
            }`}
            title="Download Ultra-HD Wallpaper"
          >
            {isCapturing ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Camera size={18} className="group-hover:scale-110 transition-transform duration-300" />
            )}
          </button>

          <div className="w-[1px] h-6 bg-cyan-500/20 shrink-0" />

          <FractalSelector 
            fractalType={fractalType}
            onFractalChange={(type) => {
              if (type === fractalType) return;
              startCameraTransition();
              setFractalType(type);
              setSlicerExpanded(!FRACTAL_CONFIGS[type.toString()]?.slicer.enabled);
            }}
            onResetView={resetView}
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
