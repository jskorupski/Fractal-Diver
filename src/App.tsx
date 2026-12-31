/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import FractalCanvas from './components/FractalCanvas';
import { AnchorReticle, type AnchorReticleHandle } from './components/AnchorReticle';
import { CameraRail } from './components/CameraRail';
import { ErrorBoundary } from './components/ErrorBoundary';
import { InteractionInstructions } from './components/InteractionInstructions';
import { StudioDock } from './components/StudioDock';
import { UtilityBar } from './components/UtilityBar';
import { WallpaperOverlay } from './components/WallpaperOverlay';

const DebugPanel = lazy(() => import('./components/DebugPanel'));
const HelpDialog = lazy(() =>
  import('./components/HelpDialog').then((m) => ({ default: m.HelpDialog })),
);
import { useCameraNavigation } from './hooks/useCameraNavigation';
import { useDebugBridge } from './hooks/useDebugBridge';
import { useFractalInteraction } from './hooks/useFractalInteraction';
import { getCpuNavIterations, useFractalViews } from './hooks/useFractalViews';
import { useFrameTiming } from './hooks/useFrameTiming';
import { useGlobalDragCleanup } from './hooks/useGlobalDragCleanup';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { isCompactViewport, useHudOverlays } from './hooks/useHudOverlays';
import { usePerformanceAdaptation } from './hooks/usePerformanceAdaptation';
import { useShareView } from './hooks/useShareView';
import { readBootView, useViewPersistence } from './hooks/useViewPersistence';
import { useViewportDpr } from './hooks/useViewportDpr';
import { useWallpaperExport } from './hooks/useWallpaperExport';
import { getCameraFocalLength, withSlicerInvert } from './utils/cpuFractalDE';
import type { Df64KernelMode, GpuTierConfig } from './utils/gpuTier';
import { resolveAdaptiveTheme } from './utils/theme';
import { formatScaleReadout, type ViewNavMode } from './utils/viewHistory';

export type {
  FractalDiverDebugBridge,
  FractalPanelsDebugUpdate,
  FractalViewDebugUpdate,
} from './utils/debugBridge';

/**
 * Main Application Shell.
 * Composes per-fractal view state, viewport/DPR budgeting, performance adaptation,
 * camera navigation, Studio HUD panels, and WebGPU canvas lifecycle.
 */
export default function App() {
  const [{ bootView, bootedFromSession }] = useState(() => readBootView());
  const containerRef = useRef<HTMLElement>(null);
  const reticleRef = useRef<AnchorReticleHandle | null>(null);
  const [tierInfo, setTierInfo] = useState<GpuTierConfig | null>(null);
  const [activeDf64, setActiveDf64] = useState<boolean>(false);
  const [df64Kernel, setDf64Kernel] = useState<Df64KernelMode | null>(null);
  const [webGpuFatalUnavailable, setWebGpuFatalUnavailable] = useState<boolean>(false);

  const onDragEndRef = useRef<(() => void) | null>(null);
  const onBeforeCameraJumpRef = useRef<(() => void) | null>(null);
  const onRestoreNavModeRef = useRef<((mode: ViewNavMode) => void) | null>(null);
  const { isDragging, setIsDragging, draggingParam, setDraggingParam } = useGlobalDragCleanup({
    onDragEndRef,
  });
  const isDraggingRef = useRef<boolean>(isDragging);
  isDraggingRef.current = isDragging;

  const timing = useFrameTiming({ isDragging });
  const overlays = useHudOverlays({ isInteracting: timing.isInteracting });
  const slicerExpandedRef = useRef<boolean>(overlays.slicerExpanded);
  slicerExpandedRef.current = overlays.slicerExpanded;
  const [helpMounted, setHelpMounted] = useState(false);
  const [debugMounted, setDebugMounted] = useState(false);
  useEffect(() => {
    if (overlays.helpOpen && !helpMounted) setHelpMounted(true);
  }, [overlays.helpOpen, helpMounted]);
  useEffect(() => {
    if (overlays.debugExpanded && !debugMounted) setDebugMounted(true);
  }, [overlays.debugExpanded, debugMounted]);

  const handleFractalChangedOverlays = useCallback(() => {
    overlays.setSlicerExpanded(false);
    overlays.setWorldPickerOpen(false);
  }, [overlays.setSlicerExpanded, overlays.setWorldPickerOpen]);

  const views = useFractalViews({
    bootView,
    settleTimeRef: timing.settleTimeRef,
    setIsSettledQualityLocked: timing.setIsSettledQualityLocked,
    startCameraTransition: timing.startCameraTransition,
    resetTilesAndRef: timing.resetTilesAndRef,
    onFractalChangedOverlays: handleFractalChangedOverlays,
    onBeforeCameraJumpRef,
    onRestoreNavModeRef,
  });

  const viewport = useViewportDpr({
    fractalType: views.fractalType,
    currentView: views.currentView,
    activeDf64,
    df64Kernel,
    tierInfo,
    settleTimeRef: timing.settleTimeRef,
    setIsSettledQualityLocked: timing.setIsSettledQualityLocked,
  });

  const adaptation = usePerformanceAdaptation(views.fractalType, timing.activeInteracting, {
    minInteractiveScale: viewport.minInteractiveScale,
    minSettledScale: viewport.minSettledScale,
    maxInteractiveDpr: viewport.interactiveDprBounds.maxDpr,
    cameraJumpId: views.cameraJumpId,
    ...(tierInfo
      ? {
          tierId: tierInfo.id,
          interactiveTargetMs: tierInfo.interactiveTargetMs,
          sliceBudgetMs: tierInfo.sliceBudgetMs,
          maxTileCount: tierInfo.maxTileCount,
          defaultSettledSamples: tierInfo.defaultSettledSamples,
          allowInteractiveF32Fallback: tierInfo.allowInteractiveF32Fallback,
          isDeepZoom: viewport.isDeepZoom,
          df64Kernel,
          zoom: views.currentView?.zoom,
          precisionDemand: viewport.precisionDemand,
        }
      : {}),
  });
  views.interactiveIterationsRef.current = adaptation.interactiveIterations;

  const isCanvasInteracting =
    timing.isInteracting && (timing.interactionType === 1 || timing.interactionType === 2);
  const isSliderDragging = isDragging && draggingParam !== null;
  const isUiFaded = isCanvasInteracting || isDragging;
  const hideChromeOnDrag = isCanvasInteracting || (isDragging && !draggingParam);

  const nav = useCameraNavigation({
    fractalType: views.fractalType,
    currentView: views.currentView,
    fractalTypeRef: views.fractalTypeRef,
    fractalViewsRef: views.fractalViewsRef,
    interactiveIterationsRef: views.interactiveIterationsRef,
    isInsideFractalRef: views.isInsideFractalRef,
    setIsInsideFractal: views.setIsInsideFractal,
    isInteractingRef: timing.isInteractingRef,
    setIsInteracting: timing.setIsInteracting,
    setInteractionType: timing.setInteractionType,
    viewportSizeRef: viewport.viewportSizeRef,
    reticleRef,
    isUiFaded,
    initialNavMode: bootView?.navMode ?? bootView?.view.navMode ?? 'inspect',
    getActiveFocalLength: views.getActiveFocalLength,
    syncInsideForView: views.syncInsideForView,
    patchFractalView: views.patchFractalView,
    pushViewToHistory: views.pushViewToHistory,
    startCameraTransition: timing.startCameraTransition,
    setCameraJumpId: views.setCameraJumpId,
    setKeyboardDragResetNonce: views.setKeyboardDragResetNonce,
    showNavNotice: overlays.showNavNotice,
  });
  views.syncViewContext(nav.navMode, viewport.viewportSize);
  onBeforeCameraJumpRef.current = () => nav.stopFlyHold(false);
  onRestoreNavModeRef.current = (mode) => {
    nav.navModeRef.current = mode;
    nav.setNavMode(mode);
  };

  const interaction = useFractalInteraction({
    fractalType: views.fractalType,
    isInteracting: timing.isInteracting,
    isInside: views.isInsideFractal,
    navMode: nav.navMode,
    setIsInteracting: timing.setIsInteracting,
    setInteractionType: timing.setInteractionType,
    updateCurrentView: views.updateCurrentView,
    setFractalViews: views.setFractalViewsFromInteraction,
    settleTimeRef: timing.settleTimeRef,
    setIsSettledQualityLocked: timing.setIsSettledQualityLocked,
    containerRef,
    adaptiveIterations: getCpuNavIterations(views.fractalType, adaptation.interactiveIterations),
    currentView: views.currentView,
    onGestureWaypoint: views.handleGestureWaypoint,
    onBeforeDive: views.handleGestureWaypoint,
    onStartTransition: timing.startCameraTransition,
    onReticleCue: nav.handleReticleCue,
    onSurfaceOneLevel: nav.handleSurfaceOneLevel,
    onInteriorChange: views.setIsInsideFractal,
    cameraJumpId: views.cameraJumpId,
    keyboardDragResetNonce: views.keyboardDragResetNonce,
  });

  timing.syncRuntimeDeps({
    fractalType: views.fractalType,
    onFrameTime: adaptation.onFrameTime,
    overrideKnobs: adaptation.overrideKnobs,
    resetKnobs: adaptation.resetKnobs,
    resetSettledTiles: adaptation.resetSettledTiles,
    lastActualMoveTimeRef: interaction.lastActualMoveTimeRef,
  });
  nav.bindLastActualMoveTimeRef(interaction.lastActualMoveTimeRef);
  onDragEndRef.current = () => {
    const curView = views.fractalViewsRef.current[views.fractalTypeRef.current];
    if (curView) {
      views.syncInsideForView(
        views.fractalTypeRef.current,
        curView,
        curView.parameters,
        withSlicerInvert(curView.slicer, curView.renderConfig),
        views.interactiveIterationsRef.current,
      );
    }
  };

  const share = useShareView({
    fractalTypeRef: views.fractalTypeRef,
    fractalViewsRef: views.fractalViewsRef,
    navModeRef: nav.navModeRef,
  });
  const targetFocalLength = getCameraFocalLength(
    nav.navMode,
    viewport.viewportSize.width,
    viewport.viewportSize.height,
  );
  const wallpaper = useWallpaperExport({
    fractalType: views.fractalType,
    currentView: views.currentView,
    settledIterations: adaptation.settledIterations,
    settledSteps: adaptation.settledSteps,
    interactiveSteps: adaptation.interactiveSteps,
    interactiveEpsilon: adaptation.interactiveEpsilon,
    settledEpsilon: adaptation.settledEpsilon,
    targetFocalLength,
    navMode: nav.navMode,
    // Avoid a competing export-device FMA probe while the live probe is still pending (`null`).
    useFma: df64Kernel === 'fma',
    webGpuUnavailable: webGpuFatalUnavailable,
  });

  const handleBeforeHashRestore = useCallback(() => {
    nav.stopFlyHold(false);
    setIsDragging(false);
    setDraggingParam(null);
    views.setCameraJumpId((n) => n + 1);
  }, [nav.stopFlyHold, setDraggingParam, setIsDragging, views.setCameraJumpId]);

  useViewPersistence({
    bootedFromSession,
    fractalTypeRef: views.fractalTypeRef,
    fractalViewsRef: views.fractalViewsRef,
    isCapturingRef: wallpaper.isCapturingRef,
    navModeRef: nav.navModeRef,
    viewHistoryRef: views.viewHistoryRef,
    redoHistoryRef: views.redoHistoryRef,
    pushViewToHistory: views.pushViewToHistory,
    restoreDecodedView: views.restoreDecodedView,
    onBeforeRestore: handleBeforeHashRestore,
  });

  const { closeOverlays, setSlicerExpanded, setWorldPickerOpen, setOverflowOpen, setHelpOpen, setDebugExpanded, setUiHidden, handleOpenWorldPickerWithFocus } = overlays;
  const {
    fractalTypeRef,
    fractalViewsRef,
    interactiveIterationsRef,
    updateCurrentView,
    syncInsideForView,
  } = views;
  const { handleCopyShareLink } = share;
  const { handleScreenshot } = wallpaper;

  const handleToggleSlicerPopover = useCallback(() => {
    closeOverlays('slicer');
    const nextOpen = !slicerExpandedRef.current;
    slicerExpandedRef.current = nextOpen;
    setSlicerExpanded(nextOpen);
    if (nextOpen) {
      const curType = fractalTypeRef.current;
      const curView = fractalViewsRef.current[curType];
      if (curView && !curView.slicer.enabled) {
        updateCurrentView({ slicer: { enabled: true } });
        syncInsideForView(
          curType,
          curView,
          curView.parameters,
          withSlicerInvert({ ...curView.slicer, enabled: true }, curView.renderConfig),
          interactiveIterationsRef.current,
        );
      }
    }
  }, [closeOverlays, fractalTypeRef, fractalViewsRef, interactiveIterationsRef, setSlicerExpanded, syncInsideForView, updateCurrentView]);

  const handleRestoreUi = useCallback(() => setUiHidden(false), [setUiHidden]);
  const handleCopyShareLinkAction = useCallback(() => { void handleCopyShareLink(); }, [handleCopyShareLink]);
  const handleScreenshotAction = useCallback(() => { void handleScreenshot(); }, [handleScreenshot]);
  const handleOpenHelp = useCallback(() => {
    setOverflowOpen(false);
    setHelpOpen(true);
  }, [setHelpOpen, setOverflowOpen]);
  const handleToggleOverflow = useCallback(() => {
    closeOverlays('overflow');
    setOverflowOpen((prev) => !prev);
  }, [closeOverlays, setOverflowOpen]);
  const handleCloseOverflow = useCallback(() => setOverflowOpen(false), [setOverflowOpen]);
  const handleToggleDebug = useCallback(() => {
    const next = !overlays.debugExpanded;
    if (next && isCompactViewport()) closeOverlays('debug');
    setDebugExpanded(next);
  }, [closeOverlays, overlays.debugExpanded, setDebugExpanded]);
  const handleHideUi = useCallback(() => setUiHidden(true), [setUiHidden]);

  const handleCloseWorldPicker = useCallback(
    (restoreFocus?: boolean) => {
      setWorldPickerOpen(false);
      if (restoreFocus) overlays.worldTriggerRef.current?.focus();
    },
    [overlays.worldTriggerRef, setWorldPickerOpen],
  );
  const handleOpenWorldPicker = useCallback(
    (idx?: number, viaSpace?: boolean) =>
      handleOpenWorldPickerWithFocus(idx, viaSpace, fractalTypeRef.current),
    [fractalTypeRef, handleOpenWorldPickerWithFocus],
  );
  const handleCloseSlicer = useCallback(() => setSlicerExpanded(false), [setSlicerExpanded]);
  const handleToggleSlicerEnabled = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const enabled = !curView.slicer.enabled;
    updateCurrentView({ slicer: { enabled } });
    syncInsideForView(
      curType,
      curView,
      curView.parameters,
      withSlicerInvert({ ...curView.slicer, enabled }, curView.renderConfig),
      interactiveIterationsRef.current,
    );
  }, [fractalTypeRef, fractalViewsRef, interactiveIterationsRef, syncInsideForView, updateCurrentView]);
  const handleToggleSlicerInvert = useCallback(() => {
    const curType = fractalTypeRef.current;
    const curView = fractalViewsRef.current[curType];
    if (!curView) return;
    const nextInvert = !curView.renderConfig.flags.slicerInvert;
    updateCurrentView({
      renderConfig: { flags: { slicerInvert: nextInvert } },
    });
    if (curView.slicer.enabled) {
      syncInsideForView(
        curType,
        curView,
        curView.parameters,
        { ...curView.slicer, invert: nextInvert },
        interactiveIterationsRef.current,
      );
    }
  }, [fractalTypeRef, fractalViewsRef, interactiveIterationsRef, syncInsideForView, updateCurrentView]);
  const handleUpdateSlicer = useCallback(
    (updates: { offset?: number; axis?: number }) => {
      updateCurrentView({ slicer: updates });
      if (!isDraggingRef.current || updates.axis !== undefined) {
        const curType = fractalTypeRef.current;
        const curView = fractalViewsRef.current[curType];
        if (curView) {
          syncInsideForView(
            curType,
            curView,
            curView.parameters,
            withSlicerInvert({ ...curView.slicer, ...updates }, curView.renderConfig),
            interactiveIterationsRef.current,
          );
        }
      }
    },
    [fractalTypeRef, fractalViewsRef, interactiveIterationsRef, syncInsideForView, updateCurrentView],
  );
  const handleCloseParams = useCallback(() => overlays.setParamsEnabled(false), [overlays.setParamsEnabled]);
  const handleUpdateParameters = useCallback(
    (updates: {
      param1?: number;
      param2?: number;
      param3?: number;
      baseColor?: string;
      accentColor?: string;
    }) => {
      updateCurrentView({ parameters: updates });
      if (
        !isDraggingRef.current &&
        (updates.param1 !== undefined || updates.param2 !== undefined || updates.param3 !== undefined)
      ) {
        const curType = fractalTypeRef.current;
        const curView = fractalViewsRef.current[curType];
        if (curView) {
          syncInsideForView(
            curType,
            curView,
            { ...curView.parameters, ...updates },
            withSlicerInvert(curView.slicer, curView.renderConfig),
            interactiveIterationsRef.current,
          );
        }
      }
    },
    [fractalTypeRef, fractalViewsRef, interactiveIterationsRef, syncInsideForView, updateCurrentView],
  );
  const handleUpdateRenderConfig = useCallback(
    (updates: Parameters<typeof updateCurrentView>[0]['renderConfig']) => {
      updateCurrentView({ renderConfig: updates });
    },
    [updateCurrentView],
  );

  useGlobalShortcuts({
    containerRef,
    isCapturingRef: wallpaper.isCapturingRef,
    views,
    overlays,
    timing,
    nav,
    handleToggleSlicerPopover,
    handleWheel: interaction.handleWheel,
  });
  useDebugBridge({ views, timing, viewport, overlays, onBeforeCameraJumpRef });

  const { position, focusDist, parameters, slicer, renderConfig } = views.currentView;
  const performanceKnobs = useMemo(
    () => ({
      interactiveSteps: adaptation.interactiveSteps,
      settledSteps: adaptation.settledSteps,
      interactiveEpsilon: adaptation.interactiveEpsilon,
      settledEpsilon: adaptation.settledEpsilon,
    }),
    [adaptation.interactiveSteps, adaptation.settledSteps, adaptation.interactiveEpsilon, adaptation.settledEpsilon],
  );
  const adaptiveTheme = useMemo(
    () => resolveAdaptiveTheme(views.fractalType, parameters.baseColor, renderConfig.atmosphere.skyColor),
    [views.fractalType, parameters.baseColor, renderConfig.atmosphere.skyColor],
  );
  const { slicerStates, paletteStates } = useMemo(() => {
    if (!overlays.worldPickerOpen) return { slicerStates: undefined, paletteStates: undefined };
    const sl: Record<number, boolean> = {};
    const pal: Record<number, readonly [string | undefined, string | undefined]> = {};
    for (const [k, v] of Object.entries(views.fractalViews)) {
      const id = Number(k);
      sl[id] = Boolean(v.slicer.enabled);
      pal[id] = [v.parameters.baseColor, v.parameters.accentColor];
    }
    return { slicerStates: sl, paletteStates: pal };
  }, [overlays.worldPickerOpen, views.fractalViews]);

  const hasOpenDockPanel = overlays.worldPickerOpen || overlays.paramsEnabled || overlays.slicerExpanded;
  const isTestMode = (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test';
  const showRefiningChip =
    timing.isRefiningVisible &&
    viewport.isVisible &&
    !wallpaper.isWebGpuUnavailable &&
    !overlays.uiHidden &&
    !hideChromeOnDrag &&
    !overlays.navNotice &&
    !overlays.worldPickerOpen &&
    !wallpaper.isCapturing &&
    !overlays.helpOpen;
  const showWhisper =
    !isTestMode &&
    !showRefiningChip &&
    !overlays.whisperDismissed &&
    !hasOpenDockPanel &&
    !overlays.debugExpanded &&
    !overlays.helpOpen &&
    !overlays.overflowOpen &&
    !overlays.navNotice &&
    !isUiFaded &&
    !overlays.uiHidden;
  const scaleReadout = useMemo(() => formatScaleReadout(focusDist), [focusDist]);
  const stageStyle = useMemo(
    () =>
      ({
        '--fd-accent': adaptiveTheme.accent,
        '--fd-accent-rgb': adaptiveTheme.accentRgb,
        '--fd-hue': String(adaptiveTheme.hue),
      }) as CSSProperties,
    [adaptiveTheme],
  );

  return (
    <main
      className="fd-app-stage w-full bg-black relative overflow-hidden"
      ref={containerRef}
      data-testid="app-container"
      data-panel-open={hasOpenDockPanel || overlays.debugExpanded ? 'true' : undefined}
      data-bright-backdrop={adaptiveTheme.brightBackdrop ? 'true' : undefined}
      data-color-drag={draggingParam?.startsWith('color-') ? 'true' : undefined}
      style={stageStyle}
    >
      <InteractionInstructions
        isDragging={isUiFaded}
        isHidden={overlays.uiHidden}
        fractalType={views.fractalType}
        slicerEnabled={slicer.enabled}
        slicerAxis={slicer.axis}
        isInside={views.isInsideFractal}
        flyMode={nav.navMode === 'fly'}
      />
      <p id="fractal-diver-description" className="sr-only">
        Explore 6 real-time 3D mathematical fractals in your browser with WebGPU and 64-bit WGSL
        raymarching: Mandelbulb, Menger Sponge, Julia Quaternion, Sierpinski Tetrahedron,
        Mandelbox, and Apollonian Gasket. Sculpt parameters, slice cross-sections, fly inside
        hollow structures, share views, and export native-resolution wallpapers.
      </p>
      <AnchorReticle ref={reticleRef} />
      {(overlays.helpOpen || helpMounted) && (
        <ErrorBoundary variant="overlay" onDismiss={overlays.handleCloseHelp}>
          <Suspense fallback={null}>
            <HelpDialog open={overlays.helpOpen} onClose={overlays.handleCloseHelp} />
          </Suspense>
        </ErrorBoundary>
      )}
      <WallpaperOverlay
        isCapturing={wallpaper.isCapturing}
        captureDims={wallpaper.captureDims}
        captureOverlayRef={wallpaper.captureOverlayRef}
        captureError={wallpaper.captureError}
        onDismissCaptureError={wallpaper.dismissCaptureError}
        pendingSave={wallpaper.pendingSave}
        onSavePendingWallpaper={() => {
          void wallpaper.savePendingWallpaper();
        }}
        onDismissPendingSave={wallpaper.dismissPendingSave}
      />
      <UtilityBar
        topRightRef={overlays.topRightRef}
        shareButtonRef={share.shareButtonRef}
        moreButtonRef={overlays.moreButtonRef}
        fallbackShareInputRef={share.fallbackShareInputRef}
        uiHidden={overlays.uiHidden}
        isUiFaded={isUiFaded}
        isTestMode={isTestMode}
        isCapturing={wallpaper.isCapturing}
        isWebGpuUnavailable={wallpaper.isWebGpuUnavailable}
        helpOpen={overlays.helpOpen}
        overflowOpen={overlays.overflowOpen}
        debugExpanded={overlays.debugExpanded}
        shareState={share.shareState}
        shareText={share.shareText}
        shareAriaLabel={share.shareAriaLabel}
        copyAnnouncement={share.copyAnnouncement}
        fallbackShareUrl={share.fallbackShareUrl}
        onRestoreUi={handleRestoreUi}
        onCopyShareLink={handleCopyShareLinkAction}
        onCloseFallbackShare={share.closeFallbackShare}
        onScreenshot={handleScreenshotAction}
        onOpenHelp={handleOpenHelp}
        onToggleOverflow={handleToggleOverflow}
        onCloseOverflow={handleCloseOverflow}
        onResetView={views.resetView}
        onToggleDebug={handleToggleDebug}
        onHideUi={handleHideUi}
      />
      {!isTestMode && (overlays.debugExpanded || debugMounted) && (
        <ErrorBoundary variant="overlay" onDismiss={overlays.handleCloseDebug}>
          <Suspense fallback={null}>
            <DebugPanel
              expanded={overlays.debugExpanded}
              onClose={overlays.handleCloseDebug}
              currentInteractiveIterations={adaptation.interactiveIterations}
              currentSettledIterations={adaptation.settledIterations}
              settleTimeRef={timing.settleTimeRef}
              fractalType={views.fractalType}
              renderCountRef={timing.renderCountRef}
              fpsRef={timing.fpsRef}
              dprRef={viewport.dprRef}
              tileCountRef={timing.tileCountRef}
              gpuTierId={tierInfo?.id}
              activeDf64={activeDf64}
              df64Kernel={df64Kernel ?? undefined}
              viewportSize={viewport.viewportSize}
              isInteracting={overlays.debugExpanded && timing.activeInteracting}
              isSettledQualityLocked={timing.isSettledQualityLocked}
              performanceKnobs={performanceKnobs}
              onUpdateKnobs={timing.handleUpdateDebugKnobs}
              onResetKnobs={timing.handleResetDebugKnobs}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <ErrorBoundary variant="canvas">
        <FractalCanvas
        {...views.currentView}
        cameraPosition={position}
        focusDist={focusDist}
        focalLength={targetFocalLength}
        fractalType={views.fractalType}
        isInteracting={timing.activeInteracting}
        interactionType={timing.interactionType}
        isSettledQualityLocked={timing.isSettledQualityLocked}
        adaptiveIterations={adaptation.interactiveIterations}
        adaptiveSettledIterations={adaptation.settledIterations}
        interactiveSteps={adaptation.interactiveSteps}
        settledSteps={adaptation.settledSteps}
        interactiveEpsilon={adaptation.interactiveEpsilon}
        settledEpsilon={adaptation.settledEpsilon}
        interactiveResolutionScale={adaptation.interactiveResolutionScale}
        settledResolutionScale={adaptation.settledResolutionScale}
        settledTileCount={adaptation.settledTileCount}
        targetSettledSamples={adaptation.targetSettledSamples}
        forceInteractiveF32={adaptation.forceInteractiveF32}
        onDprChange={viewport.handleDprChange}
        onTierDetected={setTierInfo}
        onPrecisionModeChange={setActiveDf64}
        onDf64KernelChange={setDf64Kernel}
        onWebGpuUnavailableChange={setWebGpuFatalUnavailable}
        onAccumulationInvalidated={timing.handleAccumulationInvalidated}
        onSettledRenderActiveChange={timing.handleSettledRenderActiveChange}
        onFrameTime={timing.handleFrameTime}
        settleTimeRef={timing.settleTimeRef}
        devicePixelRatio={viewport.devicePixelRatio}
        minInteractiveScale={viewport.minInteractiveScale}
        df64Kernel={df64Kernel}
        isVisible={viewport.isVisible}
        slicerEnabled={slicer.enabled}
        slicerOffset={slicer.offset}
        slicerAxis={slicer.axis}
        renderConfig={renderConfig}
        onTouchStart={interaction.handleTouchStart}
        onTouchMove={interaction.handleTouchMove}
        onTouchEnd={interaction.handleTouchEnd}
        onTouchCancel={interaction.handleTouchCancel}
        onMouseDown={interaction.handleMouseDown}
        onMouseMove={interaction.handleMouseMove}
        onMouseUp={interaction.handleMouseUp}
        onDoubleClick={interaction.handleDoubleClick}
        cameraJumpId={views.cameraJumpId}
        wallSlideId={(views.currentView as { orbitWallSlideId?: number } | undefined)?.orbitWallSlideId}
        />
      </ErrorBoundary>
      <StudioDock
        dockOverlayRef={overlays.dockOverlayRef}
        fractalType={views.fractalType}
        parameters={parameters}
        slicer={slicer}
        renderConfig={renderConfig}
        hasOpenDockPanel={hasOpenDockPanel}
        debugExpanded={overlays.debugExpanded}
        uiHidden={overlays.uiHidden}
        hideChromeOnDrag={hideChromeOnDrag}
        navNotice={overlays.navNotice}
        showWhisper={showWhisper}
        showRefiningChip={showRefiningChip}
        isTouchDevice={viewport.isTouchDevice}
        worldPickerOpen={overlays.worldPickerOpen}
        worldListboxId={overlays.worldListboxId}
        worldTriggerRef={overlays.worldTriggerRef}
        worldInitialFocusRef={overlays.worldInitialFocusRef}
        worldOpenedViaSpaceRef={overlays.worldOpenedViaSpaceRef}
        slicerStates={slicerStates}
        paletteStates={paletteStates}
        slicerExpanded={overlays.slicerExpanded}
        paramsEnabled={overlays.paramsEnabled}
        isDragging={isDragging}
        draggingParam={draggingParam}
        canUndo={views.viewHistory.length > 0}
        canRedo={views.redoHistory.length > 0}
        onDismissWhisper={overlays.dismissWhisper}
        onSelectFractal={views.handleSelectFractal}
        onCloseWorldPicker={handleCloseWorldPicker}
        onToggleWorldPicker={overlays.handleToggleWorldPicker}
        onOpenWorldPickerWithFocus={handleOpenWorldPicker}
        onToggleSlicerPopover={handleToggleSlicerPopover}
        onCloseSlicer={handleCloseSlicer}
        onToggleSlicerEnabled={handleToggleSlicerEnabled}
        onToggleSlicerInvert={handleToggleSlicerInvert}
        onUpdateSlicer={handleUpdateSlicer}
        onToggleSculptPopover={overlays.handleToggleSculptPopover}
        onCloseParams={handleCloseParams}
        onResetParams={views.handleResetParams}
        onUpdateParameters={handleUpdateParameters}
        onUpdateRenderConfig={handleUpdateRenderConfig}
        onStepBack={views.handleStepBack}
        onStepForward={views.handleStepForward}
        setIsDragging={setIsDragging}
        setDraggingParam={setDraggingParam}
      />
      <CameraRail
        navMode={nav.navMode}
        flyHoldDir={nav.flyHoldDir}
        isFlyHolding={nav.isFlyHolding}
        hideChromeOnDrag={hideChromeOnDrag}
        uiHidden={overlays.uiHidden}
        isSliderDragging={isSliderDragging}
        isAtPrecisionLimit={nav.isAtPrecisionLimit}
        canSurface={nav.canSurface}
        canOverview={nav.canOverview}
        scaleReadout={scaleReadout}
        onZoomInOneLevel={nav.handleZoomInOneLevel}
        onSurfaceOneLevelClick={nav.handleSurfaceOneLevelClick}
        onSurfaceToOverview={nav.handleSurfaceToOverview}
        onToggleNavMode={nav.toggleNavMode}
        onFlyPointerDown={nav.handleFlyPointerDown}
        onFlyClick={nav.handleFlyClick}
      />
    </main>
  );
}
