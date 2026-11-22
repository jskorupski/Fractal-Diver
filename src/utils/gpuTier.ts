/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  type TierDprBudget,
} from './dpr';

export type GpuTierId = 'mobile-low' | 'mobile-high' | 'desktop-high';

export interface GpuTierConfig {
  id: GpuTierId;
  interactiveTargetMs: number;
  sliceBudgetMs: number;
  defaultSettledSamples: number;
  maxTileCount: number;
  useFloat32Accum: boolean;
  allowInteractiveF32Fallback: boolean;
  dprBudget: TierDprBudget;
}

export interface GpuTierEnvHints {
  hasTouch?: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

const MIN_DESKTOP_BUFFER_BYTES = 1_073_741_824; // 1 GiB
const CONSTRAINED_BUFFER_BYTES = 268_435_456; // 256 MiB

const TIER_PRESETS: Record<GpuTierId, GpuTierConfig> = {
  'mobile-low': {
    id: 'mobile-low',
    interactiveTargetMs: 1000 / 30,
    sliceBudgetMs: 22,
    defaultSettledSamples: 6,
    maxTileCount: 32,
    useFloat32Accum: false,
    allowInteractiveF32Fallback: true,
    dprBudget: {
      interactivePixelBudget: 650_000,
      settledPixelBudget: 1_400_000,
      maxInteractiveDpr: 1.25,
      maxSettledDpr: 1.75,
      minLargeViewportInteractiveDpr: 0.5,
    },
  },
  'mobile-high': {
    id: 'mobile-high',
    interactiveTargetMs: 1000 / 30,
    sliceBudgetMs: 24,
    defaultSettledSamples: 10,
    maxTileCount: 32,
    useFloat32Accum: false,
    allowInteractiveF32Fallback: true,
    dprBudget: {
      interactivePixelBudget: INTERACTIVE_PIXEL_BUDGET,
      settledPixelBudget: SETTLED_PIXEL_BUDGET,
      maxInteractiveDpr: MAX_INTERACTIVE_DPR,
      maxSettledDpr: MAX_SETTLED_DPR,
      minLargeViewportInteractiveDpr: 0.5,
    },
  },
  'desktop-high': {
    id: 'desktop-high',
    interactiveTargetMs: 1000 / 45,
    sliceBudgetMs: 28,
    defaultSettledSamples: 16,
    maxTileCount: 16,
    useFloat32Accum: true,
    allowInteractiveF32Fallback: false,
    dprBudget: {
      interactivePixelBudget: 1_400_000,
      settledPixelBudget: 2_500_000,
      maxInteractiveDpr: MAX_INTERACTIVE_DPR,
      maxSettledDpr: MAX_SETTLED_DPR,
    },
  },
};

/**
 * Returns a fresh copy of the calibrated configuration for a known GPU tier.
 */
export function getGpuTierConfig(id: GpuTierId): GpuTierConfig {
  const preset = TIER_PRESETS[id];
  return {
    ...preset,
    dprBudget: { ...preset.dprBudget },
  };
}

function resolvePositiveFinite(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

/**
 * Classifies the initialized `WebGPURenderer` into `mobile-low`, `mobile-high`, or
 * `desktop-high` solely from already-initialized adapter/device limits/features and navigator hints
 * (zero extra `navigator.gpu.requestAdapter()` calls).
 */
export function detectGpuTier(renderer?: unknown, envHints?: GpuTierEnvHints): GpuTierConfig {
  const rAny = renderer as any;
  const backend = rAny?.backend;
  const device = backend?.device;
  const adapter = backend?.adapter;
  const adapterFeatures = adapter?.features ?? device?.features;
  const adapterLimits = adapter?.limits ?? device?.limits;
  const hasAdapterLimits = Boolean(adapter?.limits);
  const adapterInfo = device?.adapterInfo ?? backend?.adapterInfo ?? adapter?.info;

  const nav = typeof navigator !== 'undefined' ? (navigator as any) : undefined;
  const hasFinePrimaryPointer =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: fine)').matches;
  const hasTouch =
    envHints?.hasTouch !== undefined
      ? Boolean(envHints.hasTouch)
      : (typeof nav?.maxTouchPoints === 'number' && Number.isFinite(nav.maxTouchPoints)
          ? nav.maxTouchPoints
          : 0) > 0 && !hasFinePrimaryPointer;
  const cores =
    envHints?.hardwareConcurrency !== undefined
      ? resolvePositiveFinite(envHints.hardwareConcurrency, 8)
      : resolvePositiveFinite(nav?.hardwareConcurrency, 8);
  const memory =
    envHints?.deviceMemory !== undefined
      ? resolvePositiveFinite(envHints.deviceMemory, 8)
      : resolvePositiveFinite(nav?.deviceMemory, 8);

  const hasFeaturesApi = typeof adapterFeatures?.has === 'function';
  const isCompatRaw = hasFeaturesApi ? !adapterFeatures.has('core-features-and-limits') : false;
  const maxTexDim2D =
    typeof adapterLimits?.maxTextureDimension2D === 'number' &&
    Number.isFinite(adapterLimits.maxTextureDimension2D)
      ? adapterLimits.maxTextureDimension2D
      : undefined;
  // iOS/iPadOS Safari omits 'core-features-and-limits' even when core texture limits (>= 8192) hold
  const isTrueCompat =
    isCompatRaw && (maxTexDim2D === undefined || maxTexDim2D < 8192);
  const isFallback = adapterInfo?.isFallbackAdapter === true;
  const adapterMaxBufferSize =
    typeof adapterLimits?.maxBufferSize === 'number' && Number.isFinite(adapterLimits.maxBufferSize)
      ? adapterLimits.maxBufferSize
      : undefined;
  const hasConstrainedBuffer =
    adapterMaxBufferSize !== undefined && adapterMaxBufferSize < CONSTRAINED_BUFFER_BYTES;

  const hasDeviceFloat32Filterable =
    typeof rAny?.hasFeature === 'function'
      ? Boolean(rAny.hasFeature('float32-filterable'))
      : typeof device?.features?.has === 'function'
        ? Boolean(device.features.has('float32-filterable'))
        : false;

  if (
    isFallback ||
    (isTrueCompat && hasTouch) ||
    (isCompatRaw && hasConstrainedBuffer) ||
    (hasTouch && (cores <= 4 || memory <= 4))
  ) {
    return getGpuTierConfig('mobile-low');
  }

  // Three.js WebGPUBackend omits backend.adapter and leaves device.limits.maxBufferSize at the 256 MiB
  // default; require 1 GiB when full adapter.limits are present, or >= 256 MiB + >= 8 GB RAM otherwise.
  const hasDesktopBuffer =
    adapterMaxBufferSize !== undefined &&
    (hasAdapterLimits
      ? adapterMaxBufferSize >= MIN_DESKTOP_BUFFER_BYTES
      : adapterMaxBufferSize >= CONSTRAINED_BUFFER_BYTES && memory >= 8);

  if (
    !hasTouch &&
    !isTrueCompat &&
    !isFallback &&
    cores >= 8 &&
    hasDesktopBuffer
  ) {
    const desktopTier = getGpuTierConfig('desktop-high');
    desktopTier.useFloat32Accum = hasDeviceFloat32Filterable;
    return desktopTier;
  }

  return getGpuTierConfig('mobile-high');
}
