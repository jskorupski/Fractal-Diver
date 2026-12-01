/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FractalViewState } from '../utils/debugBridge';

function positiveFinite(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Computes the offscreen render and output dimensions for a native-resolution wallpaper capture
 * without pulling `three` or `screenshot.ts` into the initial entry chunk.
 */
export function getWallpaperDimensions(): {
  finalWidth: number;
  finalHeight: number;
  renderWidth: number;
  renderHeight: number;
} {
  const safeDpr = positiveFinite(window.devicePixelRatio, 1);
  const rawScreenW = positiveFinite(window.screen?.width, positiveFinite(window.innerWidth, 1920));
  const rawScreenH = positiveFinite(window.screen?.height, positiveFinite(window.innerHeight, 1080));
  const nativeWidth = rawScreenW * safeDpr;
  const nativeHeight = rawScreenH * safeDpr;
  const maxDimension = Math.max(nativeWidth, nativeHeight);

  let scale = safeDpr >= 2 ? 1 : 2;
  if (maxDimension * scale > 3840) {
    scale = 3840 / maxDimension;
  }

  const finalWidth = Math.max(1, Math.round(Math.min(nativeWidth, nativeWidth * scale)));
  const finalHeight = Math.max(1, Math.round(Math.min(nativeHeight, nativeHeight * scale)));
  const renderWidth = Math.max(1, Math.round(nativeWidth * scale));
  const renderHeight = Math.max(1, Math.round(nativeHeight * scale));
  return { finalWidth, finalHeight, renderWidth, renderHeight };
}

interface UseWallpaperExportOptions {
  fractalType: number;
  currentView: FractalViewState;
  settledIterations: number;
  settledSteps: number;
  interactiveSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  targetFocalLength: number;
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
    const { finalWidth, finalHeight } = getWallpaperDimensions();
    setCaptureDims({ finalWidth, finalHeight });
    isCapturingRef.current = true;
    setIsCapturing(true);
    try {
      const { takeWallpaperScreenshot } = await import('../utils/screenshot');
      const { position, focusDist, zoom, offset, rotation, parameters, slicer } = currentView;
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
        focalLength: targetFocalLength,
        renderConfig: currentView.renderConfig,
        useFma,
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
  }, [
    currentView,
    fractalType,
    interactiveEpsilon,
    interactiveSteps,
    isWebGpuUnavailable,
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
