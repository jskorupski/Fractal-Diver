/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import {
  type CameraUpdateInput,
  type Vec3Tuple,
  cameraToLegacy,
  legacyToCamera,
} from './cpuFractalDE';
import { FRACTAL_CONFIGS, clampFractalParams } from '../constants/fractals';
import {
  DEFAULT_RENDER_CONFIG,
  type RenderConfig,
  type RenderConfigInput,
  clampRenderConfig,
} from '../renderConfig/types';

export interface FractalViewDebugUpdate {
  fractalType?: number;
  position?: [number, number, number];
  focusDist?: number;
  zoom?: number;
  offset?: [number, number, number];
  rotation?: [number, number, number, number];
  rotationEuler?: [number, number, number];
  parameters?: Partial<{
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor: string;
    accentColor: string;
  }>;
  slicer?: Partial<{
    enabled: boolean;
    offset: number;
    axis: number;
  }>;
  renderConfig?: RenderConfigInput;
}

export interface FractalPanelsDebugUpdate {
  paramsEnabled?: boolean;
  slicerExpanded?: boolean;
  debugExpanded?: boolean;
}

export interface FractalViewSnapshot {
  position: [number, number, number];
  focusDist: number;
  zoom: number;
  offset: [number, number, number];
  rotation: [number, number, number, number];
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicer: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
  renderConfig?: RenderConfig;
}

export interface FractalDiverDebugBridge {
  getState: () => {
    fractalType: number;
    isSettledQualityLocked: boolean;
    settleTime: number;
    renderCount: number;
    fps: number;
    dpr: number;
    viewportSize: { width: number; height: number };
    panels: {
      paramsEnabled: boolean;
      slicerExpanded: boolean;
      debugExpanded: boolean;
    };
    renderConfig?: RenderConfig | null;
    view: FractalViewSnapshot | null;
  };
  setFractalType: (type: number) => void;
  setView: (updates: FractalViewDebugUpdate) => void;
  setPanels: (panels: FractalPanelsDebugUpdate) => void;
  resetView: (type?: number) => void;
  getRenderConfig?: () => RenderConfig | null;
  setRenderConfig?: (updates: RenderConfigInput) => void;
}

declare global {
  interface Window {
    __FRACTAL_DIVER_DEBUG__?: FractalDiverDebugBridge;
  }
}

export interface FractalViewState {
  position: Vec3Tuple;
  focusDist: number;
  zoom: number;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicer: {
    enabled: boolean;
    offset: number;
    axis: number;
  };
  renderConfig: RenderConfig;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isFiniteTuple(v: unknown, n: number): v is number[] {
  return Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const clampVec3 = (v: number[]): [number, number, number] => [
  Math.max(-1e5, Math.min(1e5, v[0])),
  Math.max(-1e5, Math.min(1e5, v[1])),
  Math.max(-1e5, Math.min(1e5, v[2])),
];

/** Validates that a candidate fractal ID is an integer key present in `FRACTAL_CONFIGS`. */
export function isValidFractalType(type: unknown): type is number {
  return (
    typeof type === 'number' &&
    Number.isInteger(type) &&
    Object.prototype.hasOwnProperty.call(FRACTAL_CONFIGS, String(type))
  );
}

/** Builds a fresh default `FractalViewState` for a registered fractal config key. */
export function buildDefaultViewState(configKey: string): FractalViewState {
  const config = FRACTAL_CONFIGS[configKey];
  const rot = new THREE.Quaternion().setFromEuler(config.rotation);
  const cam = legacyToCamera({
    zoom: config.zoom,
    offset: new THREE.Vector3(...config.offset),
    rotation: rot,
  });
  const legacy = cameraToLegacy(cam);
  return {
    position: cam.position,
    focusDist: cam.focusDist,
    zoom: legacy.zoom,
    offset: legacy.offset,
    rotation: legacy.rotation,
    parameters: { qualityOffset: 0, ...config.parameters },
    slicer: { ...config.slicer },
    renderConfig: clampRenderConfig(DEFAULT_RENDER_CONFIG),
  };
}

/** Deep-merges a partial `RenderConfigInput` patch onto `base` and clamps all fields cleanly. */
export function mergeRenderConfig(base: RenderConfig, patch?: RenderConfigInput | unknown): RenderConfig {
  if (!isPlainRecord(patch)) return base;
  const lighting = isPlainRecord(patch.lighting) ? { ...base.lighting, ...patch.lighting } : base.lighting;
  const material = isPlainRecord(patch.material) ? { ...base.material, ...patch.material } : base.material;
  const atmosphere = isPlainRecord(patch.atmosphere)
    ? { ...base.atmosphere, ...patch.atmosphere }
    : base.atmosphere;
  const flags = isPlainRecord(patch.flags) ? { ...base.flags, ...patch.flags } : base.flags;
  return clampRenderConfig({ lighting, material, atmosphere, flags });
}

/**
 * Sanitizes untrusted `window.__FRACTAL_DIVER_DEBUG__.setView` payloads into bounded
 * camera, parameter, slicer, and `RenderConfig` patches.
 */
export function sanitizeDebugViewUpdates(
  targetType: number,
  current: FractalViewState,
  updates: FractalViewDebugUpdate,
): {
  cameraPatch: CameraUpdateInput;
  hasCamUpdate: boolean;
  parameters?: FractalViewState['parameters'];
  slicer?: FractalViewState['slicer'];
  renderConfig?: RenderConfig;
} {
  const cameraPatch: CameraUpdateInput = {};
  if (isFiniteTuple(updates.position, 3)) cameraPatch.position = clampVec3(updates.position);
  if (typeof updates.focusDist === 'number' && Number.isFinite(updates.focusDist) && updates.focusDist > 0) {
    cameraPatch.focusDist = updates.focusDist;
  }
  if (typeof updates.zoom === 'number' && Number.isFinite(updates.zoom) && updates.zoom > 0) {
    cameraPatch.zoom = updates.zoom;
  }
  if (isFiniteTuple(updates.offset, 3)) cameraPatch.offset = clampVec3(updates.offset);
  if (isFiniteTuple(updates.rotation, 4) && Math.hypot(...updates.rotation) > 1e-12) {
    cameraPatch.rotation = updates.rotation as [number, number, number, number];
  }
  if (isFiniteTuple(updates.rotationEuler, 3)) {
    cameraPatch.rotationEuler = updates.rotationEuler as [number, number, number];
  }

  const hasCamUpdate = Object.keys(cameraPatch).length > 0;

  let parameters: FractalViewState['parameters'] | undefined;
  if (updates.parameters && typeof updates.parameters === 'object') {
    const p = updates.parameters;
    const clamped = clampFractalParams(targetType, {
      param1: p.param1 !== undefined ? p.param1 : current.parameters.param1,
      param2: p.param2 !== undefined ? p.param2 : current.parameters.param2,
      param3: p.param3 !== undefined ? p.param3 : current.parameters.param3,
    });
    const nextQuality =
      typeof p.qualityOffset === 'number' && Number.isFinite(p.qualityOffset)
        ? Math.max(-8, Math.min(8, p.qualityOffset))
        : current.parameters.qualityOffset;
    parameters = {
      ...current.parameters,
      qualityOffset: nextQuality,
      param1: clamped.param1,
      param2: clamped.param2,
      param3: clamped.param3,
      ...(typeof p.baseColor === 'string' && HEX_COLOR_RE.test(p.baseColor)
        ? { baseColor: p.baseColor }
        : {}),
      ...(typeof p.accentColor === 'string' && HEX_COLOR_RE.test(p.accentColor)
        ? { accentColor: p.accentColor }
        : {}),
    };
  }

  let slicer: FractalViewState['slicer'] | undefined;
  if (updates.slicer && typeof updates.slicer === 'object') {
    const s = updates.slicer;
    slicer = {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : current.slicer.enabled,
      axis:
        s.axis === 0 || s.axis === 1 || s.axis === 2 || s.axis === 3
          ? s.axis
          : current.slicer.axis,
      offset:
        typeof s.offset === 'number' && Number.isFinite(s.offset)
          ? Math.max(-2, Math.min(2, s.offset))
          : current.slicer.offset,
    };
  }

  let renderConfig: RenderConfig | undefined;
  if (isPlainRecord(updates.renderConfig)) {
    renderConfig = mergeRenderConfig(current.renderConfig, updates.renderConfig);
  }

  return { cameraPatch, hasCamUpdate, parameters, slicer, renderConfig };
}

/** Clones a `FractalViewState` into a serializable debug-bridge snapshot. */
export function buildDebugViewSnapshot(activeView: FractalViewState): FractalViewSnapshot {
  return {
    position: [...activeView.position] as [number, number, number],
    focusDist: activeView.focusDist,
    zoom: activeView.zoom,
    offset: activeView.offset.toArray() as [number, number, number],
    rotation: activeView.rotation.toArray() as [number, number, number, number],
    parameters: { ...activeView.parameters },
    slicer: { ...activeView.slicer },
    renderConfig: clampRenderConfig(activeView.renderConfig),
  };
}
