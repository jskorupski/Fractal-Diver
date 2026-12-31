/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import { FRACTAL_DEFINITIONS, getFractalDefinition } from './catalog';
import {
  evalFractalDE64,
  evalFractalDE64Scalars,
  getItersPerOctave,
  getMaxCpuIters,
  prepareFractalDE64,
} from './cpu/index';
import { FRACTAL_SHADER_MODULES } from '../shaders/fractals/index';
import { DEFAULT_RENDER_CONFIG, type RenderConfig } from '../renderConfig/types';
import { decodeViewHash, encodeViewHash } from '../utils/viewHistory';
import { legacyToCamera } from '../camera/state';
import * as THREE from 'three';

describe('Single-source FractalDefinition parity contract', () => {
  it('maintains 1:1 registry parity between FRACTAL_DEFINITIONS, shader modules, and CPU DE evaluators', () => {
    expect(FRACTAL_SHADER_MODULES).toHaveLength(FRACTAL_DEFINITIONS.length);

    for (let i = 0; i < FRACTAL_DEFINITIONS.length; i++) {
      const def = FRACTAL_DEFINITIONS[i];
      const mod = FRACTAL_SHADER_MODULES[i];

      expect(mod.id).toBe(def.id);
      expect(mod.slug).toBe(def.slug);
      expect(mod.def).toBe(def);
      expect(mod.usesTripleFloatOrigin).toBe(def.capabilities.deepZoomRegime === 'TF72');
      expect(mod.f32KernelWgsl).toContain('-> vec2<f32>');
      expect(mod.df64KernelWgsl).toContain('-> vec2<f32>');

      // Verify CPU DE + iteration slopes/caps resolve cleanly for every registered fractal
      const params = def.defaults.parameters;
      const slope = getItersPerOctave(def.id, params.param1);
      const maxCpuIters = getMaxCpuIters(def.id, params.param1);
      expect(Number.isFinite(slope) && slope > 0).toBe(true);
      expect(Number.isFinite(maxCpuIters) && maxCpuIters >= def.perfProfile.quality.defaultSettledIterations).toBe(true);

      const d = evalFractalDE64(
        def.id,
        [2.0, 0.25, -1.5],
        params,
        def.perfProfile.quality.defaultSettledIterations,
        def.defaults.slicer,
      );
      expect(Number.isFinite(d)).toBe(true);

      expect(getFractalDefinition(def.slug).id).toBe(def.id);
      expect(getFractalDefinition(def.key).id).toBe(def.id);
    }
  });

  it('round-trips every fractal slug and RenderConfig override through V2-only #v= URLs and drops legacy hashes', () => {
    const customConfig: RenderConfig = {
      ...DEFAULT_RENDER_CONFIG,
      lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 1.2 },
      flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: true },
    };

    for (const def of FRACTAL_DEFINITIONS) {
      const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(...def.defaults.rotationTuple));
      const cam = legacyToCamera({
        zoom: def.defaults.zoom * 3.5,
        offset: new THREE.Vector3(0.05, -0.02, 0.03),
        rotation: rot,
      });

      const hash = encodeViewHash(def.id, {
        position: cam.position,
        focusDist: cam.focusDist,
        rotation: [rot.x, rot.y, rot.z, rot.w],
        parameters: {
          qualityOffset: 1,
          ...def.defaults.parameters,
        },
        slicer: def.defaults.slicer,
        renderConfig: customConfig,
      });

      const decoded = decodeViewHash(hash);
      expect(decoded, `Failed to decode V2 hash for ${def.slug}`).not.toBeNull();
      expect(decoded!.fractalType).toBe(def.id);
      expect(decoded!.fractalSlug).toBe(def.slug);
      expect(decoded!.view.focusDist).toBeCloseTo(cam.focusDist, 6);
      expect(decoded!.view.position[0]).toBeCloseTo(cam.position[0], 6);
      expect(decoded!.view.position[1]).toBeCloseTo(cam.position[1], 6);
      expect(decoded!.view.position[2]).toBeCloseTo(cam.position[2], 6);
      expect(decoded!.view.rotation.x).toBeCloseTo(rot.x, 5);
      expect(decoded!.view.rotation.y).toBeCloseTo(rot.y, 5);
      expect(decoded!.view.rotation.z).toBeCloseTo(rot.z, 5);
      expect(decoded!.view.rotation.w).toBeCloseTo(rot.w, 5);
      expect(decoded!.view.parameters.qualityOffset).toBe(1);
      expect(decoded!.view.parameters.param1).toBeCloseTo(def.defaults.parameters.param1, 6);
      expect(decoded!.view.parameters.param2).toBeCloseTo(def.defaults.parameters.param2, 6);
      expect(decoded!.view.parameters.param3).toBeCloseTo(def.defaults.parameters.param3, 6);
      expect(decoded!.view.parameters.baseColor).toBe(def.defaults.parameters.baseColor);
      expect(decoded!.view.parameters.accentColor).toBe(def.defaults.parameters.accentColor);
      expect(decoded!.view.slicer.enabled).toBe(def.defaults.slicer.enabled);
      expect(decoded!.view.slicer.axis).toBe(def.defaults.slicer.axis);
      expect(decoded!.view.slicer.offset).toBeCloseTo(def.defaults.slicer.offset, 6);
      expect(decoded!.renderConfig?.lighting.keyIntensity).toBeCloseTo(1.2, 6);
      expect(decoded!.renderConfig?.flags.slicerInvert).toBe(true);
    }

    // Legacy V1 unversioned JSON and unknown fractal slugs must be silently dropped
    const legacyV1 = `#v=${Buffer.from(JSON.stringify({ f: 0, p: [0, 0, -4], d: 4 })).toString('base64url')}`;
    const unknownSlug = `#v=${Buffer.from(JSON.stringify({ v: 2, f: 'nonexistent-fractal', p: [0, 0, -4], d: 4 })).toString('base64url')}`;
    expect(decodeViewHash(legacyV1)).toBeNull();
    expect(decodeViewHash(unknownSlug)).toBeNull();
  });

  it('keeps evalFractalDE64 and prepareFractalDE64 bit-exact across all param extremes, slicer axes 0..3, and slicerInvert', () => {
    const viewPlane = {
      origin: [0, 0, -3.5] as [number, number, number],
      forward: [0, 0, 1] as [number, number, number],
      depth: 5.0,
    };
    const pt: [number, number, number] = [0.42, -0.31, 0.27];

    for (const def of FRACTAL_DEFINITIONS) {
      const [s1, s2, s3] = def.paramSpecs;
      const paramCorners = [
        { param1: s1.min, param2: s2.min, param3: s3.min },
        { param1: s1.max, param2: s2.max, param3: s3.max },
        { param1: s1.min, param2: s2.max, param3: s3.min },
        { param1: s1.max, param2: s2.min, param3: s3.max },
      ];
      const iter = def.perfProfile.quality.defaultSettledIterations;

      for (const params of paramCorners) {
        for (const axis of [0, 1, 2, 3]) {
          for (const invert of [false, true]) {
            const slicer = {
              enabled: true,
              offset: 0.0,
              axis,
              invert,
              ...(axis === 3 ? { viewPlane } : {}),
            };
            const dDirect = evalFractalDE64(def.id, pt, params, iter, slicer);
            const prep = prepareFractalDE64(def.id, params, slicer);
            const dPrepared = prep.eval(pt[0], pt[1], pt[2], iter);
            expect(Number.isFinite(dDirect)).toBe(true);
            expect(dPrepared).toBe(dDirect);
          }
        }
      }
    }
  });

  it('matches aligned catalog boundRadius, Apollonian 1e-6 twist/shift threshold, Menger 1e17/36 caps, and finite param sanitization', () => {
    // 1. Catalog boundRadius contains extreme low-power Mandelbulb (r=2.25) and scale=1.65 Mandelbox (r=13.60)
    const bulbDef = getFractalDefinition(0);
    const mboxDef = getFractalDefinition(4);
    expect(bulbDef.capabilities.boundRadius).toBe(2.6);
    expect(mboxDef.capabilities.boundRadius).toBe(15.0);
    const bulbExtreme = evalFractalDE64(
      0,
      [-0.328 * 2.25, -0.474 * 2.25, -0.817 * 2.25],
      { param1: 1.5, param2: -3.14, param3: 0.0 },
      bulbDef.perfProfile.quality.defaultSettledIterations,
    );
    expect(bulbExtreme).toBeLessThanOrEqual(0.05);
    expect(2.25).toBeLessThan(bulbDef.capabilities.boundRadius);
    const mboxExtreme = evalFractalDE64(
      4,
      [-0.599 * 13.6, 0.584 * 13.6, 0.547 * 13.6],
      { param1: 1.65, param2: 0.01, param3: 0.5 },
      mboxDef.perfProfile.quality.defaultSettledIterations,
    );
    expect(mboxExtreme).toBeLessThanOrEqual(0.05);
    expect(13.6).toBeLessThan(mboxDef.capabilities.boundRadius);

    // 2. Apollonian CPU hasTwist/hasShift threshold (1e-6) matches WGSL period-2 behavior
    const ptApol: [number, number, number] = [1.0, 0.0, -1.0];
    const dZero = evalFractalDE64(5, ptApol, { param1: 1.0, param2: 0.0, param3: 0.0 }, 14);
    const dSub = evalFractalDE64(5, ptApol, { param1: 1.0, param2: 5e-7, param3: 5e-7 }, 14);
    const dAt = evalFractalDE64(5, ptApol, { param1: 1.0, param2: 1e-6, param3: 0.0 }, 14);
    const dAbove = evalFractalDE64(5, ptApol, { param1: 1.0, param2: 2e-6, param3: 0.0 }, 14);
    expect(dSub).toBe(dZero);
    expect(dAt).toBe(dZero);
    expect(dAbove).toBeGreaterThan(1e-6);

    // 3. Menger CPU max iter cap (36) and scale=8 break threshold (s > 1e17) match WGSL TF72
    expect(getMaxCpuIters(1, 3.48)).toBe(36);
    expect(getMaxCpuIters(1, 8.0)).toBe(36);
    const mengerScale8 = evalFractalDE64(1, [0, 0, 0], { param1: 8.0, param2: 1.45, param3: 0.5 }, 20);
    // 8^17 = 2.25e15 (< 1e17), so CPU continues to 8^19 = 1.44e17 rather than stopping early at 1e15 (~-2.46e-15)
    expect(Math.abs(mengerScale8)).toBeLessThan(1e-16);

    // 4. Non-finite parameter and slicerOffset sanitization across all 3 CPU DE entrypoints
    for (const def of FRACTAL_DEFINITIONS) {
      const badParams = { param1: Number.NaN, param2: Infinity, param3: -Infinity };
      const dDef = evalFractalDE64(def.id, [0.5, 0.2, 0.3], def.defaults.parameters, 14, {
        enabled: true,
        offset: 0,
        axis: 2,
      });
      const dEval = evalFractalDE64(def.id, [0.5, 0.2, 0.3], badParams, 14, {
        enabled: true,
        offset: Number.NaN,
        axis: 2,
      });
      const dPrep = prepareFractalDE64(def.id, badParams, {
        enabled: true,
        offset: Infinity,
        axis: 2,
      }).eval(0.5, 0.2, 0.3, 14);
      const dScalar = evalFractalDE64Scalars(
        def.id,
        0.5,
        0.2,
        0.3,
        Number.NaN,
        Infinity,
        -Infinity,
        14,
        true,
        -Infinity,
        2,
      );
      expect(Number.isFinite(dEval)).toBe(true);
      expect(dEval).toBe(dDef);
      expect(dPrep).toBe(dDef);
      expect(dScalar).toBe(dDef);
    }
  });
});
