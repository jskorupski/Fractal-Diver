/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCameraFocalLength } from '../utils/cpuFractalDE';
import type { FractalViewState } from '../utils/debugBridge';
import { getWallpaperDimensions } from '../utils/wallpaperDimensions';

export { getWallpaperDimensions };

interface UseWallpaperExportOptions {
  fractalType: number;
  currentView: FractalViewState;
  settledIterations: number;
  settledSteps: number;
  interactiveSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  targetFocalLength: number;
  navMode?: 'inspect' | 'fly';
  useFma?: boolean;
}

/**
 * Coordinates native-resolution wallpaper capture overlay focus trapping, error reporting,
 * and WebGPU availability detection.
 */
export function useWallpaperExport({
  fractalType,
  currentView,
  settledIterations,
  settledSteps,
  interactiveSteps,
  interactiveEpsilon,
  settledEpsilon,
  targetFocalLength,
  navMode,
  useFma,
}: UseWallpaperExportOptions) {
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [captureDims, setCaptureDims] = useState<{ finalWidth: number; finalHeight: number } | null>(
    null,
  );
  const [captureError, setCaptureError] = useState<string | null>(null);

  const isCapturingRef = useRef<boolean>(isCapturing);
  isCapturingRef.current = isCapturing;
  const captureOverlayRef = useRef<HTMLDivElement | null>(null);
  const preCaptureFocusRef = useRef<HTMLElement | null>(null);
  const captureErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const isWebGpuUnavailable =
    (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE !== 'test' &&
    typeof navigator !== 'undefined' &&
    !('gpu' in navigator);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (captureErrorTimerRef.current !== null) {
        clearTimeout(captureErrorTimerRef.current);
        captureErrorTimerRef.current = null;
      }
    };
  }, []);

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

  const dismissCaptureError = useCallback(() => setCaptureError(null), []);

  const handleScreenshot = useCallback(async () => {
    if (isCapturingRef.current || isWebGpuUnavailable) return;
    setCaptureError(null);
    const { finalWidth, finalHeight, renderWidth, renderHeight } = getWallpaperDimensions();
    setCaptureDims({ finalWidth, finalHeight });
    isCapturingRef.current = true;
    setIsCapturing(true);
    try {
      const { takeWallpaperScreenshot } = await import('../utils/screenshot');
      const { position, focusDist, zoom, offset, rotation, parameters, slicer } = currentView;
      const exportFocalLength = navMode
        ? getCameraFocalLength(navMode, renderWidth, renderHeight)
        : targetFocalLength;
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
        adaptiveSettledIterations: settledIterations,
        settledSteps,
        interactiveSteps,
        interactiveEpsilon,
        settledEpsilon,
        focalLength: exportFocalLength,
        renderConfig: currentView.renderConfig,
        useFma,
      });
    } catch (e) {
      console.error('Screenshot failed', e);
      if (isMountedRef.current) {
        const msg = e instanceof Error ? e.message : String(e ?? '');
        const isChunkErr =
          /chunk|dynamically imported module|importing a module script failed/i.test(msg);
        showCaptureError(
          isChunkErr
            ? 'App updated — reload the page to export wallpapers.'
            : 'Wallpaper export failed — WebGPU unavailable or GPU busy.',
        );
      }
    } finally {
      isCapturingRef.current = false;
      if (isMountedRef.current) {
        setIsCapturing(false);
      }
    }
  }, [
    currentView,
    fractalType,
    interactiveEpsilon,
    interactiveSteps,
    isWebGpuUnavailable,
    navMode,
    settledEpsilon,
    settledIterations,
    settledSteps,
    showCaptureError,
    targetFocalLength,
    useFma,
  ]);

  return useMemo(
    () => ({
      isCapturing,
      isCapturingRef,
      captureDims,
      captureError,
      captureOverlayRef,
      isWebGpuUnavailable,
      handleScreenshot,
      dismissCaptureError,
    }),
    [
      isCapturing,
      captureDims,
      captureError,
      isWebGpuUnavailable,
      handleScreenshot,
      dismissCaptureError,
    ],
  );
}
