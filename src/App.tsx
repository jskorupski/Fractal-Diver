/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import FractalCanvas from './components/FractalCanvas';
import { AnchorReticle, type AnchorReticleHandle } from './components/AnchorReticle';
import { CameraRail } from './components/CameraRail';
import DebugPanel from './components/DebugPanel';
import { HelpDialog } from './components/HelpDialog';
import { InteractionInstructions } from './components/InteractionInstructions';
import type { RefiningStatusChipHandle } from './components/RefiningStatusChip';
import { StudioDock } from './components/StudioDock';
import { UtilityBar } from './components/UtilityBar';
import { WallpaperOverlay } from './components/WallpaperOverlay';
import { useCameraNavigation } from './hooks/useCameraNavigation';
import { useDebugBridge } from './hooks/useDebugBridge';
import { useFractalInteraction } from './hooks/useFractalInteraction';
import { getCpuNavIterations, useFractalViews } from './hooks/useFractalViews';
import { useFrameTiming } from './hooks/useFrameTiming';
import { useGlobalDragCleanup } from './hooks/useGlobalDragCleanup';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { useHudOverlays } from './hooks/useHudOverlays';
import { usePerformanceAdaptation } from './hooks/usePerformanceAdaptation';
import { useShareView } from './hooks/useShareView';
import { readBootView, useViewPersistence } from './hooks/useViewPersistence';
import { useViewportDpr } from './hooks/useViewportDpr';
import { useWallpaperExport } from './hooks/useWallpaperExport';
import { getCameraFocalLength } from './utils/cpuFractalDE';
import type { Df64KernelMode, GpuTierConfig } from './utils/gpuTier';
import { resolveAdaptiveTheme } from './utils/theme';
import { formatScaleReadout } from './utils/viewHistory';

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
  const refiningChipRef = useRef<RefiningStatusChipHandle | null>(null);
  const [tierInfo, setTierInfo] = useState<GpuTierConfig | null>(null);
  const [activeDf64, setActiveDf64] = useState<boolean>(false);
  const [df64Kernel, setDf64Kernel] = useState<Df64KernelMode>('split');

  const onDragEndRef = useRef<(() => void) | null>(null);
  const { isDragging, setIsDragging, draggingParam, setDraggingParam } = useGlobalDragCleanup({
    onDragEndRef,
  });

  const timing = useFrameTiming({ isDragging, refiningChipRef });
  const overlays = useHudOverlays({ isInteracting: timing.isInteracting });

  const handleFractalChangedOverlays = useCallback(() => {
    overlays.setSlicerExpanded(false);
    overlays.setWorldPickerOpen(false);
  }, [overlays]);

  const views = useFractalViews({
    bootView,
    settleTimeRef: timing.settleTimeRef,
    setIsSettledQualityLocked: timing.setIsSettledQualityLocked,
    startCameraTransition: timing.startCameraTransition,
    resetTilesAndRef: timing.resetTilesAndRef,
    onFractalChangedOverlays: handleFractalChangedOverlays,
  });

  const viewport = useViewportDpr({
    fractalType: views.fractalType,
    currentView: views.currentView,
    activeDf64,
    tierInfo,
    settleTimeRef: timing.settleTimeRef,
    setIsSettledQualityLocked: timing.setIsSettledQualityLocked,
  });

  const adaptation = usePerformanceAdaptation(views.fractalType, timing.activeInteracting, {
    minInteractiveScale: viewport.minInteractiveScale,
    minSettledScale: viewport.minSettledScale,
    maxInteractiveDpr: viewport.interactiveDprBounds.maxDpr,
    ...(tierInfo
      ? {
          tierId: tierInfo.id,
          interactiveTargetMs: tierInfo.interactiveTargetMs,
          sliceBudgetMs: tierInfo.sliceBudgetMs,
          maxTileCount: tierInfo.maxTileCount,
          defaultSettledSamples: tierInfo.defaultSettledSamples,
          allowInteractiveF32Fallback: tierInfo.allowInteractiveF32Fallback,
          isDeepZoom: viewport.isDeepZoom,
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
    cameraJumpId: views.cameraJumpId + views.keyboardDragResetNonce,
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
        curView.slicer,
        views.interactiveIterationsRef.current,
      );
    }
  };

  const share = useShareView({ fractalTypeRef: views.fractalTypeRef, fractalViewsRef: views.fractalViewsRef });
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
  });

  useViewPersistence({
    bootedFromSession,
    fractalTypeRef: views.fractalTypeRef,
    fractalViewsRef: views.fractalViewsRef,
    isCapturingRef: wallpaper.isCapturingRef,
    pushViewToHistory: views.pushViewToHistory,
    restoreDecodedView: views.restoreDecodedView,
  });

  const handleToggleSlicerPopover = useCallback(() => {
    overlays.closeOverlays('slicer');
    overlays.setSlicerExpanded((wasOpen) => {
      const nextOpen = !wasOpen;
      if (nextOpen) {
        const curType = views.fractalTypeRef.current;
        const curView = views.fractalViewsRef.current[curType];
        if (curView && !curView.slicer.enabled) {
          views.updateCurrentView({ slicer: { enabled: true } });
          views.syncInsideForView(
            curType,
            curView,
            curView.parameters,
            { ...curView.slicer, enabled: true },
            views.interactiveIterationsRef.current,
          );
        }
      }
      return nextOpen;
    });
  }, [overlays, views]);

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
  useDebugBridge({ views, timing, viewport, overlays });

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
    () => resolveAdaptiveTheme(views.fractalType, parameters.baseColor),
    [views.fractalType, parameters.baseColor],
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
  const canRefine = tierInfo !== null && !wallpaper.isWebGpuUnavailable && viewport.isVisible;
  useEffect(() => {
    timing.syncRefiningEligibility(canRefine);
  }, [canRefine, timing.syncRefiningEligibility]);

  const showRefiningChip =
    timing.isRefiningVisible &&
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
  const syncInside = (nextParams = parameters, nextSlicer = slicer) =>
    views.syncInsideForView(views.fractalType, views.currentView, nextParams, nextSlicer, adaptation.interactiveIterations);

  return (
    <main
      className="fd-app-stage w-full h-dvh bg-black relative overflow-hidden"
      ref={containerRef}
      data-testid="app-container"
      data-panel-open={hasOpenDockPanel || overlays.debugExpanded ? 'true' : undefined}
      data-bright-backdrop={adaptiveTheme.brightBackdrop ? 'true' : undefined}
      style={{
        '--fd-accent': adaptiveTheme.accent,
        '--fd-accent-rgb': adaptiveTheme.accentRgb,
        '--fd-hue': String(adaptiveTheme.hue),
      } as CSSProperties}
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
      <AnchorReticle ref={reticleRef} />
      <HelpDialog open={overlays.helpOpen} onClose={overlays.handleCloseHelp} />
      <WallpaperOverlay
        isCapturing={wallpaper.isCapturing}
        captureDims={wallpaper.captureDims}
        captureOverlayRef={wallpaper.captureOverlayRef}
        captureError={wallpaper.captureError}
        onDismissCaptureError={wallpaper.dismissCaptureError}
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
        onRestoreUi={() => overlays.setUiHidden(false)}
        onCopyShareLink={() => { void share.handleCopyShareLink(); }}
        onCloseFallbackShare={share.closeFallbackShare}
        onScreenshot={() => { void wallpaper.handleScreenshot(); }}
        onOpenHelp={() => { overlays.setOverflowOpen(false); overlays.setHelpOpen(true); }}
        onToggleOverflow={() => { overlays.closeOverlays('overflow'); overlays.setOverflowOpen((prev) => !prev); }}
        onCloseOverflow={() => overlays.setOverflowOpen(false)}
        onResetView={views.resetView}
        onToggleDebug={() => overlays.setDebugExpanded((prev) => !prev)}
        onHideUi={() => overlays.setUiHidden(true)}
      />
      {!isTestMode && (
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
          df64Kernel={df64Kernel}
          viewportSize={viewport.viewportSize}
          isInteracting={overlays.debugExpanded && timing.activeInteracting}
          performanceKnobs={performanceKnobs}
          onUpdateKnobs={timing.handleUpdateDebugKnobs}
          onResetKnobs={timing.handleResetDebugKnobs}
        />
      )}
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
        onAccumulationInvalidated={timing.handleAccumulationInvalidated}
        onFrameTime={timing.handleFrameTime}
        settleTimeRef={timing.settleTimeRef}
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
        refiningChipRef={refiningChipRef}
        showRefiningChip={showRefiningChip}
        initialRefiningProgress={timing.refiningProgressRef.current}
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
        onCloseWorldPicker={(restoreFocus) => {
          overlays.setWorldPickerOpen(false);
          if (restoreFocus) overlays.worldTriggerRef.current?.focus();
        }}
        onToggleWorldPicker={overlays.handleToggleWorldPicker}
        onOpenWorldPickerWithFocus={(idx, viaSpace) =>
          overlays.handleOpenWorldPickerWithFocus(idx, viaSpace, views.fractalTypeRef.current)
        }
        onToggleSlicerPopover={handleToggleSlicerPopover}
        onCloseSlicer={() => overlays.setSlicerExpanded(false)}
        onToggleSlicerEnabled={() => {
          const enabled = !slicer.enabled;
          views.updateCurrentView({ slicer: { enabled } });
          syncInside(parameters, { ...slicer, enabled });
        }}
        onToggleSlicerInvert={() =>
          views.updateCurrentView({
            renderConfig: { flags: { slicerInvert: !renderConfig.flags.slicerInvert } },
          })
        }
        onUpdateSlicer={(updates) => {
          views.updateCurrentView({ slicer: updates });
          if (!isDragging || updates.axis !== undefined) syncInside(parameters, { ...slicer, ...updates });
        }}
        onToggleSculptPopover={overlays.handleToggleSculptPopover}
        onCloseParams={() => overlays.setParamsEnabled(false)}
        onResetParams={views.handleResetParams}
        onUpdateParameters={(updates) => {
          views.updateCurrentView({ parameters: updates });
          if (!isDragging && (updates.param1 !== undefined || updates.param2 !== undefined || updates.param3 !== undefined)) {
            syncInside({ ...parameters, ...updates }, slicer);
          }
        }}
        onUpdateRenderConfig={(updates) => views.updateCurrentView({ renderConfig: updates })}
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
        scaleReadout={formatScaleReadout(focusDist)}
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
