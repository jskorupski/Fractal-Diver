/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';
import {
  buildDebugViewSnapshot,
  buildDefaultViewState,
  isValidFractalType,
  mergeRenderConfig,
  sanitizeDebugViewUpdates,
} from './debugBridge';

describe('debugBridge helpers', () => {
  it('validates fractal IDs safely against prototype pollution keys', () => {
    expect(isValidFractalType(0)).toBe(true);
    expect(isValidFractalType(5)).toBe(true);
    expect(isValidFractalType(-1)).toBe(false);
    expect(isValidFractalType(99)).toBe(false);
    expect(isValidFractalType(1.5)).toBe(false);
    expect(isValidFractalType('constructor')).toBe(false);
    expect(isValidFractalType('__proto__')).toBe(false);
  });

  it('builds default view state with clamped RenderConfig and produces serializable snapshots', () => {
    const view = buildDefaultViewState('0');
    expect(view.renderConfig).toEqual(DEFAULT_RENDER_CONFIG);
    const snap = buildDebugViewSnapshot(view);
    expect(snap.position).toEqual(view.position);
    expect(snap.offset).toEqual([0, 0, 0]);
    expect(snap.rotation).toHaveLength(4);
    expect(snap.renderConfig).toEqual(DEFAULT_RENDER_CONFIG);
  });

  it('merges and clamps partial RenderConfig patches cleanly', () => {
    const merged = mergeRenderConfig(DEFAULT_RENDER_CONFIG, {
      lighting: { keyIntensity: 2.5 },
      atmosphere: { fogColor: '#ABCDEF', fogDensity: 999 },
      flags: { aoEnabled: false, slicerInvert: true },
    });
    expect(merged.lighting.keyIntensity).toBe(2.5);
    expect(merged.lighting.fillIntensity).toBe(DEFAULT_RENDER_CONFIG.lighting.fillIntensity);
    expect(merged.atmosphere.fogColor).toBe('#abcdef');
    expect(merged.atmosphere.fogDensity).toBe(2);
    expect(merged.flags.aoEnabled).toBe(false);
    expect(merged.flags.slicerInvert).toBe(true);
  });

  it('sanitizes invalid NaN/Infinity/out-of-bounds debug view updates and merges renderConfig', () => {
    const base = buildDefaultViewState('0');
    const sanitized = sanitizeDebugViewUpdates(0, base, {
      position: [Number.NaN, Number.POSITIVE_INFINITY, 0],
      focusDist: -5,
      zoom: 0,
      parameters: { param1: 9999, qualityOffset: 99, baseColor: 'invalid-color' },
      slicer: { axis: 99, offset: 500 },
      renderConfig: { material: { exposure: 2.1 }, flags: { fogEnabled: false } },
    });

    expect(sanitized.hasCamUpdate).toBe(false);
    expect(sanitized.parameters?.param1).toBe(24.0);
    expect(sanitized.parameters?.qualityOffset).toBe(8);
    expect(sanitized.parameters?.baseColor).toBe(base.parameters.baseColor);
    expect(sanitized.slicer?.offset).toBe(2);
    expect(sanitized.slicer?.axis).toBe(base.slicer.axis);
    expect(sanitized.renderConfig?.material.exposure).toBe(2.1);
    expect(sanitized.renderConfig?.flags.fogEnabled).toBe(false);
  });
});
