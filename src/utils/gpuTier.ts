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
export type Df64KernelMode = 'fma' | 'split';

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

const FMA_PROBE_WGSL = `struct I{a:vec4f,b:vec4f,g:vec4f}
@group(0) @binding(0) var<uniform> u:I;
@group(0) @binding(1) var<storage,read_write> o:vec4f;
fn br(x:f32,g:f32)->f32{return bitcast<f32>(bitcast<u32>(x)^bitcast<u32>(abs(g)));}
@compute @workgroup_size(1) fn main(){let g=u.g.x;let p=vec4f(br(u.a.x*u.b.x,g),br(u.a.y*u.b.y,g),br(u.a.z*u.b.z,g),br(u.a.w*u.b.w,g));o=fma(u.a,u.b,-p);}`;

const FMA_PROBE_IN = new Float32Array([
  1 + 2 ** -12,
  1 + 2 ** -11 + 2 ** -13,
  -(1 + 2 ** -12),
  1.104089513673785,
  1 + 2 ** -12,
  1 + 2 ** -12 + 2 ** -14,
  1 + 2 ** -12,
  0.7071067811865476,
  0,
  0,
  0,
  0,
]);
const FMA_PROBE_EXPECTED = [0, 1, 2, 3].map((i) => {
  const a = FMA_PROBE_IN[i];
  const b = FMA_PROBE_IN[4 + i];
  return Math.fround(a * b - Math.fround(a * b));
});
const FMA_PROBE_TIMEOUT_MS = 500;
const fmaProbeCache = new WeakMap<object, Promise<boolean>>();

/**
 * Checks whether a WebGPU `GPUDevice` exposes the compute APIs needed to run
 * the runtime single-rounded `fma()` self-test.
 */
const FMA_PROBE_DEVICE_FNS = [
  'createShaderModule',
  'createComputePipeline',
  'createBuffer',
  'createBindGroup',
  'createCommandEncoder',
] as const;

export function canProbeHardwareFma(device: unknown): boolean {
  const d = device as any;
  return Boolean(
    d &&
      typeof d === 'object' &&
      FMA_PROBE_DEVICE_FNS.every((k) => typeof d[k] === 'function') &&
      typeof d.queue?.writeBuffer === 'function' &&
      typeof d.queue?.submit === 'function',
  );
}

/**
 * Runs a 1-thread WebGPU compute self-test (cached per `GPUDevice`) verifying that
 * `fma(a, b, -dfBarrier(a * b, g))` preserves exact single-rounded IEEE-754 residuals
 * on the active GPU driver rather than double-rounding to `0.0`.
 */
export function probeHardwareFma(device: unknown): Promise<boolean> {
  if (!canProbeHardwareFma(device)) return Promise.resolve(false);
  const devObj = device as object;
  const cached = fmaProbeCache.get(devObj);
  if (cached) return cached;

  const task = (async (): Promise<boolean> => {
    const d = device as any;
    const U =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage
        : { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
    const MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;

    let inBuf: any = null;
    let outBuf: any = null;
    let readBuf: any = null;
    let mapped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const hasErrorScope =
      typeof d.pushErrorScope === 'function' && typeof d.popErrorScope === 'function';
    let scopePushed = false;

    try {
      if (hasErrorScope) {
        d.pushErrorScope('validation');
        scopePushed = true;
      }

      const mod = d.createShaderModule({ code: FMA_PROBE_WGSL });
      const pipe = d.createComputePipeline({
        layout: 'auto',
        compute: { module: mod, entryPoint: 'main' },
      });

      inBuf = d.createBuffer({ size: 48, usage: U.UNIFORM | U.COPY_DST });
      outBuf = d.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC });
      readBuf = d.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });

      d.queue.writeBuffer(inBuf, 0, FMA_PROBE_IN);
      const bindGroup = d.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: inBuf } },
          { binding: 1, resource: { buffer: outBuf } },
        ],
      });

      const enc = d.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(1);
      pass.end();
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 16);
      d.queue.submit([enc.finish()]);

      if (scopePushed) {
        scopePushed = false;
        const validationErr = await d.popErrorScope();
        if (validationErr) return false;
      }

      const mapOk = await Promise.race<boolean>([
        Promise.resolve(readBuf.mapAsync(MAP_READ)).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), FMA_PROBE_TIMEOUT_MS);
        }),
      ]);
      if (!mapOk) return false;
      mapped = true;

      const out = new Float32Array(readBuf.getMappedRange().slice(0));
      if (out.length < 4) return false;
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(out[i]) || Math.abs(out[i] - FMA_PROBE_EXPECTED[i]) > 1e-12) {
          return false;
        }
      }
      return true;
    } catch {
      if (scopePushed) {
        scopePushed = false;
        try {
          await d.popErrorScope();
        } catch {
          // Ignore error-scope cleanup failure on lost devices
        }
      }
      return false;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (mapped) {
        try {
          readBuf?.unmap?.();
        } catch {
          // Ignore unmap errors on destroyed/lost devices
        }
      }
      inBuf?.destroy?.();
      outBuf?.destroy?.();
      readBuf?.destroy?.();
    }
  })();

  fmaProbeCache.set(devObj, task);
  return task;
}
