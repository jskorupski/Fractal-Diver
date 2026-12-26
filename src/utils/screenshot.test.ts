import { getWallpaperDimensions, takeWallpaperScreenshot } from './screenshot';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { WebGPURenderer, RenderTarget } from 'three/webgpu';

const mockState = vi.hoisted(() => ({
  callOrder: [] as string[],
  onSubmittedWorkDone: vi.fn().mockResolvedValue(undefined),
  createdRTs: [] as any[],
  rendererInstance: null as any,
}));

vi.mock('three', async () => {
  const actual = (await vi.importActual('three')) as any;
  return {
    ...actual,
  };
});

vi.mock('three/webgpu', () => {
  return {
    WebGPURenderer: vi.fn().mockImplementation(function () {
      let currentTarget: any = null;
      const recordedTargetScissors: Array<{ target: any; scissorTest: boolean | null }> = [];
      const renderObject = {
        outputColorSpace: '',
        toneMapping: 0,
        autoClear: true,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setRenderTarget: vi.fn((rt: any) => {
          currentTarget = rt ?? null;
        }),
        initRenderTarget: vi.fn(),
        render: vi.fn(() => {
          recordedTargetScissors.push({
            target: currentTarget,
            scissorTest: currentTarget ? Boolean(currentTarget.scissorTest) : null,
          });
        }),
        recordedTargetScissors,
        dispose: vi.fn(() => mockState.callOrder.push('renderer.dispose')),
        init: vi.fn().mockResolvedValue(undefined),
        backend: {
          device: {
            queue: {
              onSubmittedWorkDone: mockState.onSubmittedWorkDone,
            },
          },
        },
      };
      mockState.rendererInstance = renderObject;
      return renderObject;
    }),
    NodeUpdateType: { RENDER: 'render' },
    NodeMaterial: class {
      fragmentNode: any = null;
      vertexNode: any = null;
      blending = 1;
      depthTest = true;
      depthWrite = true;
      dispose() {
        mockState.callOrder.push('material.dispose');
      }
    },
    RenderTarget: vi.fn().mockImplementation(function (w = 1, h = 1, options: Record<string, any> = {}) {
      const rt = {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        scissorTest: false,
        dispose: vi.fn(() => mockState.callOrder.push('rt.dispose')),
      };
      mockState.createdRTs.push(rt);
      return rt;
    }),
  };
});

vi.mock('three/tsl', () => ({
  uniform: vi.fn((val, type) => {
    const u: any = { value: val, _raw: val, _type: type };
    u.setGroup = vi.fn(() => u);
    return u;
  }),
  sharedUniformGroup: vi.fn((name, order, updateType) => ({ name, order, updateType })),
  acesFilmicToneMapping: vi.fn((c) => c),
  workingToColorSpace: vi.fn((c) => c),
  array: vi.fn((arr) => ({ element: vi.fn(() => arr[0]) })),
  vertexIndex: { isVertexIndex: true },
  uv: vi.fn(),
  int: vi.fn((v) => v),
  float: vi.fn((v) => {
    const node: any = {
      value: v,
      add: vi.fn(() => node),
      sub: vi.fn(() => node),
      div: vi.fn(() => node),
    };
    return node;
  }),
  vec2: vi.fn((x, y) => ({ x, y })),
  vec4: vi.fn((x, y, z, w) => ({ x, y, z, w })),
  ivec2: vi.fn((v) => ({ value: v })),
  screenCoordinate: {
    isScreenCoordinate: true,
    x: { div: vi.fn(() => 0.5) },
    y: { div: vi.fn(() => 0.5) },
  },
  textureLoad: vi.fn((tex) => ({ value: tex })),
  select: vi.fn((c, a, b) => ({ c, a, b })),
  equal: vi.fn((a, b) => ({ a, b })),
  mix: vi.fn((a, b, w) => ({ a, b, w })),
  max: vi.fn((a, b) => ({ a, b })),
  wgslFn: vi.fn(() =>
    vi.fn(() => ({
      toVar: vi.fn(() => ({ isSampleVar: true })),
    })),
  ),
}));

describe('takeWallpaperScreenshot', () => {
  beforeEach(() => {
    mockState.callOrder.length = 0;
    mockState.createdRTs.length = 0;
    mockState.onSubmittedWorkDone.mockClear();

    Object.defineProperty(window, 'screen', {
      value: { width: 1280, height: 720 },
      configurable: true,
    });
    Object.defineProperty(window, 'devicePixelRatio', {
      value: 1,
      configurable: true,
    });

    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          toDataURL: vi.fn().mockReturnValue('data:image/png;base64,mock'),
          toBlob: vi.fn((cb) => cb(new Blob(['mock_content'], { type: 'image/jpeg' }))),
          getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }),
        } as any;
      }
      if (tag === 'a') {
        return {
          href: '',
          download: '',
          click: vi.fn(),
        } as any;
      }
      return document.createElement(tag);
    });

    vi.spyOn(document.body, 'appendChild').mockImplementation((v) => v);
    vi.spyOn(document.body, 'removeChild').mockImplementation((v) => v);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs 4 Halton samples into HalfFloatType targets with sRGB/ACES parity and disposes RTs before renderer', async () => {
    await takeWallpaperScreenshot({
      fractalType: 0,
      cameraPosition: [0, 0, -2.5],
      focusDist: 2.5,
      zoom: 2.0,
      offset: new THREE.Vector3(),
      rotation: new THREE.Quaternion(),
      parameters: {
        qualityOffset: 0,
        param1: 1,
        param2: 2,
        param3: 3,
        baseColor: '#ffffff',
        accentColor: '#000000',
      },
      slicerEnabled: false,
      slicerOffset: 0,
      slicerAxis: 2,
      adaptiveSettledIterations: 50,
      settledSteps: 100,
      interactiveSteps: 0,
      interactiveEpsilon: 0.001,
      settledEpsilon: 0.0001,
    });

    expect(WebGPURenderer).toHaveBeenCalled();
    expect(RenderTarget).toHaveBeenCalledTimes(2);
    expect(mockState.createdRTs[0].options.type).toBe(THREE.HalfFloatType);

    const rendererInstance = mockState.rendererInstance;
    expect(rendererInstance.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(rendererInstance.toneMapping).toBe(THREE.NoToneMapping);
    // 2560x1440 => 10 strips per sample, paced every 5 strips = 2 syncs/sample * 4 samples = 8
    // (final blit captures synchronously via ctx.drawImage with zero intervening async wait)
    expect(mockState.onSubmittedWorkDone).toHaveBeenCalledTimes(8);
    expect(mockState.callOrder.indexOf('rt.dispose')).toBeLessThan(
      mockState.callOrder.indexOf('renderer.dispose'),
    );
  });

  it('caps resolution at 3840px on ultra-high-DPI screens and scissor-tiles ~400k px strips', async () => {
    Object.defineProperty(window, 'screen', {
      value: { width: 2560, height: 1440 },
      configurable: true,
    });
    Object.defineProperty(window, 'devicePixelRatio', {
      value: 2,
      configurable: true,
    });

    const createdCanvases: any[] = [];
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        const c = {
          width: 0,
          height: 0,
          toBlob: vi.fn((cb) => cb(new Blob(['mock_content'], { type: 'image/jpeg' }))),
          getContext: vi.fn().mockReturnValue({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage: vi.fn(),
          }),
        };
        createdCanvases.push(c);
        return c as any;
      }
      if (tag === 'a') {
        return { href: '', download: '', click: vi.fn() } as any;
      }
      return document.createElement(tag);
    });

    await takeWallpaperScreenshot({
      fractalType: 1,
      zoom: 1.0,
      offset: new THREE.Vector3(),
      rotation: new THREE.Quaternion(),
      parameters: { qualityOffset: 0, param1: 3.48, param2: 0, param3: 0 },
      slicerEnabled: true,
      slicerOffset: 0.25,
      slicerAxis: 0,
      adaptiveSettledIterations: 16,
      settledSteps: 800,
      interactiveSteps: 120,
      interactiveEpsilon: 0.0005,
      settledEpsilon: 0.0001,
    });

    // nativeWidth = 2560 * 2 = 5120 -> capped to 3840; canvas backing stores are zeroed on teardown
    expect(mockState.rendererInstance.setSize).toHaveBeenCalledWith(3840, 2160, false);
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);
    expect(createdCanvases[1].width).toBe(0);
    expect(createdCanvases[1].height).toBe(0);

    // 3840x2160 (~8.29M px) -> 21 horizontal strips * 4 samples + 1 blit = 85 render calls
    const offscreenDraws = mockState.rendererInstance.recordedTargetScissors.filter(
      (entry: { target: unknown }) => entry.target !== null,
    );
    expect(offscreenDraws.length).toBe(84);
    expect(offscreenDraws.every((entry: { scissorTest: boolean | null }) => entry.scissorTest === true)).toBe(true);
    expect(mockState.createdRTs.every((rt) => rt.scissorTest === false)).toBe(true);
    expect(mockState.rendererInstance.render.mock.calls.length).toBeGreaterThan(80);
    // 21 strips paced every 5 strips => 5 syncs/sample * 4 = 20 (final blit captures synchronously)
    expect(mockState.onSubmittedWorkDone).toHaveBeenCalledTimes(20);
  });

  it('disposes uninitialized animation and backend when init rejects before allocations (0.187 state)', async () => {
    const animDispose = vi.fn(() => mockState.callOrder.push('_animation.dispose'));
    const backendDispose = vi.fn(() => mockState.callOrder.push('backend.dispose'));
    (WebGPURenderer as any).mockImplementationOnce(function () {
      const r = {
        initialized: false,
        _initialized: false,
        outputColorSpace: '',
        toneMapping: 0,
        setSize: vi.fn(),
        init: vi.fn().mockRejectedValue(new Error('WebGPU init failed')),
        dispose: vi.fn(() => mockState.callOrder.push('renderer.dispose')),
        _animation: { dispose: animDispose },
        backend: { dispose: backendDispose },
      };
      mockState.rendererInstance = r;
      return r;
    });

    await expect(
      takeWallpaperScreenshot({
        fractalType: 0,
        zoom: 1.2,
        offset: new THREE.Vector3(),
        rotation: new THREE.Quaternion(),
        parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
        slicerEnabled: false,
        slicerOffset: 0,
        slicerAxis: 2,
        adaptiveSettledIterations: 10,
        settledSteps: 800,
        interactiveSteps: 120,
        interactiveEpsilon: 0.0005,
        settledEpsilon: 0.0001,
      }),
    ).rejects.toThrow('WebGPU init failed');

    expect(mockState.rendererInstance.dispose).not.toHaveBeenCalled();
    expect(animDispose).toHaveBeenCalledTimes(1);
    expect(backendDispose).toHaveBeenCalledTimes(1);
  });

  it('waits for async Three.js 0.187 Renderer.dispose() before resolving and before disposing materials', async () => {
    let resolveDispose!: () => void;
    (WebGPURenderer as any).mockImplementationOnce(function () {
      const r = {
        outputColorSpace: '',
        toneMapping: 0,
        autoClear: true,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setRenderTarget: vi.fn(),
        initRenderTarget: vi.fn(),
        render: vi.fn(),
        init: vi.fn().mockResolvedValue(undefined),
        dispose: vi.fn(() => {
          mockState.callOrder.push('renderer.dispose:start');
          return new Promise<void>((resolve) => {
            resolveDispose = () => {
              mockState.callOrder.push('renderer.dispose:end');
              resolve();
            };
          });
        }),
        backend: {
          device: {
            queue: { onSubmittedWorkDone: mockState.onSubmittedWorkDone },
          },
        },
      };
      mockState.rendererInstance = r;
      return r;
    });

    let settled = false;
    const capturePromise = takeWallpaperScreenshot({
      fractalType: 0,
      zoom: 1.2,
      offset: new THREE.Vector3(),
      rotation: new THREE.Quaternion(),
      parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
      slicerEnabled: false,
      slicerOffset: 0,
      slicerAxis: 2,
      adaptiveSettledIterations: 10,
      settledSteps: 800,
      interactiveSteps: 120,
      interactiveEpsilon: 0.0005,
      settledEpsilon: 0.0001,
    }).then(() => {
      settled = true;
    });

    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 5));
      if (mockState.callOrder.includes('renderer.dispose:start')) break;
    }

    expect(mockState.callOrder).toContain('renderer.dispose:start');
    expect(mockState.callOrder).not.toContain('material.dispose');
    expect(settled).toBe(false);

    resolveDispose();
    await capturePromise;
    expect(settled).toBe(true);
    expect(mockState.callOrder.indexOf('renderer.dispose:end')).toBeLessThan(
      mockState.callOrder.indexOf('material.dispose'),
    );
  });

  it('rejects when canvas.toBlob returns null', async () => {
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          toBlob: vi.fn((cb) => cb(null)),
          getContext: vi.fn().mockReturnValue({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage: vi.fn(),
          }),
        } as any;
      }
      return document.createElement(tag);
    });

    await expect(
      takeWallpaperScreenshot({
        fractalType: 0,
        zoom: 1.2,
        offset: new THREE.Vector3(),
        rotation: new THREE.Quaternion(),
        parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
        slicerEnabled: false,
        slicerOffset: 0,
        slicerAxis: 2,
        adaptiveSettledIterations: 10,
        settledSteps: 800,
        interactiveSteps: 120,
        interactiveEpsilon: 0.0005,
        settledEpsilon: 0.0001,
      }),
    ).rejects.toThrow('Failed to create blob from HD canvas');
  });

  it('rejects cleanly when 2D canvas context is unavailable instead of calling toBlob on WebGPU canvas', async () => {
    const webgpuToBlob = vi.fn();
    let canvasCount = 0;
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        const isFirst = canvasCount++ === 0;
        return {
          width: 0,
          height: 0,
          toBlob: isFirst ? webgpuToBlob : vi.fn(),
          getContext: vi.fn().mockReturnValue(null),
        } as any;
      }
      return document.createElement(tag);
    });

    await expect(
      takeWallpaperScreenshot({
        fractalType: 0,
        zoom: 1.2,
        offset: new THREE.Vector3(),
        rotation: new THREE.Quaternion(),
        parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
        slicerEnabled: false,
        slicerOffset: 0,
        slicerAxis: 2,
        adaptiveSettledIterations: 10,
        settledSteps: 800,
        interactiveSteps: 120,
        interactiveEpsilon: 0.0005,
        settledEpsilon: 0.0001,
      }),
    ).rejects.toThrow('Failed to acquire 2D canvas context for wallpaper export');
    expect(webgpuToBlob).not.toHaveBeenCalled();
  });

  it('clamps export dimensions to device.limits.maxTextureDimension2D preserving aspect ratio', async () => {
    Object.defineProperty(window, 'screen', {
      value: { width: 1920, height: 1080 },
      configurable: true,
    });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    (WebGPURenderer as any).mockImplementationOnce(function () {
      const renderObject = {
        outputColorSpace: '',
        toneMapping: 0,
        autoClear: true,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setRenderTarget: vi.fn(),
        initRenderTarget: vi.fn(),
        render: vi.fn(),
        dispose: vi.fn(() => mockState.callOrder.push('renderer.dispose')),
        init: vi.fn().mockResolvedValue(undefined),
        backend: {
          device: {
            limits: { maxTextureDimension2D: 2048 },
            queue: { onSubmittedWorkDone: mockState.onSubmittedWorkDone },
          },
        },
      };
      mockState.rendererInstance = renderObject;
      return renderObject;
    });

    await takeWallpaperScreenshot({
      fractalType: 0,
      zoom: 1.2,
      offset: new THREE.Vector3(),
      rotation: new THREE.Quaternion(),
      parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
      slicerEnabled: false,
      slicerOffset: 0,
      slicerAxis: 2,
      adaptiveSettledIterations: 10,
      settledSteps: 800,
      interactiveSteps: 120,
      interactiveEpsilon: 0.0005,
      settledEpsilon: 0.0001,
    });

    expect(mockState.rendererInstance.setSize).toHaveBeenLastCalledWith(2048, 1152, false);
    expect(mockState.createdRTs[0].width).toBe(2048);
    expect(mockState.createdRTs[0].height).toBe(1152);
  });

  it('rejects WebGL fallback backends and skips renderer.dispose() when _initialized === false', async () => {
    const animDispose = vi.fn();
    const backendDispose = vi.fn();
    let disposeFn!: ReturnType<typeof vi.fn>;
    (WebGPURenderer as any).mockImplementationOnce(function () {
      disposeFn = vi.fn();
      return {
        outputColorSpace: '',
        toneMapping: 0,
        _initialized: false,
        _animation: { stop: vi.fn(), dispose: animDispose },
        setSize: vi.fn(),
        init: vi.fn().mockResolvedValue(undefined),
        dispose: disposeFn,
        backend: { isWebGLBackend: true, dispose: backendDispose },
      };
    });

    await expect(
      takeWallpaperScreenshot({
        fractalType: 0,
        zoom: 1.2,
        offset: new THREE.Vector3(),
        rotation: new THREE.Quaternion(),
        parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
        slicerEnabled: false,
        slicerOffset: 0,
        slicerAxis: 2,
        adaptiveSettledIterations: 10,
        settledSteps: 800,
        interactiveSteps: 120,
        interactiveEpsilon: 0.0005,
        settledEpsilon: 0.0001,
      }),
    ).rejects.toThrow('WebGPU is unavailable for offscreen wallpaper capture');
    expect(disposeFn).not.toHaveBeenCalled();
    expect(animDispose).toHaveBeenCalledTimes(1);
    expect(backendDispose).toHaveBeenCalledTimes(1);
  });

  it('captures ctx.drawImage synchronously after final blit without awaiting onSubmittedWorkDone and rejects non-finite cameraPosition into legacy fallback', async () => {
    const events: string[] = [];
    const drawImage = vi.fn(() => events.push('drawImage'));
    mockState.onSubmittedWorkDone.mockImplementation(async () => {
      events.push('onSubmittedWorkDone');
    });

    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          toBlob: vi.fn((cb) => cb(new Blob(['mock_content'], { type: 'image/jpeg' }))),
          getContext: vi.fn().mockReturnValue({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage,
          }),
        } as any;
      }
      if (tag === 'a') {
        return { href: '', download: '', click: vi.fn() } as any;
      }
      return document.createElement(tag);
    });

    (WebGPURenderer as any).mockImplementationOnce(function () {
      const renderObject = {
        outputColorSpace: '',
        toneMapping: 0,
        autoClear: true,
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setRenderTarget: vi.fn(),
        initRenderTarget: vi.fn(),
        render: vi.fn(() => events.push('render')),
        dispose: vi.fn(() => mockState.callOrder.push('renderer.dispose')),
        init: vi.fn().mockResolvedValue(undefined),
        backend: {
          device: {
            queue: {
              onSubmittedWorkDone: mockState.onSubmittedWorkDone,
            },
          },
        },
      };
      mockState.rendererInstance = renderObject;
      return renderObject;
    });

    const { uniform } = await import('three/tsl');
    (uniform as any).mockClear();

    await takeWallpaperScreenshot({
      fractalType: 0,
      cameraPosition: [Number.NaN, 0, -2.5],
      focusDist: 2.5,
      zoom: 1.2,
      offset: new THREE.Vector3(0, 0, 0),
      rotation: new THREE.Quaternion(),
      parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
      slicerEnabled: false,
      slicerOffset: 0,
      slicerAxis: 2,
      adaptiveSettledIterations: 10,
      settledSteps: 800,
      interactiveSteps: 120,
      interactiveEpsilon: 0.0005,
      settledEpsilon: 0.0001,
    });

    // Final blit render must be immediately followed by drawImage with zero intervening queue syncs
    const drawIdx = events.indexOf('drawImage');
    expect(drawIdx).toBeGreaterThan(0);
    expect(events[drawIdx - 1]).toBe('render');
    expect(events.slice(drawIdx)).toEqual(['drawImage']);

    // Non-finite cameraPosition fell back to legacy zoom=1.2 => finite uniformOriginHi/Lo/Sub
    const vec3Calls = (uniform as any).mock.calls
      .map((c: any[]) => c[0])
      .filter((v: any) => v instanceof THREE.Vector3);
    expect(vec3Calls.length).toBeGreaterThanOrEqual(3);
    for (const v of vec3Calls) {
      expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
    }
  });

  it('computes accurate native-resolution wallpaper dimensions capped at 3840px across DPR tiers', () => {
    // 1x 1920x1080 desktop -> 2x supersampled render, native 1920x1080 output
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    Object.defineProperty(window, 'screen', { value: { width: 1920, height: 1080 }, configurable: true });
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 1920,
      finalHeight: 1080,
      renderWidth: 3840,
      renderHeight: 2160,
    });

    // 2x 1440x900 laptop -> native 2880x1800 output (not falsely 3840x2160)
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    Object.defineProperty(window, 'screen', { value: { width: 1440, height: 900 }, configurable: true });
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 2880,
      finalHeight: 1800,
      renderWidth: 2880,
      renderHeight: 1800,
    });

    // 3x 390x844 phone -> native 1170x2532 portrait output
    Object.defineProperty(window, 'devicePixelRatio', { value: 3, configurable: true });
    Object.defineProperty(window, 'screen', { value: { width: 390, height: 844 }, configurable: true });
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 1170,
      finalHeight: 2532,
      renderWidth: 1170,
      renderHeight: 2532,
    });

    // 2x 2560x1440 (5K) -> capped to 3840x2160
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    Object.defineProperty(window, 'screen', { value: { width: 2560, height: 1440 }, configurable: true });
    expect(getWallpaperDimensions()).toEqual({
      finalWidth: 3840,
      finalHeight: 2160,
      renderWidth: 3840,
      renderHeight: 2160,
    });
  });

  it('forwards custom renderConfig packed uniforms into offscreen wallpaper capture', async () => {
    const { uniform } = await import('three/tsl');
    const { DEFAULT_RENDER_CONFIG } = await import('../renderConfig/types');
    (uniform as any).mockClear();

    await takeWallpaperScreenshot({
      fractalType: 0,
      cameraPosition: [0, 0, -2.5],
      focusDist: 2.5,
      rotation: new THREE.Quaternion(),
      parameters: {
        qualityOffset: 0,
        param1: 8,
        param2: 0,
        param3: 0,
        baseColor: '#ffffff',
        accentColor: '#ffaa00',
      },
      slicerEnabled: true,
      slicerOffset: 0.1,
      slicerAxis: 2,
      adaptiveSettledIterations: 20,
      settledSteps: 100,
      interactiveSteps: 50,
      interactiveEpsilon: 0.001,
      settledEpsilon: 0.0001,
      renderConfig: {
        ...DEFAULT_RENDER_CONFIG,
        lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 1.5, rimStrength: 0.45 },
        material: { ...DEFAULT_RENDER_CONFIG.material, exposure: 2.1, trapBias: 0.3 },
        atmosphere: {
          ...DEFAULT_RENDER_CONFIG.atmosphere,
          fogDensity: 0.8,
          fogColor: '#123456',
          skyColor: '#654321',
        },
        flags: { aoEnabled: true, fogEnabled: false, slicerInvert: true },
      },
    });

    const allUniforms = (uniform as any).mock.results.map((r: any) => r.value);
    const vec4Uniforms = allUniforms.filter((u: any) => u?.value?.isVector4);
    const lightMain = vec4Uniforms[vec4Uniforms.length - 4].value;
    const colorOpts = vec4Uniforms[vec4Uniforms.length - 2].value;
    const atmosphere = vec4Uniforms[vec4Uniforms.length - 1].value;
    expect(lightMain.w).toBe(1.5);
    expect(colorOpts.x).toBe(2.1);
    expect(colorOpts.y).toBe(0.45);
    expect(colorOpts.w).toBe(0.3);
    expect(atmosphere.x).toBe(0.8);

    const colorUniforms = allUniforms.filter((u: any) => u?.value?.isColor);
    const fogColor = colorUniforms[colorUniforms.length - 2].value;
    const skyColor = colorUniforms[colorUniforms.length - 1].value;
    const expFog = new THREE.Color('#123456');
    const expSky = new THREE.Color('#654321');
    expect(fogColor.r).toBeCloseTo(expFog.r, 5);
    expect(skyColor.b).toBeCloseTo(expSky.b, 5);

    const intUniforms = allUniforms.filter((u: any) => u?._type === 'int');
    // aoEnabled (1) | slicerInvert (4) = 5
    expect(intUniforms[intUniforms.length - 1].value).toBe(5);
  });

  it('uses explicit useFma flag without extra FMA probe and yields every 3 df64 strips', async () => {
    const { probeHardwareFma } = await import('./gpuTier');
    const probeSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(await import('./gpuTier'), 'probeHardwareFma').mockImplementation(probeSpy);
    void probeHardwareFma;

    mockState.onSubmittedWorkDone.mockClear();

    await takeWallpaperScreenshot({
      fractalType: 0,
      cameraPosition: [0, 0, -5e-6],
      focusDist: 5e-6,
      rotation: new THREE.Quaternion(),
      parameters: {
        qualityOffset: 0,
        param1: 8,
        param2: 0,
        param3: 0,
        baseColor: '#ffffff',
        accentColor: '#ffaa00',
      },
      slicerEnabled: false,
      slicerOffset: 0,
      slicerAxis: 2,
      adaptiveSettledIterations: 20,
      settledSteps: 100,
      interactiveSteps: 50,
      interactiveEpsilon: 0.001,
      settledEpsilon: 0.0001,
      useFma: false,
    });

    // Explicit useFma skips hardware FMA probe completely
    expect(probeSpy).not.toHaveBeenCalled();
    // Yields every 3 df64 strips (instead of every single strip) across 4 Halton samples
    const totalRenderPasses = mockState.rendererInstance.render.mock.calls.length;
    expect(mockState.onSubmittedWorkDone).toHaveBeenCalled();
    expect(mockState.onSubmittedWorkDone.mock.calls.length).toBeLessThan(
      Math.ceil(totalRenderPasses / 2),
    );
  });
});
