import { describe, it, expect, vi } from 'vitest';
import {
  canProbeHardwareFma,
  detectGpuTier,
  getGpuTierConfig,
  probeHardwareFma,
  probeHardwareFmaKernel,
} from './gpuTier';

describe('gpuTier detection', () => {
  it('classifies discrete desktop WebGPU devices as desktop-high without extra requestAdapter calls', () => {
    const mockRenderer = {
      hasFeature: (name: string) => name === 'float32-filterable',
      backend: {
        device: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: false },
        },
      },
    };

    const tier = detectGpuTier(mockRenderer, {
      hasTouch: false,
      hardwareConcurrency: 12,
      deviceMemory: 16,
    });
    expect(tier.id).toBe('desktop-high');
    expect(tier.useFloat32Accum).toBe(true);
    expect(tier.allowInteractiveF32Fallback).toBe(false);
    expect(tier.defaultSettledSamples).toBe(16);
    expect(tier.maxTileCount).toBe(16);
    expect(tier.dprBudget.settledPixelBudget).toBe(2_500_000);
    expect(tier.dprBudget.minLargeViewportInteractiveDpr).toBe(0.5);
  });

  it('uses adapter limits/features when device limits are default, protects 6-core Macs on mobile-high, and gates useFloat32Accum on device hasFeature', () => {
    const adapterBackedRenderer = {
      hasFeature: (name: string) => name === 'float32-filterable',
      backend: {
        adapter: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          info: { isFallbackAdapter: false },
        },
        device: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 256 * 1024 * 1024 },
        },
      },
    };

    // 8+ cores with 2 GiB adapter limit -> desktop-high
    const desktop8 = detectGpuTier(adapterBackedRenderer, {
      hasTouch: false,
      hardwareConcurrency: 8,
      deviceMemory: 16,
    });
    expect(desktop8.id).toBe('desktop-high');
    expect(desktop8.useFloat32Accum).toBe(true);

    // 6-core integrated Mac -> stays protected on mobile-high (32 tiles max)
    const mac6 = detectGpuTier(adapterBackedRenderer, {
      hasTouch: false,
      hardwareConcurrency: 6,
      deviceMemory: 16,
    });
    expect(mac6.id).toBe('mobile-high');
    expect(mac6.maxTileCount).toBe(32);
    expect(mac6.useFloat32Accum).toBe(false);
    expect(mac6.dprBudget.minLargeViewportInteractiveDpr).toBe(0.375);
    expect(getGpuTierConfig('mobile-high').dprBudget.minLargeViewportInteractiveDpr).toBe(0.375);
    expect(getGpuTierConfig('mobile-low').maxTileCount).toBe(32);
    expect(getGpuTierConfig('mobile-low').dprBudget.minLargeViewportInteractiveDpr).toBe(0.375);
    expect(getGpuTierConfig('desktop-high').dprBudget.minLargeViewportInteractiveDpr).toBe(0.5);

    // Desktop adapter without enabled device float32-filterable -> desktop-high with HalfFloatType (useFloat32Accum = false)
    const noFloat32DeviceRenderer = {
      hasFeature: () => false,
      backend: {
        adapter: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
        },
        device: {
          features: new Set(['core-features-and-limits']),
          limits: { maxBufferSize: 256 * 1024 * 1024 },
        },
      },
    };
    const noF32Tier = detectGpuTier(noFloat32DeviceRenderer, {
      hasTouch: false,
      hardwareConcurrency: 12,
      deviceMemory: 16,
    });
    expect(noF32Tier.id).toBe('desktop-high');
    expect(noF32Tier.useFloat32Accum).toBe(false);
  });

  it('prevents false mobile-low downgrade on desktop Safari/WebKit lacking core-features-and-limits', () => {
    const safariDesktopMock = {
      hasFeature: () => false,
      backend: {
        device: {
          features: new Set(['float32-filterable']),
          limits: { maxBufferSize: 1024 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: false },
        },
      },
    };

    const tier = detectGpuTier(safariDesktopMock, {
      hasTouch: false,
      hardwareConcurrency: 8,
      deviceMemory: 8,
    });
    expect(tier.id).toBe('mobile-high');
    expect(tier.useFloat32Accum).toBe(false);
    expect(tier.dprBudget.maxSettledDpr).toBe(2.25);
  });

  it('classifies fallback adapters, compat touch/constrained devices, and low-spec touch devices as mobile-low', () => {
    const fallbackRenderer = {
      backend: {
        device: {
          features: new Set(['core-features-and-limits', 'float32-filterable']),
          limits: { maxBufferSize: 2 * 1024 * 1024 * 1024 },
          adapterInfo: { isFallbackAdapter: true },
        },
      },
    };
    expect(detectGpuTier(fallbackRenderer, { hasTouch: false }).id).toBe('mobile-low');

    const compatConstrainedRenderer = {
      backend: {
        device: {
          features: new Set<string>(),
          limits: { maxBufferSize: 128 * 1024 * 1024 },
        },
      },
    };
    expect(detectGpuTier(compatConstrainedRenderer, { hasTouch: false }).id).toBe('mobile-low');

    const compatTouchRenderer = {
      backend: {
        device: {
          features: new Set<string>(),
          limits: { maxBufferSize: 512 * 1024 * 1024 },
        },
      },
    };
    expect(detectGpuTier(compatTouchRenderer, { hasTouch: true, hardwareConcurrency: 8, deviceMemory: 8 }).id).toBe(
      'mobile-low'
    );

    const lowSpecTouchRenderer = {
      backend: {
        device: {
          features: new Set(['core-features-and-limits']),
          limits: { maxBufferSize: 512 * 1024 * 1024 },
        },
      },
    };
    expect(detectGpuTier(lowSpecTouchRenderer, { hasTouch: true, hardwareConcurrency: 4, deviceMemory: 8 }).id).toBe(
      'mobile-low'
    );
    expect(detectGpuTier(lowSpecTouchRenderer, { hasTouch: true, hardwareConcurrency: 8, deviceMemory: 4 }).id).toBe(
      'mobile-low'
    );
  });

  it('gracefully handles minimal mocked renderers with missing adapterInfo/features/limits', () => {
    const minimalMock = {
      backend: {
        device: {
          lost: new Promise(() => {}),
        },
      },
    };
    const tier = detectGpuTier(minimalMock, { hasTouch: false });
    expect(tier.id).toBe('mobile-high');
    expect(detectGpuTier(undefined, { hasTouch: false }).id).toBe('mobile-high');
    expect(getGpuTierConfig('mobile-low').dprBudget.maxInteractiveDpr).toBe(1.25);

    // Sanitizes NaN/zero navigator stats, treats fine-pointer touch laptops as desktop-capable,
    // distinguishes large-texture Safari adapters, and handles adapterless 256MiB desktop devices
    expect(
      detectGpuTier(minimalMock, { hasTouch: false, hardwareConcurrency: NaN, deviceMemory: 0 }).id
    ).toBe('mobile-high');

    const adapterlessDesktop = {
      backend: {
        device: {
          features: new Set(['float32-filterable']),
          limits: { maxBufferSize: 256 * 1024 * 1024, maxTextureDimension2D: 8192 },
        },
      },
    };
    expect(
      detectGpuTier(adapterlessDesktop, {
        hasTouch: false,
        hardwareConcurrency: 8,
        deviceMemory: 8,
      }).id
    ).toBe('desktop-high');

    const origMatchMedia = window.matchMedia;
    const origMaxTouchPoints = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
    window.matchMedia = () => ({ matches: true }) as MediaQueryList;
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 10, configurable: true });
    try {
      expect(
        detectGpuTier(adapterlessDesktop, {
          hardwareConcurrency: 8,
          deviceMemory: 8,
        }).id
      ).toBe('desktop-high');
    } finally {
      window.matchMedia = origMatchMedia;
      if (origMaxTouchPoints) {
        Object.defineProperty(navigator, 'maxTouchPoints', origMaxTouchPoints);
      } else {
        delete (navigator as any).maxTouchPoints;
      }
    }
  });

  describe('probeHardwareFma', () => {
    function createMockComputeDevice(
      mode: 'fma' | 'fma-rtz' | 'double-round' | 'split-bad' | 'validation-error' | 'throw',
    ) {
      let written: Float32Array | null = null;
      const buffers: Array<{ destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn> }> = [];
      let submitCount = 0;

      const device = {
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn().mockResolvedValue(mode === 'validation-error' ? { message: 'bad shader' } : null),
        createShaderModule: vi.fn(() => ({})),
        createComputePipeline: vi.fn(() => {
          if (mode === 'throw') throw new Error('compute unsupported');
          return { getBindGroupLayout: vi.fn(() => ({})) };
        }),
        createBuffer: vi.fn((desc: { size: number; usage: number }) => {
          const buf = {
            size: desc.size,
            usage: desc.usage,
            destroy: vi.fn(),
            unmap: vi.fn(),
            mapAsync: vi.fn().mockResolvedValue(undefined),
            getMappedRange: vi.fn(() => {
              const out = new Float32Array(12);
              if (written) {
                for (let i = 0; i < 4; i++) {
                  const a = written[i];
                  const b = written[4 + i];
                  const exact = a * b;
                  let p = Math.fround(exact);
                  if (mode === 'fma-rtz' && Math.abs(p) > Math.abs(exact)) {
                    const dv = new DataView(new ArrayBuffer(4));
                    dv.setFloat32(0, p, true);
                    dv.setUint32(0, dv.getUint32(0, true) - 1, true);
                    p = dv.getFloat32(0, true);
                  }
                  const exactRes = Math.fround(exact - p);
                  out[i] = p;
                  out[4 + i] = mode === 'fma' || mode === 'fma-rtz' ? exactRes : 0;
                  out[8 + i] = mode === 'split-bad' ? 0 : exactRes;
                }
              }
              return out.buffer;
            }),
          };
          buffers.push(buf);
          return buf;
        }),
        createBindGroup: vi.fn(() => ({})),
        createCommandEncoder: vi.fn(() => ({
          beginComputePass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          })),
          copyBufferToBuffer: vi.fn(),
          finish: vi.fn(() => ({})),
        })),
        queue: {
          writeBuffer: vi.fn((_buf: unknown, _off: number, data: Float32Array) => {
            written = new Float32Array(data);
          }),
          submit: vi.fn(() => {
            submitCount += 1;
          }),
        },
      };

      return { device, buffers, getSubmitCount: () => submitCount };
    }

    it('returns true and caches per device when GPU preserves exact single-rounded fma residuals (RNE or RTZ)', async () => {
      const { device, buffers, getSubmitCount } = createMockComputeDevice('fma');
      expect(canProbeHardwareFma(device)).toBe(true);

      const first = await probeHardwareFma(device);
      const second = await probeHardwareFma(device);
      expect(first).toBe(true);
      expect(second).toBe(true);
      expect(await probeHardwareFmaKernel(device)).toBe('fma');
      expect(getSubmitCount()).toBe(1);
      expect(buffers.length).toBe(3);
      for (const b of buffers) {
        expect(b.destroy).toHaveBeenCalledTimes(1);
      }
      expect(buffers[2].unmap).toHaveBeenCalledTimes(1);

      // RTZ rounding with exact single-rounded residual also passes (p + r == a * b)
      const rtz = createMockComputeDevice('fma-rtz');
      expect(await probeHardwareFmaKernel(rtz.device)).toBe('fma');
    });

    it('verifies lean SPLIT fallback on double-rounding GPUs and surfaces diagnostic codes on errors', async () => {
      const dr = createMockComputeDevice('double-round');
      expect(await probeHardwareFmaKernel(dr.device)).toBe('split');
      expect(await probeHardwareFma(dr.device)).toBe(false);
      for (const b of dr.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);

      const bad = createMockComputeDevice('split-bad');
      expect(await probeHardwareFmaKernel(bad.device)).toBe('split·chk');
      for (const b of bad.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);

      const ve = createMockComputeDevice('validation-error');
      expect(await probeHardwareFmaKernel(ve.device)).toBe('split·val');
      for (const b of ve.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);

      const th = createMockComputeDevice('throw');
      expect(await probeHardwareFmaKernel(th.device)).toBe('split·err');
      expect(th.device.popErrorScope).toHaveBeenCalledTimes(3);

      // Non-timeout mapAsync rejection (e.g. lost device) returns split·err instead of split·to
      const rejDev = createMockComputeDevice('fma');
      const origCreateBuffer = rejDev.device.createBuffer;
      rejDev.device.createBuffer = vi.fn((desc: { size: number; usage: number }) => {
        const b = origCreateBuffer(desc);
        b.mapAsync = vi.fn().mockRejectedValue(new Error('device lost'));
        return b;
      });
      expect(await probeHardwareFmaKernel(rejDev.device)).toBe('split·err');

      // OOM / internal error scopes are pushed and popped in LIFO order
      const oomDev = createMockComputeDevice('fma');
      let popCall = 0;
      oomDev.device.popErrorScope = vi.fn(async () => (++popCall === 2 ? { message: 'oom' } : null));
      expect(await probeHardwareFmaKernel(oomDev.device)).toBe('split·val');
      expect(oomDev.device.pushErrorScope).toHaveBeenNthCalledWith(1, 'internal');
      expect(oomDev.device.pushErrorScope).toHaveBeenNthCalledWith(2, 'out-of-memory');
      expect(oomDev.device.pushErrorScope).toHaveBeenNthCalledWith(3, 'validation');
      expect(oomDev.device.popErrorScope).toHaveBeenCalledTimes(3);

      expect(canProbeHardwareFma(null)).toBe(false);
      expect(canProbeHardwareFma({ lost: new Promise(() => {}) })).toBe(false);
      expect(await probeHardwareFmaKernel({ lost: new Promise(() => {}) })).toBe('split');
    });

    it('returns split·to and cleans up buffers when mapAsync exceeds timeout, and tolerates popErrorScope cleanup throw', async () => {
      vi.useFakeTimers();
      try {
        const buffers: Array<{ destroy: ReturnType<typeof vi.fn>; unmap: ReturnType<typeof vi.fn> }> = [];
        const stalledDevice = {
          pushErrorScope: vi.fn(),
          popErrorScope: vi.fn().mockResolvedValue(null),
          createShaderModule: vi.fn(() => ({})),
          createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
          createBuffer: vi.fn(() => {
            const buf = {
              destroy: vi.fn(),
              unmap: vi.fn(),
              mapAsync: vi.fn(() => new Promise(() => {})),
              getMappedRange: vi.fn(() => new ArrayBuffer(48)),
            };
            buffers.push(buf);
            return buf;
          }),
          createBindGroup: vi.fn(() => ({})),
          createCommandEncoder: vi.fn(() => ({
            beginComputePass: vi.fn(() => ({
              setPipeline: vi.fn(),
              setBindGroup: vi.fn(),
              dispatchWorkgroups: vi.fn(),
              end: vi.fn(),
            })),
            copyBufferToBuffer: vi.fn(),
            finish: vi.fn(() => ({})),
          })),
          queue: { writeBuffer: vi.fn(), submit: vi.fn() },
        };

        const pending = probeHardwareFmaKernel(stalledDevice);
        await vi.advanceTimersByTimeAsync(2600);
        expect(await pending).toBe('split·to');
        for (const b of buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
        expect(buffers[2].unmap).not.toHaveBeenCalled();

        // Also verifies catch-block error-scope cleanup when popErrorScope itself rejects on a lost device
        const brokenScopeDevice = {
          ...stalledDevice,
          pushErrorScope: vi.fn(),
          popErrorScope: vi.fn().mockRejectedValue(new Error('device lost')),
          createComputePipeline: vi.fn(() => {
            throw new Error('pipeline lost');
          }),
        };
        expect(await probeHardwareFmaKernel(brokenScopeDevice)).toBe('split·err');
        expect(brokenScopeDevice.popErrorScope).toHaveBeenCalledTimes(1);

        // When mapAsync times out and later rejects during readBuf.destroy(), no unhandledRejection fires
        let rejectDelayedMap: ((err: Error) => void) | null = null;
        let unhandledFired = false;
        const onUnhandled = () => {
          unhandledFired = true;
        };
        process.on('unhandledRejection', onUnhandled);
        try {
          const rejectOnDestroyDevice = {
            ...stalledDevice,
            createBuffer: vi.fn(() => {
              const buf = {
                destroy: vi.fn(() => {
                  rejectDelayedMap?.(new Error('destroyed while mapped'));
                }),
                unmap: vi.fn(),
                mapAsync: vi.fn(
                  () =>
                    new Promise<void>((_resolve, reject) => {
                      rejectDelayedMap = reject;
                    }),
                ),
                getMappedRange: vi.fn(() => new ArrayBuffer(48)),
              };
              return buf;
            }),
          };
          const timedOut = probeHardwareFmaKernel(rejectOnDestroyDevice);
          await vi.advanceTimersByTimeAsync(2600);
          expect(await timedOut).toBe('split·to');
          await Promise.resolve();
          expect(unhandledFired).toBe(false);
        } finally {
          process.off('unhandledRejection', onUnhandled);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('benchmarks accurate FMA vs SPLIT in paired order, skips bench on double-rounding, handles sub-0.25ms timers, and cleans up on timeout/error', async () => {
      const createTimedDevice = (
        accuracy: 'fma' | 'double-round',
        opts: {
          durationsMs?: number[];
          rejectWorkDone?: boolean;
          benchValError?: boolean;
          benchThrow?: boolean;
          hangWorkDone?: boolean;
        },
      ) => {
        const base = createMockComputeDevice(accuracy);
        const origCreatePipe = base.device.createComputePipeline;
        let pipeCalls = 0;
        base.device.createComputePipeline = vi.fn(() => {
          pipeCalls += 1;
          if (pipeCalls > 1 && opts.benchThrow) {
            throw new Error('bench compile failed');
          }
          return origCreatePipe();
        });
        let popCalls = 0;
        base.device.popErrorScope = vi.fn(async () => {
          popCalls += 1;
          // 1..3 are accuracy check scopes; 4..6 are bench scopes
          return opts.benchValError && popCalls === 6 ? { message: 'bench validation err' } : null;
        });

        let fakeClock = 0;
        const durations = opts.durationsMs ?? [];
        let workIdx = 0;
        const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeClock);
        (base.device.queue as any).onSubmittedWorkDone = vi.fn(() => {
          if (opts.hangWorkDone) return new Promise<void>(() => {});
          if (opts.rejectWorkDone) return Promise.reject(new Error('queue lost'));
          const dt = durations[workIdx] ?? 0;
          workIdx += 1;
          fakeClock += dt;
          return Promise.resolve();
        });
        return {
          ...base,
          getPipeCalls: () => pipeCalls,
          restore: () => {
            nowSpy.mockRestore();
          },
        };
      };

      // 1. Double-rounding GPU skips bench completely -> 'split', only 1 pipeline created, 1 submit
      const dr = createTimedDevice('double-round', { durationsMs: [0, 10, 1, 1, 10] });
      try {
        expect(await probeHardwareFmaKernel(dr.device)).toBe('split');
        expect(dr.getPipeCalls()).toBe(1);
        expect(dr.getSubmitCount()).toBe(1);
        expect((dr.device.queue as any).onSubmittedWorkDone).not.toHaveBeenCalled();
      } finally {
        dr.restore();
      }

      // 2. Accurate FMA where SPLIT is >= 10% faster (Apple Metal pattern: [warmup, fma=4, split=2, split=2, fma=4]) -> 'split'
      const metalLike = createTimedDevice('fma', { durationsMs: [0, 4, 2, 2, 4] });
      try {
        expect(await probeHardwareFmaKernel(metalLike.device)).toBe('split');
        expect(metalLike.getPipeCalls()).toBe(3); // 1 accuracy + 2 bench
        // 1 accuracy + 2 warmup + 4 timed = 7 submits
        expect(metalLike.getSubmitCount()).toBe(7);
        expect(metalLike.buffers.length).toBe(4); // 3 accuracy + 1 benchOutBuf
        for (const b of metalLike.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
        expect(metalLike.device.popErrorScope).toHaveBeenCalledTimes(6);
      } finally {
        metalLike.restore();
      }

      // 3. Accurate FMA faster than SPLIT ([warmup, fma=2, split=4, split=4, fma=2]) -> 'fma'
      const fmaFaster = createTimedDevice('fma', { durationsMs: [0, 2, 4, 4, 2] });
      try {
        expect(await probeHardwareFmaKernel(fmaFaster.device)).toBe('fma');
        for (const b of fmaFaster.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
      } finally {
        fmaFaster.restore();
      }

      // 4. Within 10% noise band (fma=10, split=9.2 -> 9.2 >= 9.0) -> keep 'fma'
      const withinBand = createTimedDevice('fma', { durationsMs: [0, 5, 4.6, 4.6, 5] });
      try {
        expect(await probeHardwareFmaKernel(withinBand.device)).toBe('fma');
      } finally {
        withinBand.restore();
      }

      // 5. Sub-0.25ms timer resolution -> 'fma'
      const subRes = createTimedDevice('fma', { durationsMs: [0, 0.05, 0.01, 0.01, 0.05] });
      try {
        expect(await probeHardwareFmaKernel(subRes.device)).toBe('fma');
      } finally {
        subRes.restore();
      }

      // 5b. Isolated first-call JIT/timer spike on FMA must not falsely select SPLIT
      const spike = createTimedDevice('fma', { durationsMs: [0, 5, 0.1, 0.1, 0.1] });
      try {
        expect(await probeHardwareFmaKernel(spike.device)).toBe('fma');
      } finally {
        spike.restore();
      }

      // 6. Bench error / validation / queue rejection / timeout all fall back safely to verified 'fma' and destroy buffers
      const valErr = createTimedDevice('fma', { benchValError: true });
      try {
        expect(await probeHardwareFmaKernel(valErr.device)).toBe('fma');
        expect(valErr.buffers.length).toBe(4);
        for (const b of valErr.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
        expect(valErr.device.popErrorScope).toHaveBeenCalledTimes(6);
      } finally {
        valErr.restore();
      }

      const thrown = createTimedDevice('fma', { benchThrow: true });
      try {
        expect(await probeHardwareFmaKernel(thrown.device)).toBe('fma');
        expect(thrown.device.popErrorScope).toHaveBeenCalledTimes(6);
        for (const b of thrown.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
      } finally {
        thrown.restore();
      }

      const rejected = createTimedDevice('fma', { rejectWorkDone: true });
      try {
        expect(await probeHardwareFmaKernel(rejected.device)).toBe('fma');
        for (const b of rejected.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
      } finally {
        rejected.restore();
      }

      vi.useFakeTimers();
      try {
        const hung = createTimedDevice('fma', { hangWorkDone: true });
        try {
          const p = probeHardwareFmaKernel(hung.device);
          await vi.advanceTimersByTimeAsync(2600);
          expect(await p).toBe('fma');
          for (const b of hung.buffers) expect(b.destroy).toHaveBeenCalledTimes(1);
        } finally {
          hung.restore();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps Safari/Firefox omitting navigator.deviceMemory off desktop-high when adapter.limits are absent, and barriers ts() in FMA bench WGSL', async () => {
      const adapterless256 = {
        backend: {
          device: {
            features: new Set(['core-features-and-limits', 'float32-filterable']),
            limits: { maxBufferSize: 256 * 1024 * 1024, maxTextureDimension2D: 8192 },
          },
        },
      };
      const origMem = Object.getOwnPropertyDescriptor(navigator, 'deviceMemory');
      Object.defineProperty(navigator, 'deviceMemory', { value: undefined, configurable: true });
      try {
        expect(
          detectGpuTier(adapterless256, {
            hasTouch: false,
            hardwareConcurrency: 8,
          }).id,
        ).toBe('mobile-high');
      } finally {
        if (origMem) {
          Object.defineProperty(navigator, 'deviceMemory', origMem);
        } else {
          delete (navigator as any).deviceMemory;
        }
      }

      const shaderCodes: string[] = [];
      const dev = {
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn().mockResolvedValue(null),
        createShaderModule: vi.fn(({ code }: { code: string }) => {
          shaderCodes.push(code);
          return {};
        }),
        createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
        createBuffer: vi.fn(() => ({
          destroy: vi.fn(),
          unmap: vi.fn(),
          mapAsync: vi.fn().mockResolvedValue(undefined),
          getMappedRange: vi.fn(() => {
            const out = new Float32Array(12);
            const a0 = 1 + 2 ** -12;
            const pairs: Array<[number, number]> = [
              [a0, a0],
              [1 + 2 ** -11 + 2 ** -13, 1 + 2 ** -12 + 2 ** -14],
              [-a0, a0],
              [Math.fround(1.104089513673785), Math.fround(0.7071067811865476)],
            ];
            for (let i = 0; i < 4; i++) {
              const ex = pairs[i][0] * pairs[i][1];
              const p = Math.fround(ex);
              out[i] = p;
              out[4 + i] = ex - p;
              out[8 + i] = ex - p;
            }
            return out.buffer;
          }),
        })),
        createBindGroup: vi.fn(() => ({})),
        createCommandEncoder: vi.fn(() => ({
          beginComputePass: () => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          }),
          copyBufferToBuffer: vi.fn(),
          finish: vi.fn(() => ({})),
        })),
        queue: {
          writeBuffer: vi.fn(),
          submit: vi.fn(),
          onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
        },
      };
      await probeHardwareFmaKernel(dev);
      const benchCodes = shaderCodes.filter((c) => c.includes('fn ts('));
      expect(benchCodes.length).toBe(2);
      for (const code of benchCodes) {
        expect(code).toContain('let s=br(a+b,g);let v=br(s-a,g);return vec2<f32>(s,br(b-v,g));');
      }
    });

    it('returns split·chk on short mapped buffer and falls back to fma if bench budget is exhausted', async () => {
      const shortBufDevice = {
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn().mockResolvedValue(null),
        createShaderModule: vi.fn(() => ({})),
        createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
        createBuffer: vi.fn(() => ({
          destroy: vi.fn(),
          unmap: vi.fn(),
          mapAsync: vi.fn().mockResolvedValue(undefined),
          getMappedRange: vi.fn(() => new Float32Array(4).buffer),
        })),
        createBindGroup: vi.fn(() => ({})),
        createCommandEncoder: vi.fn(() => ({
          beginComputePass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          })),
          copyBufferToBuffer: vi.fn(),
          finish: vi.fn(() => ({})),
        })),
        queue: {
          writeBuffer: vi.fn(),
          submit: vi.fn(),
          onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
        },
      };
      expect(await probeHardwareFmaKernel(shortBufDevice)).toBe('split·chk');
      expect(shortBufDevice.createComputePipeline).toHaveBeenCalledTimes(1);

      let nowCalls = 0;
      const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
        nowCalls += 1;
        return nowCalls === 1 ? 0 : 3000;
      });
      let written: Float32Array | null = null;
      const exhaustedDevice = {
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn().mockResolvedValue(null),
        createShaderModule: vi.fn(() => ({})),
        createComputePipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
        createBuffer: vi.fn(() => ({
          destroy: vi.fn(),
          unmap: vi.fn(),
          mapAsync: vi.fn().mockResolvedValue(undefined),
          getMappedRange: vi.fn(() => {
            const out = new Float32Array(12);
            if (written) {
              for (let i = 0; i < 4; i++) {
                const exact = written[i] * written[4 + i];
                const p = Math.fround(exact);
                const r = Math.fround(exact - p);
                out[i] = p;
                out[4 + i] = r;
                out[8 + i] = r;
              }
            }
            return out.buffer;
          }),
        })),
        createBindGroup: vi.fn(() => ({})),
        createCommandEncoder: vi.fn(() => ({
          beginComputePass: vi.fn(() => ({
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            dispatchWorkgroups: vi.fn(),
            end: vi.fn(),
          })),
          copyBufferToBuffer: vi.fn(),
          finish: vi.fn(() => ({})),
        })),
        queue: {
          writeBuffer: vi.fn((_b: unknown, _o: number, d: Float32Array) => {
            written = new Float32Array(d);
          }),
          submit: vi.fn(),
          onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
        },
      };
      try {
        expect(await probeHardwareFmaKernel(exhaustedDevice)).toBe('fma');
      } finally {
        nowSpy.mockRestore();
      }
    });
  });
});
