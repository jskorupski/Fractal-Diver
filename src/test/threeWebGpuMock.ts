/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { vi } from 'vitest';

export interface MockRenderTarget {
  width: number;
  height: number;
  options: Record<string, unknown>;
  texture: { isRenderTargetTexture: boolean; width: number; height: number };
  scissor: { set: ReturnType<typeof vi.fn> };
  scissorTest: boolean;
  setSize: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

export interface ThreeWebGpuMockHooks {
  createRenderer?: () => Record<string, unknown>;
  onMaterialDispose?: () => void;
  onRenderTargetCreated?: (rt: MockRenderTarget) => void;
  onRenderTargetDispose?: () => void;
}

/**
 * Shared `three/webgpu` mock matching Three.js 0.187.0 exports used by Fractal Diver.
 * Spreads `actual` exports so `vitest.config.ts`'s `^three$ -> three/webgpu` alias
 * continues providing real `Matrix4`, `Vector3`, `Quaternion`, `Color`, etc.
 */
export async function createThreeWebGpuMock(hooks: ThreeWebGpuMockHooks = {}) {
  const actual = await vi.importActual<typeof import('three/webgpu')>('three/webgpu');
  return {
    ...actual,
    NodeUpdateType: { RENDER: 'render' },
    WebGPURenderer: vi.fn().mockImplementation(function () {
      if (hooks.createRenderer) {
        return hooks.createRenderer();
      }
      return {
        outputColorSpace: '',
        toneMapping: 0,
        autoClear: true,
        depth: true,
        init: vi.fn().mockResolvedValue(undefined),
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setRenderTarget: vi.fn(),
        initRenderTarget: vi.fn(),
        hasFeature: vi.fn().mockReturnValue(false),
        render: vi.fn(),
        dispose: vi.fn(),
        _animation: { stop: vi.fn() },
        _nodes: { nodeFrame: { update: vi.fn() } },
        info: { autoReset: true, reset: vi.fn() },
        backend: {
          device: {
            lost: new Promise(() => {}),
          },
        },
      };
    }),
    NodeMaterial: vi.fn().mockImplementation(function () {
      return {
        fragmentNode: null as unknown,
        vertexNode: null as unknown,
        blending: 1,
        depthTest: true,
        depthWrite: true,
        dispose: vi.fn(() => {
          hooks.onMaterialDispose?.();
        }),
      };
    }),
    RenderTarget: vi.fn().mockImplementation(function (
      w = 1,
      h = 1,
      options: Record<string, unknown> = {},
    ) {
      const rt: MockRenderTarget = {
        width: w,
        height: h,
        options,
        texture: { isRenderTargetTexture: true, width: w, height: h },
        scissor: { set: vi.fn() },
        scissorTest: false,
        setSize: vi.fn(function (this: MockRenderTarget, nw: number, nh: number) {
          this.width = nw;
          this.height = nh;
        }),
        dispose: vi.fn(() => {
          hooks.onRenderTargetDispose?.();
        }),
      };
      hooks.onRenderTargetCreated?.(rt);
      return rt;
    }),
  };
}

/**
 * Shared `three/tsl` mock tracking tone-mapping, colorspace, and `textureLoad` arguments.
 */
export function createThreeTslMock() {
  return {
    uniform: vi.fn((val: unknown, type?: unknown) => {
      const u: Record<string, unknown> = { value: val, _raw: val, _type: type };
      u.setGroup = vi.fn(() => u);
      return u;
    }),
    sharedUniformGroup: vi.fn((name: string, order: number, updateType: unknown) => ({
      name,
      order,
      updateType,
    })),
    acesFilmicToneMapping: vi.fn((c: unknown, exposure?: unknown) => ({
      _op: 'acesFilmicToneMapping',
      color: c,
      exposure,
    })),
    workingToColorSpace: vi.fn((c: unknown, colorSpace?: unknown) => ({
      _op: 'workingToColorSpace',
      color: c,
      colorSpace,
    })),
    array: vi.fn((arr: unknown[]) => ({ element: vi.fn(() => arr[0]) })),
    vertexIndex: { isVertexIndex: true },
    uv: vi.fn(() => ({ isUv: true })),
    int: vi.fn((v: number) => v),
    float: vi.fn((v: number) => {
      const node: Record<string, unknown> = {
        value: v,
      };
      node.add = vi.fn(() => node);
      node.sub = vi.fn(() => node);
      node.div = vi.fn(() => node);
      return node;
    }),
    vec2: vi.fn((x: unknown, y: unknown) => ({ x, y })),
    vec4: vi.fn((x: unknown, y: unknown, z: unknown, w: unknown) => ({ x, y, z, w })),
    ivec2: vi.fn((v: unknown) => ({ _op: 'ivec2', value: v })),
    screenCoordinate: {
      isScreenCoordinate: true,
      x: { div: vi.fn(() => 0.5) },
      y: { div: vi.fn(() => 0.5) },
    },
    textureLoad: vi.fn((tex: unknown, coord?: unknown) => ({
      _op: 'textureLoad',
      value: tex,
      coord,
    })),
    select: vi.fn((c: unknown, a: unknown, b: unknown) => ({ c, a, b })),
    equal: vi.fn((a: unknown, b: unknown) => ({ a, b })),
    mix: vi.fn((a: unknown, b: unknown, w: unknown) => ({ a, b, w })),
    max: vi.fn((a: unknown, b: unknown) => ({ a, b })),
    wgslFn: vi.fn(() =>
      vi.fn(() => ({
        toVar: vi.fn(() => ({ isSampleVar: true })),
      })),
    ),
  };
}
