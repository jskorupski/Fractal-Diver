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
import {
  getRendererAdapter,
  getRendererAdapterInfo,
  getRendererDevice,
  hasRendererFeature,
} from '../engine/threeWebGpuInterop';

export type GpuTierId = 'mobile-low' | 'mobile-high' | 'desktop-high';
/**
 * Active `df64` multiplication kernel verified by `probeHardwareFmaKernel`:
 * - `'fma'`: Verified single-rounded hardware `fma(a, b, -p)` (`renderFractalDf64Fma`).
 * - `'split'`: Verified lean 4/3-barrier bitwise-split fallback (e.g. double-rounding Adreno Vulkan).
 * - `'split·chk'` / `'split·to'` / `'split·val'` / `'split·err'`: Safe `'split'` fallback with
 *   diagnostic suffix surfaced in `DebugPanel` (`df64-kernel-badge`) if check/timeout/validation/exec failed.
 */
export type Df64KernelMode = 'fma' | 'split' | 'split·chk' | 'split·to' | 'split·val' | 'split·err';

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
      minLargeViewportInteractiveDpr: 0.375,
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
      minLargeViewportInteractiveDpr: 0.375,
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
      minLargeViewportInteractiveDpr: 0.5,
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
  const device = getRendererDevice(renderer);
  const adapter = getRendererAdapter(renderer);
  const adapterFeatures = adapter?.features ?? device?.features;
  const adapterLimits = adapter?.limits ?? device?.limits;
  const hasAdapterLimits = Boolean(adapter?.limits);
  const adapterInfo = getRendererAdapterInfo(renderer);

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
  const rawMemory = envHints?.deviceMemory !== undefined ? envHints.deviceMemory : nav?.deviceMemory;
  const hasKnownDesktopMemory =
    typeof rawMemory === 'number' && Number.isFinite(rawMemory) && rawMemory >= 8;
  const memory = resolvePositiveFinite(rawMemory, 8);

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

  const hasDeviceFloat32Filterable = hasRendererFeature(renderer, 'float32-filterable');

  if (
    isFallback ||
    (isTrueCompat && hasTouch) ||
    (isCompatRaw && hasConstrainedBuffer) ||
    (hasTouch && (cores <= 4 || memory <= 4))
  ) {
    return getGpuTierConfig('mobile-low');
  }

  // Three.js WebGPUBackend omits backend.adapter and leaves device.limits.maxBufferSize at the 256 MiB
  // default; accept >= 1 GiB directly, or >= 256 MiB + known >= 8 GB RAM when adapter.limits are absent
  // (never promote browsers omitting navigator.deviceMemory, such as Safari/Firefox, on the 256 MiB default).
  const hasDesktopBuffer =
    adapterMaxBufferSize !== undefined &&
    (adapterMaxBufferSize >= MIN_DESKTOP_BUFFER_BYTES ||
      (!hasAdapterLimits &&
        adapterMaxBufferSize >= CONSTRAINED_BUFFER_BYTES &&
        hasKnownDesktopMemory));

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

/**
 * 1-thread compute shader that simultaneously evaluates both hardware `fma(a, b, -p)`
 * residuals (`o.r`) and lean 4-barrier bitwise-split residuals (`o.s`) alongside the
 * rounded product `o.p = br(a * b, g)` across 4 non-trivial `f32` operand pairs.
 */
const FMA_PROBE_WGSL = `struct I{a:vec4f,b:vec4f,g:vec4f}
struct O{p:vec4f,r:vec4f,s:vec4f}
@group(0) @binding(0) var<uniform> u:I;
@group(0) @binding(1) var<storage,read_write> o:O;
fn br(x:f32,g:u32)->f32{return bitcast<f32>(bitcast<u32>(x)^g);}
fn sp(a:f32,b:f32,p:f32,g:u32)->f32{let h=bitcast<f32>(bitcast<u32>(a)&0xfffff000u);let l=br(a-h,g);let j=bitcast<f32>(bitcast<u32>(b)&0xfffff000u);let k=br(b-j,g);return br(br(br(br(h*j-p,g)+h*k,g)+l*j,g)+l*k,g);}
@compute @workgroup_size(1) fn main(){let g=bitcast<u32>(abs(u.g.x));let a=u.a;let b=u.b;let p=vec4f(br(a.x*b.x,g),br(a.y*b.y,g),br(a.z*b.z,g),br(a.w*b.w,g));o.p=p;o.r=vec4f(fma(a.x,b.x,-p.x),fma(a.y,b.y,-p.y),fma(a.z,b.z,-p.z),fma(a.w,b.w,-p.w));o.s=vec4f(sp(a.x,b.x,p.x,g),sp(a.y,b.y,p.y,g),sp(a.z,b.z,p.z,g),sp(a.w,b.w,p.w,g));}`;

/** Four operand pairs (`a[0..3]`, `b[0..3]`, `g[0..3]=0`) whose exact products have non-zero low-24-bit residuals. */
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
const FMA_PROBE_EXACT = [0, 1, 2, 3].map((i) => FMA_PROBE_IN[i] * FMA_PROBE_IN[4 + i]);
const FMA_PROBE_TIMEOUT_MS = 2500;
const FMA_BENCH_THREADS = 256;
const FMA_BENCH_WORKGROUP_SIZE = 64;
const FMA_BENCH_DISPATCH_WG = FMA_BENCH_THREADS / FMA_BENCH_WORKGROUP_SIZE;
const FMA_BENCH_OUT_BYTES = FMA_BENCH_THREADS * 8;
const FMA_BENCH_MIN_MS = 0.25;
const FMA_BENCH_SPLIT_SPEEDUP_RATIO = 0.9;
const fmaProbeCache = new WeakMap<object, Promise<Df64KernelMode>>();

function buildFmaBenchWgsl(useFma: boolean): string {
  const twoProd = useFma
    ? `fn tp(a:f32,b:f32,g:u32)->vec2<f32>{let p=br(a*b,g);return vec2<f32>(p,br(fma(a,b,-p),g));}
fn tq(a:f32,g:u32)->vec2<f32>{let p=br(a*a,g);return vec2<f32>(p,br(fma(a,a,-p),g));}`
    : `fn tp(a:f32,b:f32,g:u32)->vec2<f32>{let p=br(a*b,g);let h=bitcast<f32>(bitcast<u32>(a)&0xfffff000u);let l=br(a-h,g);let j=bitcast<f32>(bitcast<u32>(b)&0xfffff000u);let k=br(b-j,g);return vec2<f32>(p,br(br(br(br(h*j-p,g)+h*k,g)+l*j,g)+l*k,g));}
fn tq(a:f32,g:u32)->vec2<f32>{let p=br(a*a,g);let h=bitcast<f32>(bitcast<u32>(a)&0xfffff000u);let l=br(a-h,g);return vec2<f32>(p,br(br(br(h*h-p,g)+(2.0*h)*l,g)+l*l,g));}`;
  return `struct I{a:vec4f,b:vec4f,g:vec4f}
@group(0) @binding(0) var<uniform> u:I;
@group(0) @binding(1) var<storage,read_write> o:array<vec2<f32>>;
fn br(x:f32,g:u32)->f32{return bitcast<f32>(bitcast<u32>(x)^g);}
fn ts(a:f32,b:f32,g:u32)->vec2<f32>{let s=br(a+b,g);let v=br(s-a,g);return vec2<f32>(s,br(b-v,g));}
${twoProd}
@compute @workgroup_size(${FMA_BENCH_WORKGROUP_SIZE}) fn main(@builtin(global_invocation_id) gid:vec3<u32>){let g=bitcast<u32>(abs(u.g.x));var x=u.a.x+f32(gid.x)*1e-4;let y=u.b.x+f32(gid.x)*5e-5;var r=0.0;for(var i:i32=0;i<512;i=i+1){let p=tp(x,y,g);let q=tq(x,g);let s=ts(p.x+q.x,p.y+q.y,g);x=select(s.x*0.5,1.0002441,abs(s.x)>4.0||abs(s.x)<0.25);r=r+s.y;}o[gid.x]=vec2<f32>(x,r);}`;
}

const FMA_BENCH_FMA_WGSL = buildFmaBenchWgsl(true);
const FMA_BENCH_SPLIT_WGSL = buildFmaBenchWgsl(false);

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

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
 * scalar `fma(a, b, -dfBarrier(a * b, g))` reconstructs exact 48-bit float64 products
 * (`p + r == a * b`, allowing both RNE and RTZ rounding) rather than double-rounding.
 */
export function probeHardwareFmaKernel(device: unknown): Promise<Df64KernelMode> {
  if (!canProbeHardwareFma(device)) return Promise.resolve('split');
  const devObj = device as object;
  const cached = fmaProbeCache.get(devObj);
  if (cached) return cached;

  const task = (async (): Promise<Df64KernelMode> => {
    const d = device as any;
    const U =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage
        : { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
    const MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;

    let inBuf: any = null;
    let outBuf: any = null;
    let readBuf: any = null;
    let benchOutBuf: any = null;
    let mapped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let benchTimer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = nowMs();
    const hasErrorScope =
      typeof d.pushErrorScope === 'function' && typeof d.popErrorScope === 'function';
    let pushedScopes = 0;

    const popAllErrorScopes = async (): Promise<unknown> => {
      let firstErr: unknown = null;
      while (pushedScopes > 0) {
        pushedScopes -= 1;
        const err = await d.popErrorScope();
        if (err && !firstErr) firstErr = err;
      }
      return firstErr;
    };

    try {
      if (hasErrorScope) {
        for (const filter of ['internal', 'out-of-memory', 'validation'] as const) {
          d.pushErrorScope(filter);
          pushedScopes += 1;
        }
      }

      const mod = d.createShaderModule({ code: FMA_PROBE_WGSL });
      const pipe = d.createComputePipeline({
        layout: 'auto',
        compute: { module: mod, entryPoint: 'main' },
      });

      inBuf = d.createBuffer({ size: 48, usage: U.UNIFORM | U.COPY_DST });
      outBuf = d.createBuffer({ size: 48, usage: U.STORAGE | U.COPY_SRC });
      readBuf = d.createBuffer({ size: 48, usage: U.MAP_READ | U.COPY_DST });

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
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 48);
      d.queue.submit([enc.finish()]);

      if (pushedScopes > 0) {
        const scopeErr = await popAllErrorScopes();
        if (scopeErr) return 'split·val';
      }

      // Contention timeouts cache 'split·to' for the device lifetime to avoid repeated GPU stalls.
      let timedOut = false;
      const mapStatus = await Promise.race<'ok' | 'timeout' | 'rejected'>([
        Promise.resolve(readBuf.mapAsync(MAP_READ)).then(
          () => 'ok' as const,
          () => 'rejected' as const,
        ),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve('timeout');
          }, FMA_PROBE_TIMEOUT_MS);
        }),
      ]);
      if (mapStatus === 'timeout' || timedOut) return 'split·to';
      if (mapStatus === 'rejected') return 'split·err';
      mapped = true;

      const out = new Float32Array(readBuf.getMappedRange().slice(0));
      if (out.length < 12) return 'split·chk';
      const checkLanes = (offset: number) => {
        for (let i = 0; i < 4; i++) {
          const p = out[i];
          const r = out[offset + i];
          if (
            !Number.isFinite(p) ||
            !Number.isFinite(r) ||
            Math.abs(r) <= 1e-12 ||
            Math.abs(p + r - FMA_PROBE_EXACT[i]) > 1e-12
          ) {
            return false;
          }
        }
        return true;
      };
      if (!checkLanes(4)) {
        return checkLanes(8) ? 'split' : 'split·chk';
      }

      // FMA passed accuracy; only benchmark FMA vs SPLIT when queue timing is available.
      if (typeof d.queue?.onSubmittedWorkDone !== 'function') {
        return 'fma';
      }

      const waitWorkDone = async (): Promise<'ok' | 'timeout' | 'err'> => {
        const remainingMs = FMA_PROBE_TIMEOUT_MS - (nowMs() - startedAt);
        if (remainingMs <= 1) return 'timeout';
        if (benchTimer !== null) {
          clearTimeout(benchTimer);
          benchTimer = null;
        }
        try {
          const status = await Promise.race<'ok' | 'timeout' | 'err'>([
            Promise.resolve(d.queue.onSubmittedWorkDone()).then(
              () => 'ok' as const,
              () => 'err' as const,
            ),
            new Promise<'timeout'>((resolve) => {
              benchTimer = setTimeout(() => resolve('timeout'), remainingMs);
            }),
          ]);
          return status;
        } finally {
          if (benchTimer !== null) {
            clearTimeout(benchTimer);
            benchTimer = null;
          }
        }
      };

      try {
        if (hasErrorScope) {
          for (const filter of ['internal', 'out-of-memory', 'validation'] as const) {
            d.pushErrorScope(filter);
            pushedScopes += 1;
          }
        }

        const fmaBenchPipe = d.createComputePipeline({
          layout: 'auto',
          compute: { module: d.createShaderModule({ code: FMA_BENCH_FMA_WGSL }), entryPoint: 'main' },
        });
        const splitBenchPipe = d.createComputePipeline({
          layout: 'auto',
          compute: { module: d.createShaderModule({ code: FMA_BENCH_SPLIT_WGSL }), entryPoint: 'main' },
        });
        benchOutBuf = d.createBuffer({ size: FMA_BENCH_OUT_BYTES, usage: U.STORAGE });
        const fmaBenchBg = d.createBindGroup({
          layout: fmaBenchPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: inBuf } },
            { binding: 1, resource: { buffer: benchOutBuf } },
          ],
        });
        const splitBenchBg = d.createBindGroup({
          layout: splitBenchPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: inBuf } },
            { binding: 1, resource: { buffer: benchOutBuf } },
          ],
        });

        const dispatchBench = (pipe: any, bg: any) => {
          const benchEnc = d.createCommandEncoder();
          const benchPass = benchEnc.beginComputePass();
          benchPass.setPipeline(pipe);
          benchPass.setBindGroup(0, bg);
          benchPass.dispatchWorkgroups(FMA_BENCH_DISPATCH_WG);
          benchPass.end();
          d.queue.submit([benchEnc.finish()]);
        };

        // Warm both pipelines once before popping error scopes and timing.
        dispatchBench(fmaBenchPipe, fmaBenchBg);
        dispatchBench(splitBenchPipe, splitBenchBg);

        if (pushedScopes > 0) {
          const benchScopeErr = await popAllErrorScopes();
          if (benchScopeErr) return 'fma';
        }

        if ((await waitWorkDone()) !== 'ok') return 'fma';

        // Order-balanced paired timing: [fma, split, split, fma].
        const schedule: Array<['fma' | 'split', any, any]> = [
          ['fma', fmaBenchPipe, fmaBenchBg],
          ['split', splitBenchPipe, splitBenchBg],
          ['split', splitBenchPipe, splitBenchBg],
          ['fma', fmaBenchPipe, fmaBenchBg],
        ];
        const fmaSamples: number[] = [];
        const splitSamples: number[] = [];
        for (const [kind, pipe, bg] of schedule) {
          const t0 = nowMs();
          dispatchBench(pipe, bg);
          if ((await waitWorkDone()) !== 'ok') return 'fma';
          const dt = Math.max(0, nowMs() - t0);
          if (kind === 'fma') fmaSamples.push(dt);
          else splitSamples.push(dt);
        }

        const fmaMs = fmaSamples[0] + fmaSamples[1];
        const splitMs = splitSamples[0] + splitSamples[1];
        if (Math.max(fmaMs, splitMs) < FMA_BENCH_MIN_MS) return 'fma';
        // Require SPLIT to beat FMA in both paired rounds (blocks single-call JIT/timer spikes).
        const splitWonBothRounds =
          splitSamples[0] < fmaSamples[0] && splitSamples[1] < fmaSamples[1];
        return splitWonBothRounds && splitMs < fmaMs * FMA_BENCH_SPLIT_SPEEDUP_RATIO
          ? 'split'
          : 'fma';
      } catch {
        if (pushedScopes > 0) {
          try {
            await popAllErrorScopes();
          } catch {
            // Ignore error-scope cleanup failure on lost devices
          }
        }
        return 'fma';
      }
    } catch {
      if (pushedScopes > 0) {
        try {
          await popAllErrorScopes();
        } catch {
          // Ignore error-scope cleanup failure on lost devices
        }
      }
      return 'split·err';
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (benchTimer !== null) clearTimeout(benchTimer);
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
      benchOutBuf?.destroy?.();
    }
  })();

  fmaProbeCache.set(devObj, task);
  return task;
}

/** Convenience boolean wrapper around `probeHardwareFmaKernel(device)` returning `true` only for verified `'fma'`. */
export function probeHardwareFma(device: unknown): Promise<boolean> {
  return probeHardwareFmaKernel(device).then((k) => k === 'fma');
}
