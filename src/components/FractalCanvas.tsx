/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { memo, useRef, useEffect, useState, TouchEvent as ReactTouchEvent } from 'react';
import type { Df64KernelMode, GpuTierConfig } from '../utils/gpuTier';
import type { FrameTimeSliceMeta } from '../hooks/usePerformanceAdaptation';
import {
  FractalRenderSession,
  type FractalRenderSessionCallbacks,
  type FractalRenderSessionProps,
} from '../engine/fractalRenderSession';

/** Props for the FractalCanvas component. */
interface FractalCanvasProps
  extends FractalRenderSessionProps,
    Omit<FractalRenderSessionCallbacks, 'onReadyChange' | 'onStatusChange' | 'onRetry'> {
  settleTimeRef: React.MutableRefObject<number>;
  devicePixelRatio?: number;
  minInteractiveScale?: number;
  df64Kernel?: Df64KernelMode | null;
  onTouchStart: (e: ReactTouchEvent) => void;
  onTouchMove: (e: ReactTouchEvent) => void;
  onTouchEnd: (e: ReactTouchEvent) => void;
  onTouchCancel?: (e: ReactTouchEvent) => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onMouseUp: (e?: React.MouseEvent) => void;
  onMouseLeave?: () => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
}

/**
 * FractalCanvas Component.
 * Thin React shell hosting `<canvas>` + DOM resize/DPR listeners and delegating
 * the WebGPU renderer lifecycle, camera smoothing, ping-pong accumulation, and
 * ordered resource disposal to `FractalRenderSession`.
 */
const FractalCanvas = memo(function FractalCanvas(props: FractalCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [isReady, setIsReady] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState('INITIALIZING WEBGPU...');
  const [isErrorStatus, setIsErrorStatus] = useState(false);

  const propsRef = useRef(props);
  propsRef.current = props;

  const callbacksRef = useRef({
    onReadyChange: (ready: boolean) => setIsReady(ready),
    onStatusChange: (message: string, isError: boolean) => {
      setStatusMessage(message);
      setIsErrorStatus(isError);
    },
    onRetry: () => setRetryCount((c) => c + 1),
    onWebGpuUnavailableChange: (unavailable: boolean) =>
      propsRef.current.onWebGpuUnavailableChange?.(unavailable),
    onDprChange: (dpr: number) => propsRef.current.onDprChange?.(dpr),
    onTierDetected: (tier: GpuTierConfig) => propsRef.current.onTierDetected?.(tier),
    onPrecisionModeChange: (isDf64: boolean) =>
      propsRef.current.onPrecisionModeChange?.(isDf64),
    onDf64KernelChange: (kernel: Df64KernelMode) =>
      propsRef.current.onDf64KernelChange?.(kernel),
    onAccumulationInvalidated: () => propsRef.current.onAccumulationInvalidated?.(),
    onSettledRenderActiveChange: (active: boolean) =>
      propsRef.current.onSettledRenderActiveChange?.(active),
    onFrameTime: (delta: number, isMoving: boolean, meta?: FrameTimeSliceMeta) =>
      propsRef.current.onFrameTime?.(delta, isMoving, meta),
  });

  const sessionRef = useRef<FractalRenderSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = new FractalRenderSession(props, callbacksRef.current);
  }
  const session = sessionRef.current;
  session.syncProps(props, callbacksRef.current);

  useEffect(() => {
    session.onFractalTypeChanged();
  }, [session, props.fractalType]);

  // Sync initial deep-zoom precision state with parent if booting directly into df64
  useEffect(() => {
    if (session.initialDf64) {
      propsRef.current.onPrecisionModeChange?.(true);
    }
  }, [session]);

  // Initialize WebGPURenderer, ping-pong RenderTargets, pre-warming, StrictMode serialization & device.lost retry
  useEffect(() => {
    if (!canvasRef.current) return;
    return session.attachCanvas(canvasRef.current, containerRef.current);
  }, [session, retryCount]);

  // Dispose materials and placeholder texture strictly after renderer & RenderTarget teardown on unmount
  useEffect(() => {
    return () => {
      session.dispose();
    };
  }, [session]);

  // Register ResizeObserver and window.resize once per ready session.
  // Display `resolution: ...dppx` tracking lives solely in `useViewportDpr` to avoid duplicate listeners.
  useEffect(() => {
    if (!isReady || !canvasRef.current) return;

    const container = containerRef.current;
    const onViewportResize = () => {
      session.syncSizeAndDpr();
    };
    window.addEventListener('resize', onViewportResize);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      resizeObserver = new ResizeObserver(onViewportResize);
      resizeObserver.observe(container);
    }

    return () => {
      window.removeEventListener('resize', onViewportResize);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [session, isReady]);

  // Sync interactive <-> settled DPR and 150ms settle debounce (also reacts to display DPR changes from useViewportDpr)
  useEffect(() => {
    session.syncInteractionDpr();
  }, [
    session,
    isReady,
    props.isInteracting,
    props.interactiveResolutionScale,
    props.settledResolutionScale,
    props.devicePixelRatio,
    props.minInteractiveScale,
    props.df64Kernel,
  ]);

  // Schedule on-demand frame whenever render-affecting uniforms or visibility change
  useEffect(() => {
    session.onRenderPropsChanged(props.isVisible);
  }, [
    session,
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
    props.renderConfig,
    props.cameraJumpId,
  ]);

  // Wake the loop cleanly when settled quality lock is lifted without re-triggering when it locks
  useEffect(() => {
    session.onSettledLockChanged(props.isSettledQualityLocked, props.isVisible);
  }, [session, props.isSettledQualityLocked, props.isVisible]);

  // Deferred idle warm-up for alternate precision pipelines (2.5s after settled lock)
  useEffect(() => {
    if (!isReady || !props.isSettledQualityLocked || !props.isVisible || session.hasWarmedAlt()) {
      return;
    }
    const timer = setTimeout(() => {
      if (propsRef.current.isSettledQualityLocked && propsRef.current.isVisible) {
        session.warmAltPipelines();
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [session, isReady, props.isSettledQualityLocked, props.isVisible, props.fractalType]);

  return (
    <div ref={containerRef} className="w-full h-full bg-black relative">
      <canvas
        key={retryCount}
        ref={canvasRef}
        aria-label="Interactive 3D WebGPU fractal viewport"
        aria-describedby="fractal-diver-description"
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
      >
        Explore 6 real-time 3D mathematical fractals in your browser with WebGPU and custom WGSL
        raymarching shaders: Mandelbulb, Menger Sponge, Julia Quaternion, Sierpinski Tetrahedron,
        Mandelbox, and Apollonian Gasket.
      </canvas>
      {!isReady && (() => {
        const isTransientStatus =
          !isErrorStatus || /RETRYING|RESTARTING|WILL RETRY|WILL RESTART/i.test(statusMessage);
        const isInsecureContext =
          isErrorStatus && typeof window !== 'undefined' && window.isSecureContext === false;
        const hint = isTransientStatus
          ? null
          : isInsecureContext
            ? 'WebGPU requires HTTPS or localhost. Open this app over a secure https:// URL.'
            : /NOT AVAILABLE/i.test(statusMessage)
              ? 'Use a current Chrome, Edge, or Safari browser with hardware acceleration enabled.'
              : 'Reload the page or check browser GPU settings.';
        return (
          <div
            role={isErrorStatus ? 'alert' : 'status'}
            aria-live={isErrorStatus ? 'assertive' : 'polite'}
            data-nosnippet=""
            className={`absolute inset-0 flex flex-col items-center justify-center gap-3 fd-canvas-status text-sm font-sans tracking-widest text-center px-4 ${
              isErrorStatus ? '' : 'animate-pulse motion-reduce:animate-none'
            }`}
          >
            <span>{statusMessage}</span>
            {hint && (
              <span className="text-xs fd-muted tracking-normal max-w-sm">
                {hint}
              </span>
            )}
            {!isTransientStatus && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="fd-focus fd-close-btn min-h-10 px-4 text-xs font-medium tracking-normal"
              >
                Reload Page
              </button>
            )}
          </div>
        );
      })()}
    </div>
  );
});

export default FractalCanvas;
