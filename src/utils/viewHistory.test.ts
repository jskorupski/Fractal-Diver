/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { MAX_FOCUS_DIST, MIN_FOCUS_DIST } from '../camera/state';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { DEFAULT_RENDER_CONFIG, clampRenderConfig } from '../renderConfig/types';
import {
  MAX_WAYPOINTS,
  cameraNeedsGlide,
  createWaypoint,
  decodeViewHash,
  encodeViewHash,
  formatScaleReadout,
  isWaypointDistinct,
  pushWaypoint,
} from './viewHistory';

const makeHash = (raw: string) => {
  const b64 = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `#v=${b64}`;
};

describe('viewHistory (V2 schema)', () => {
  it('formats Powers-of-Ten magnification labels without cosmic scale analogies across 1e-4x to 1e13x', () => {
    const deepOut = formatScaleReadout(MAX_FOCUS_DIST);
    expect(deepOut.zoomLabel).toBe('1.0 × 10⁻⁴×');
    expect(deepOut.mantissa).toBe('1.0');
    expect(deepOut.exponent).toBe(-4);
    expect('scaleLabel' in deepOut).toBe(false);

    const hall = formatScaleReadout(5.0 / 0.15);
    expect(hall.zoomLabel).toBe('0.15×');
    expect(hall.mantissa).toBeUndefined();
    expect(hall.exponent).toBeUndefined();

    const bulb = formatScaleReadout(5.0 / 1.2);
    expect(bulb.zoomLabel).toBe('1.2×');
    expect(bulb.mantissa).toBeUndefined();
    expect(bulb.exponent).toBeUndefined();

    const cell = formatScaleReadout(5.0 / 15000);
    expect(cell.zoomLabel).toBe('1.5 × 10⁴×');
    expect(cell.mantissa).toBe('1.5');
    expect(cell.exponent).toBe(4);

    const boundaryMantissa = formatScaleReadout(5.0 / 999500);
    expect(boundaryMantissa.zoomLabel).toBe('1.0 × 10⁶×');
    expect(boundaryMantissa.mantissa).toBe('1.0');
    expect(boundaryMantissa.exponent).toBe(6);

    const nucleus = formatScaleReadout(MIN_FOCUS_DIST);
    expect(nucleus.zoomLabel).toBe('1.0 × 10¹³×');
    expect(nucleus.mantissa).toBe('1.0');
    expect(nucleus.exponent).toBe(13);
    expect(nucleus.progress).toBeCloseTo(1.0, 6);
  });

  it('deduplicates tiny micro-jitters, detects renderConfig/dynamic param diffs, caps at MAX_WAYPOINTS, and detects glide need', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    const baseRot = new THREE.Quaternion();
    const wp1 = createWaypoint(0, {
      position: [0, 0, -4.166666666666667],
      focusDist: 4.166666666666667,
      rotation: baseRot,
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { ...cfg.slicer },
    });

    // Near-identical jitter -> ignored
    const jitter = createWaypoint(0, {
      position: [0.001, -0.001, -4.166],
      focusDist: 4.16,
      rotation: baseRot,
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { ...cfg.slicer },
    });
    expect(isWaypointDistinct(wp1, jitter)).toBe(false);
    expect(cameraNeedsGlide(wp1, wp1)).toBe(false);
    expect(cameraNeedsGlide(wp1, jitter)).toBe(true);

    // Non-finite camera inputs never trigger a glide transition
    expect(cameraNeedsGlide(wp1, { ...wp1, position: [Number.NaN, 0, 0] })).toBe(false);
    expect(cameraNeedsGlide(wp1, { ...wp1, focusDist: Number.NaN })).toBe(false);
    expect(cameraNeedsGlide(wp1, { ...wp1, focusDist: Number.POSITIVE_INFINITY })).toBe(false);
    expect(
      cameraNeedsGlide(
        { ...wp1, position: [Number.POSITIVE_INFINITY, 0, 0] },
        { ...wp1, position: [Number.POSITIVE_INFINITY, 0, 0] },
      ),
    ).toBe(false);

    // 1-ULP float64 noise at 1e13x matches CameraSmoother's posUlpFloor (no spurious glide)
    const deepA = { position: [1.0, 0, 0] as [number, number, number], focusDist: 5e-13, rotation: baseRot };
    const deepUlp = { position: [1.0 + Number.EPSILON, 0, 0] as [number, number, number], focusDist: 5e-13, rotation: baseRot };
    const deepMove = { position: [1.0 + 1e-13, 0, 0] as [number, number, number], focusDist: 5e-13, rotation: baseRot };
    expect(cameraNeedsGlide(deepA, deepUlp)).toBe(false);
    expect(cameraNeedsGlide(deepA, deepMove)).toBe(true);

    // RenderConfig diff makes waypoints distinct
    const wpWithRc = createWaypoint(0, {
      position: [0, 0, -4.166666666666667],
      focusDist: 4.166666666666667,
      rotation: baseRot,
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { ...cfg.slicer },
      renderConfig: clampRenderConfig({
        material: { exposure: 2.2 },
        flags: { aoEnabled: false },
      }),
    });
    expect(isWaypointDistinct(wp1, wpWithRc)).toBe(true);
    expect(isWaypointDistinct(wpWithRc, wpWithRc)).toBe(false);

    let stack = pushWaypoint([], wp1);
    stack = pushWaypoint(stack, jitter);
    expect(stack.length).toBe(1);

    // Push 30 distinct zoom steps -> bounded at MAX_WAYPOINTS (24), keeping newest
    let d = 4.0;
    for (let i = 0; i < 30; i++) {
      d *= 0.5;
      stack = pushWaypoint(
        stack,
        createWaypoint(0, {
          position: [0, 0, -d],
          focusDist: d,
          rotation: baseRot,
          parameters: { qualityOffset: 0, ...cfg.parameters },
          slicer: { ...cfg.slicer },
        }),
      );
    }
    expect(stack.length).toBe(MAX_WAYPOINTS);
    expect(stack[stack.length - 1].focusDist).toBe(d);
  });

  it('round-trips V2 float64 deep-zoom state and sparse RenderConfig overrides up to 1e13x cleanly', () => {
    const cfg = FRACTAL_CONFIGS['4'];
    const deepPos: [number, number, number] = [
      0.5123456789012345,
      -0.2987654321098765,
      -3.9623925440362546,
    ];
    const customRc = clampRenderConfig({
      lighting: { keyIntensity: 1.4, rimStrength: 0.45 },
      material: { exposure: 1.9, paletteMode: 2 },
      atmosphere: { fogDensity: 0.6, fogColor: '#102030' },
      flags: { fogEnabled: false, slicerInvert: true },
    });
    const hash = encodeViewHash(4, {
      position: deepPos,
      focusDist: MIN_FOCUS_DIST,
      rotation: [0.1, 0.2, 0.3, 0.9],
      parameters: { qualityOffset: 0, ...cfg.parameters, baseColor: '#12ab34' },
      slicer: { enabled: true, axis: 1, offset: -0.45 },
      renderConfig: customRc,
    });
    expect(hash.startsWith('#v=')).toBe(true);
    expect(hash.length).toBeLessThan(700);

    const decoded = decodeViewHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.fractalType).toBe(4);
    expect(decoded!.fractalSlug).toBe('mandelbox');
    expect(decoded!.view.position).toEqual(deepPos);
    expect(decoded!.view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(decoded!.view.zoom).toBeCloseTo(1e13, -1);
    expect(decoded!.view.parameters.baseColor).toBe('#12ab34');
    expect(decoded!.view.slicer).toEqual({ enabled: true, axis: 1, offset: -0.45 });
    expect(decoded!.renderConfig).toEqual(customRc);
    expect(decoded!.view.renderConfig).toEqual(customRc);

    // Default RenderConfig is omitted cleanly from the V2 payload
    const defaultRcHash = encodeViewHash(0, {
      position: [0, 0, -4.166666666666667],
      focusDist: 4.166666666666667,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, ...FRACTAL_CONFIGS['0'].parameters },
      slicer: { ...FRACTAL_CONFIGS['0'].slicer },
      renderConfig: DEFAULT_RENDER_CONFIG,
    });
    const rawPayload = JSON.parse(
      atob(defaultRcHash.slice(3).replace(/-/g, '+').replace(/_/g, '/')),
    );
    expect(rawPayload.v).toBe(2);
    expect(rawPayload.f).toBe('mandelbulb');
    expect(rawPayload.q).toBeUndefined();
    expect(rawPayload.params).toBeUndefined();
    expect(rawPayload.s).toBeUndefined();
    expect(rawPayload.r).toBeUndefined();
    expect(decodeViewHash(defaultRcHash)?.renderConfig).toBeUndefined();
  });

  it('silently drops unversioned, v1, legacy numeric-f, and malformed/prototype-polluted hashes', () => {
    expect(decodeViewHash('')).toBeNull();
    expect(decodeViewHash('#other=1')).toBeNull();
    expect(decodeViewHash('#v=%%%')).toBeNull();
    expect(decodeViewHash(`#v=${'a'.repeat(2100)}`)).toBeNull();

    // Unversioned / V1 / wrong-version payloads -> silently return null
    expect(decodeViewHash(makeHash('{"f":0,"p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":1,"f":"mandelbulb","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":"2","f":"mandelbulb","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":3,"f":"mandelbulb","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":0,"p":[0,0,-4],"d":4}'))).toBeNull();

    // Prototype key attacks ("constructor", "__proto__") & unknown slug
    expect(decodeViewHash(makeHash('{"v":2,"f":"constructor","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"__proto__","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"unknown-fractal","p":[0,0,-4],"d":4}'))).toBeNull();

    // Array / primitive / NaN / Infinity / 1e300 overflow
    expect(decodeViewHash(makeHash('[1,2,3]'))).toBeNull();
    expect(decodeViewHash(makeHash('42'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"mandelbulb","p":[0,0],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"mandelbulb","p":[0,0,null],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"mandelbulb","p":[1e300,0,0],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"v":2,"f":"mandelbulb","p":[0,0,-4],"d":-5}'))).toBeNull();
  });

  it('safely clamps out-of-bounds V2 optional fields and rejects prototype pollution inside params/r', () => {
    const partialBad = decodeViewHash(
      makeHash(
        '{"v":2,"f":"mandelbulb","p":[0,0,-4],"d":1e-20,"q":[0,0,0,0],"params":{"param1":"bad","param2":null,"param3":99},"r":{"qOff":999,"baseColor":"red","accentColor":123,"material":{"exposure":99}},"s":[1,9,99]}',
      ),
    );
    expect(partialBad).not.toBeNull();
    expect(partialBad!.fractalSlug).toBe('mandelbulb');
    expect(partialBad!.view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(partialBad!.view.rotation.length()).toBeCloseTo(1.0, 12);
    expect(partialBad!.view.parameters.param1).toBe(FRACTAL_CONFIGS['0'].parameters.param1);
    expect(partialBad!.view.parameters.param2).toBe(FRACTAL_CONFIGS['0'].parameters.param2);
    expect(partialBad!.view.parameters.param3).toBe(1.0);
    expect(partialBad!.view.parameters.qualityOffset).toBe(8);
    expect(partialBad!.view.parameters.baseColor).toBe(FRACTAL_CONFIGS['0'].parameters.baseColor);
    expect(partialBad!.view.parameters.accentColor).toBe(FRACTAL_CONFIGS['0'].parameters.accentColor);
    expect(partialBad!.view.slicer.axis).toBe(FRACTAL_CONFIGS['0'].slicer.axis);
    expect(partialBad!.view.slicer.offset).toBe(2);
    expect(partialBad!.renderConfig?.material.exposure).toBe(4);

    // Clamp MAX_FOCUS_DIST on huge d and normalize -0 values
    const farView = decodeViewHash(
      makeHash(
        JSON.stringify({
          v: 2,
          f: '0',
          p: [-0, 0, -100],
          d: 9999999,
          params: { param1: 999, param2: -99, param3: 99 },
          s: [1, -0, -9],
        }),
      ),
    )!;
    expect(farView).not.toBeNull();
    expect(farView.fractalType).toBe(0);
    expect(Object.is(farView.view.position[0], -0)).toBe(false);
    expect(farView.view.focusDist).toBe(MAX_FOCUS_DIST);
    expect(farView.view.parameters.param1).toBe(24);
    expect(farView.view.parameters.param2).toBe(-3.14);
    expect(farView.view.parameters.param3).toBe(1);
    expect(farView.view.slicer.offset).toBe(-2);
    expect(Object.is(farView.view.slicer.axis, -0)).toBe(false);

    // Prototype pollution payloads in params / r do not leak onto Object.prototype or decoded objects
    const polluted = decodeViewHash(
      makeHash('{"v":2,"f":"julia","p":[0,0,-2],"d":2,"params":{"__proto__":{"polluted":true}},"r":{"__proto__":{"polluted":true}}}'),
    );
    expect(polluted).not.toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('handles non-finite scale readouts, missing qualityOffset, duplicate waypoints, rotation glides, and View Peel', () => {
    const fallback = formatScaleReadout(Number.NaN);
    expect(fallback.zoomLabel).toBe('1.0×');
    expect(formatScaleReadout(-3).zoomLabel).toBe('1.0×');

    const cfg = FRACTAL_CONFIGS['2'];
    const q1 = new THREE.Quaternion();
    const q2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.15);
    const wpA = createWaypoint(2, {
      position: [0, 0, -4.16],
      focusDist: 4.16,
      rotation: q1,
      parameters: {
        param1: cfg.parameters.param1,
        param2: cfg.parameters.param2,
        param3: cfg.parameters.param3,
      } as any,
      slicer: { ...cfg.slicer },
    });
    expect(wpA.parameters.qualityOffset).toBe(0);

    const wpRot = createWaypoint(2, {
      position: [0, 0, -4.16],
      focusDist: 4.16,
      rotation: q2,
      parameters: { qualityOffset: 1, ...cfg.parameters },
      slicer: { ...cfg.slicer },
    });
    expect(cameraNeedsGlide(wpA, wpRot)).toBe(true);
    expect(isWaypointDistinct(wpA, wpRot)).toBe(true);

    const stack = pushWaypoint([], wpA);
    expect(pushWaypoint(stack, wpA)).toBe(stack);

    // Round-trips camera-aligned View Peel (`axis: 3`) in `#v=` V2 share links
    const peelHash = encodeViewHash(0, {
      position: [0, 0, -4.16],
      focusDist: 4.16,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, ...FRACTAL_CONFIGS['0'].parameters },
      slicer: { enabled: true, axis: 3, offset: 0.35 },
    });
    const peelDecoded = decodeViewHash(peelHash)!;
    expect(peelDecoded.view.slicer).toEqual({ enabled: true, axis: 3, offset: 0.35 });
  });

  it('round-trips non-default parameters, qualityOffset, custom colors, rotation, and flipped slicer across all 6 fractals', () => {
    const cases: Array<{
      fractalType: number;
      position: [number, number, number];
      focusDist: number;
      rotation: [number, number, number, number];
      parameters: {
        qualityOffset: number;
        param1: number;
        param2: number;
        param3: number;
        baseColor: string;
        accentColor: string;
      };
      slicer: { enabled: boolean; axis: number; offset: number };
    }> = [
      {
        fractalType: 0,
        position: [0.18, -0.22, -2.4],
        focusDist: 1.25,
        rotation: [0.15, -0.35, 0.25, 0.8899438],
        parameters: {
          qualityOffset: 2,
          param1: 11.5,
          param2: 0.75,
          param3: -0.45,
          baseColor: '#112233',
          accentColor: '#ffaa00',
        },
        slicer: { enabled: true, axis: 0, offset: -0.65 },
      },
      {
        fractalType: 1,
        position: [-0.85, 0.42, -1.75],
        focusDist: 0.75,
        rotation: [-0.2, 0.4, 0.1, 0.8888194],
        parameters: {
          qualityOffset: -2,
          param1: 4.25,
          param2: 0.65,
          param3: -0.2,
          baseColor: '#224466',
          accentColor: '#88ccff',
        },
        slicer: { enabled: true, axis: 1, offset: 0.85 },
      },
      {
        fractalType: 2,
        position: [0.35, -0.15, -1.9],
        focusDist: 1.1,
        rotation: [0.3, 0.2, -0.1, 0.9273618],
        parameters: {
          qualityOffset: 3,
          param1: -0.15,
          param2: -0.35,
          param3: 0.25,
          baseColor: '#aa55ff',
          accentColor: '#0f172a',
        },
        // Julia defaults slicer.enabled = true -> explicitly flip to non-default false
        slicer: { enabled: false, axis: 0, offset: 1.15 },
      },
      {
        fractalType: 3,
        position: [-0.45, 0.65, -2.15],
        focusDist: 0.9,
        rotation: [-0.25, -0.15, 0.35, 0.8902247],
        parameters: {
          qualityOffset: -1,
          param1: 1.9,
          param2: 0.45,
          param3: 1.15,
          baseColor: '#14b8a6',
          accentColor: '#042f2e',
        },
        slicer: { enabled: true, axis: 2, offset: -1.25 },
      },
      {
        fractalType: 4,
        position: [0.62, -0.48, -3.1],
        focusDist: 0.25,
        rotation: [0.1, 0.5, -0.2, 0.83666],
        parameters: {
          qualityOffset: 4,
          param1: 2.45,
          param2: 0.25,
          param3: 1.2,
          baseColor: '#11ccaa',
          accentColor: '#ff4488',
        },
        slicer: { enabled: true, axis: 1, offset: -0.35 },
      },
      {
        fractalType: 5,
        position: [0.22, 0.33, -1.44],
        focusDist: 0.6,
        rotation: [-0.15, 0.35, -0.25, 0.8899438],
        parameters: {
          qualityOffset: -3,
          param1: 1.45,
          param2: 0.15,
          param3: -0.25,
          baseColor: '#f59e0b',
          accentColor: '#451a03',
        },
        // Apollonian defaults slicer.enabled = true -> explicitly flip to non-default false
        slicer: { enabled: false, axis: 1, offset: 0.55 },
      },
    ];

    for (const c of cases) {
      const hash = encodeViewHash(c.fractalType, {
        position: c.position,
        focusDist: c.focusDist,
        rotation: c.rotation,
        parameters: c.parameters,
        slicer: c.slicer,
      });
      const decoded = decodeViewHash(hash);
      expect(decoded).not.toBeNull();
      expect(decoded!.fractalType).toBe(c.fractalType);
      expect(decoded!.view.position[0]).toBeCloseTo(c.position[0], 12);
      expect(decoded!.view.position[1]).toBeCloseTo(c.position[1], 12);
      expect(decoded!.view.position[2]).toBeCloseTo(c.position[2], 12);
      expect(decoded!.view.focusDist).toBeCloseTo(c.focusDist, 12);

      const qLen = Math.hypot(...c.rotation);
      const dot = Math.abs(
        decoded!.view.rotation.x * (c.rotation[0] / qLen) +
          decoded!.view.rotation.y * (c.rotation[1] / qLen) +
          decoded!.view.rotation.z * (c.rotation[2] / qLen) +
          decoded!.view.rotation.w * (c.rotation[3] / qLen),
      );
      expect(dot).toBeGreaterThan(0.9999999);
      expect(decoded!.view.parameters).toEqual(c.parameters);
      expect(decoded!.view.slicer).toEqual(c.slicer);
    }
  });

  it('sanitizes invalid slicer axis and out-of-range/NaN slicer offset inside encodeViewHash', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    const hash = encodeViewHash(0, {
      position: [0, 0, -4.16],
      focusDist: 4.16,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { enabled: true, axis: 99, offset: Number.NaN },
    });
    const b64 = hash.slice(3).replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '==='.slice((b64.length + 3) % 4);
    const raw = JSON.parse(atob(padded));
    expect(raw.s).toEqual([1, cfg.slicer.axis, cfg.slicer.offset]);

    const clamped = encodeViewHash(0, {
      position: [0, 0, -4.16],
      focusDist: 4.16,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { enabled: true, axis: -0, offset: 42 },
    });
    const decoded = decodeViewHash(clamped)!;
    expect(Object.is(decoded.view.slicer.axis, -0)).toBe(false);
    expect(decoded.view.slicer.axis).toBe(0);
    expect(decoded.view.slicer.offset).toBe(2);
  });

  it('sanitizes XSS/CSS color payloads, prototype-pollution keys, out-of-bounds RenderConfig values, and oversized hashes in decodeViewHash', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    const maliciousRaw =
      '{"v":2,"f":"mandelbulb","p":[0,0,-4],"d":4,"q":[0,0,0,1],' +
      '"__proto__":{"polluted":"yes"},' +
      '"r":{"baseColor":"<script>alert(1)</script>","accentColor":"#fff;background:url(https://evil.test)",' +
      '"lighting":{"keyIntensity":999,"ambient":"bad"},"material":{"exposure":null,"paletteMode":99},' +
      '"atmosphere":{"fogDensity":-5,"fogColor":"red;position:fixed","skyColor":"javascript:alert(1)"},' +
      '"flags":{"aoEnabled":"false","fogEnabled":true},"__proto__":{"pwned":1}}}';

    const decoded = decodeViewHash(makeHash(maliciousRaw));
    expect(decoded).not.toBeNull();
    expect(decoded!.view.parameters.baseColor).toBe(cfg.parameters.baseColor);
    expect(decoded!.view.parameters.accentColor).toBe(cfg.parameters.accentColor);
    const rc = decoded!.view.renderConfig!;
    expect(rc).toBeDefined();
    expect(rc.atmosphere.fogColor).toBe(DEFAULT_RENDER_CONFIG.atmosphere.fogColor);
    expect(rc.atmosphere.skyColor).toBe(DEFAULT_RENDER_CONFIG.atmosphere.skyColor);
    expect(rc.lighting.keyIntensity).toBe(4);
    expect(rc.lighting.ambient).toBe(DEFAULT_RENDER_CONFIG.lighting.ambient);
    expect(rc.material.exposure).toBe(DEFAULT_RENDER_CONFIG.material.exposure);
    expect(rc.material.paletteMode).toBe(4);
    expect(rc.atmosphere.fogDensity).toBe(0);
    expect(rc.flags.aoEnabled).toBe(DEFAULT_RENDER_CONFIG.flags.aoEnabled);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { pwned?: unknown }).pwned).toBeUndefined();

    // Oversized #v= hashes (> 2048 chars) are dropped cleanly
    expect(decodeViewHash(`#v=${'A'.repeat(2050)}`)).toBeNull();
  });

  it('round-trips optional V2 navMode (m: 1 for fly), omits inspect default, and distinguishes waypoints by navMode', () => {
    const cfg = FRACTAL_CONFIGS['0'];
    const baseView = {
      position: [0, 0, -4.16] as [number, number, number],
      focusDist: 4.16,
      rotation: [0, 0, 0, 1] as [number, number, number, number],
      parameters: { qualityOffset: 0, ...cfg.parameters },
      slicer: { ...cfg.slicer },
    };

    const flyHash = encodeViewHash(0, { ...baseView, navMode: 'fly' });
    const flyDecoded = decodeViewHash(flyHash)!;
    expect(flyDecoded.navMode).toBe('fly');
    expect(flyDecoded.view.navMode).toBe('fly');

    const inspectHash = encodeViewHash(0, { ...baseView, navMode: 'inspect' });
    const inspectRaw = JSON.parse(
      atob(inspectHash.slice(3).replace(/-/g, '+').replace(/_/g, '/')),
    );
    expect(inspectRaw.m).toBeUndefined();
    expect(decodeViewHash(inspectHash)?.navMode).toBeUndefined();

    // Invalid m values are safely ignored (default to inspect)
    const badM = decodeViewHash(makeHash('{"v":2,"f":"mandelbulb","p":[0,0,-4],"d":4,"m":2}'));
    expect(badM?.navMode).toBeUndefined();

    const wpInspect = createWaypoint(0, baseView);
    const wpFly = createWaypoint(0, { ...baseView, navMode: 'fly' });
    expect(isWaypointDistinct(wpInspect, wpFly)).toBe(true);
    expect(isWaypointDistinct(wpFly, wpFly)).toBe(false);
  });
});
