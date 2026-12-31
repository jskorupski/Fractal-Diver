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
  webGpuUnavailable?: boolean;
}

export interface PendingWallpaperSave {
  blob: Blob;
  filename: string;
  url: string;
}

/**
 * Coordinates native-resolution wallpaper capture overlay focus trapping, error reporting,
 * iOS deferred save (fresh user gesture), and WebGPU availability detection.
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
  webGpuUnavailable = false,
}: UseWallpaperExportOptions) {
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [captureDims, setCaptureDims] = useState<{ finalWidth: number; finalHeight: number } | null>(
    null,
  );
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingWallpaperSave | null>(null);
  const pendingSaveRef = useRef<PendingWallpaperSave | null>(null);
  pendingSaveRef.current = pendingSave;

  const isCapturingRef = useRef<boolean>(isCapturing);
  isCapturingRef.current = isCapturing;
  const captureOverlayRef = useRef<HTMLDivElement | null>(null);
  const preCaptureFocusRef = useRef<HTMLElement | null>(null);
  const captureErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const hasMissingWebGpuApi =
    (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE !== 'test' &&
    typeof navigator !== 'undefined' &&
    !(navigator as { gpu?: unknown }).gpu;
  const isWebGpuUnavailable = hasMissingWebGpuApi || webGpuUnavailable;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (captureErrorTimerRef.current !== null) {
        clearTimeout(captureErrorTimerRef.current);
        captureErrorTimerRef.current = null;
      }
      if (pendingSaveRef.current) {
        URL.revokeObjectURL(pendingSaveRef.current.url);
        pendingSaveRef.current = null;
      }
    };
  }, []);

  const isModalOpen = isCapturing || Boolean(pendingSave);
  useEffect(() => {
    if (isModalOpen) {
      if (!preCaptureFocusRef.current) {
        const active = document.activeElement;
        preCaptureFocusRef.current = active instanceof HTMLElement ? active : null;
      }
      if (isCapturing) captureOverlayRef.current?.focus();
    } else if (preCaptureFocusRef.current) {
      const prev = preCaptureFocusRef.current;
      preCaptureFocusRef.current = null;
      if (prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
    }
  }, [isModalOpen, isCapturing]);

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

  const dismissPendingSave = useCallback(() => {
    const cur = pendingSaveRef.current;
    if (cur) {
      URL.revokeObjectURL(cur.url);
      pendingSaveRef.current = null;
    }
    setPendingSave(null);
  }, []);

  const savePendingWallpaper = useCallback(async () => {
    const cur = pendingSaveRef.current;
    if (!cur) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const file = new File([cur.blob], cur.filename, { type: 'image/jpeg' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: cur.filename });
            dismissPendingSave();
            return;
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') {
              return;
            }
          }
        }
      }
      // Keep fallback anchor download synchronous (no dynamic import) inside the fresh click gesture.
      const a = document.createElement('a');
      a.href = cur.url;
      a.download = cur.filename;
      if (a.style) a.style.display = 'none';
      let appended = false;
      if (document.body?.appendChild) {
        document.body.appendChild(a);
        appended = true;
      }
      try {
        a.click();
      } finally {
        if (appended) document.body?.removeChild?.(a);
      }
      setTimeout(() => URL.revokeObjectURL(cur.url), 10_000);
      pendingSaveRef.current = null;
      setPendingSave(null);
    } catch (e) {
      console.error('Deferred wallpaper save failed', e);
      showCaptureError('Failed to save wallpaper — please try again.');
    }
  }, [dismissPendingSave, showCaptureError]);

  const handleScreenshot = useCallback(async () => {
    if (isCapturingRef.current || isWebGpuUnavailable) return;
    setCaptureError(null);
    dismissPendingSave();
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
        onDeferredSave: (save) => {
          if (!isMountedRef.current) {
            URL.revokeObjectURL(save.url);
            return;
          }
          if (pendingSaveRef.current) {
            URL.revokeObjectURL(pendingSaveRef.current.url);
          }
          pendingSaveRef.current = save;
          setPendingSave(save);
        },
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
    dismissPendingSave,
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
      pendingSave,
      captureOverlayRef,
      isWebGpuUnavailable,
      handleScreenshot,
      dismissCaptureError,
      savePendingWallpaper,
      dismissPendingSave,
    }),
    [
      isCapturing,
      captureDims,
      captureError,
      pendingSave,
      isWebGpuUnavailable,
      handleScreenshot,
      dismissCaptureError,
      savePendingWallpaper,
      dismissPendingSave,
    ],
  );
}
