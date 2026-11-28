/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import { FRACTAL_DEFINITIONS, getFractalDefinition } from './catalog';
import { evalFractalDE64, getItersPerOctave, getMaxCpuIters } from './cpu/index';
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
      expect(decoded!.renderConfig?.lighting.keyIntensity).toBeCloseTo(1.2, 6);
      expect(decoded!.renderConfig?.flags.slicerInvert).toBe(true);
    }

    // Legacy V1 unversioned JSON and unknown fractal slugs must be silently dropped
    const legacyV1 = `#v=${Buffer.from(JSON.stringify({ f: 0, p: [0, 0, -4], d: 4 })).toString('base64url')}`;
    const unknownSlug = `#v=${Buffer.from(JSON.stringify({ v: 2, f: 'nonexistent-fractal', p: [0, 0, -4], d: 4 })).toString('base64url')}`;
    expect(decodeViewHash(legacyV1)).toBeNull();
    expect(decodeViewHash(unknownSlug)).toBeNull();
  });
});
