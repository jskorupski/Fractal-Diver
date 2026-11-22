/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { MIN_FOCUS_DIST, MAX_FOCUS_DIST } from './cpuFractalDE';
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

describe('viewHistory', () => {
  it('formats Powers-of-Ten scale labels and cosmic analogies across 1e-1x to 1e13x', () => {
    const deepOut = formatScaleReadout(MAX_FOCUS_DIST);
    expect(deepOut.zoomLabel).toBe('1.0 × 10⁻⁴×');
    expect(deepOut.scaleLabel).toBe('Grand Hall');

    const hall = formatScaleReadout(5.0 / 0.15);
    expect(hall.zoomLabel).toBe('0.15×');
    expect(hall.scaleLabel).toBe('Grand Hall');

    const bulb = formatScaleReadout(5.0 / 1.2);
    expect(bulb.zoomLabel).toBe('1.2×');
    expect(bulb.scaleLabel).toBe('Sculpture');

    const cell = formatScaleReadout(5.0 / 15000);
    expect(cell.zoomLabel).toBe('1.5 × 10⁴×');
    expect(cell.scaleLabel).toBe('Living Cell');

    const boundaryMantissa = formatScaleReadout(5.0 / 999500);
    expect(boundaryMantissa.zoomLabel).toBe('1.0 × 10⁶×');

    const nucleus = formatScaleReadout(MIN_FOCUS_DIST);
    expect(nucleus.zoomLabel).toBe('1.0 × 10¹³×');
    expect(nucleus.scaleLabel).toBe('Atomic Nucleus');
    expect(nucleus.progress).toBeCloseTo(1.0, 6);
  });

  it('deduplicates tiny micro-jitters, caps at MAX_WAYPOINTS, and detects glide need', () => {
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
        })
      );
    }
    expect(stack.length).toBe(MAX_WAYPOINTS);
    expect(stack[stack.length - 1].focusDist).toBe(d);
  });

  it('round-trips float64 deep-zoom state up to 1e13x cleanly without precision loss', () => {
    const cfg = FRACTAL_CONFIGS['4'];
    const deepPos: [number, number, number] = [
      0.5123456789012345,
      -0.2987654321098765,
      -3.9623925440362546,
    ];
    const hash = encodeViewHash(4, {
      position: deepPos,
      focusDist: MIN_FOCUS_DIST,
      rotation: [0.1, 0.2, 0.3, 0.9],
      parameters: { qualityOffset: 0, ...cfg.parameters, baseColor: '#12ab34' },
      slicer: { enabled: true, axis: 1, offset: -0.45 },
    });
    expect(hash.startsWith('#v=')).toBe(true);
    expect(hash.length).toBeLessThan(512);

    const decoded = decodeViewHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.fractalType).toBe(4);
    expect(decoded!.view.position).toEqual(deepPos);
    expect(decoded!.view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(decoded!.view.zoom).toBeCloseTo(1e13, -1);
    expect(decoded!.view.parameters.baseColor).toBe('#12ab34');
    expect(decoded!.view.slicer).toEqual({ enabled: true, axis: 1, offset: -0.45 });
  });

  it('rejects or safely sanitizes malformed, prototype-polluted, or extreme hashes', () => {
    const makeHash = (raw: string) => {
      const b64 = btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
      return `#v=${b64}`;
    };

    expect(decodeViewHash('')).toBeNull();
    expect(decodeViewHash('#other=1')).toBeNull();
    expect(decodeViewHash('#v=%%%')).toBeNull();
    expect(decodeViewHash(`#v=${'a'.repeat(2100)}`)).toBeNull();

    // Prototype key attack ("constructor") & out-of-range fractal index
    expect(decodeViewHash(makeHash('{"f":"constructor","p":[0,0,-4],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"f":99,"p":[0,0,-4],"d":4}'))).toBeNull();

    // Array / primitive / NaN / Infinity / 1e300 overflow
    expect(decodeViewHash(makeHash('[1,2,3]'))).toBeNull();
    expect(decodeViewHash(makeHash('{"f":0,"p":[0,0,null],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"f":0,"p":[1e300,0,0],"d":4}'))).toBeNull();
    expect(decodeViewHash(makeHash('{"f":0,"p":[0,0,-4],"d":-5}'))).toBeNull();

    // Bad hex colors, zero quaternion, out-of-bounds slicer offset -> safely sanitized to defaults/bounds
    const partialBad = decodeViewHash(
      makeHash('{"f":0,"p":[0,0,-4],"d":1e-20,"q":[0,0,0,0],"c":["red",123],"s":[1,9,99]}')
    );
    expect(partialBad).not.toBeNull();
    expect(partialBad!.view.focusDist).toBe(MIN_FOCUS_DIST);
    expect(partialBad!.view.rotation.length()).toBeCloseTo(1.0, 12);
    expect(partialBad!.view.parameters.baseColor).toBe(FRACTAL_CONFIGS['0'].parameters.baseColor);
    expect(partialBad!.view.slicer.axis).toBe(FRACTAL_CONFIGS['0'].slicer.axis);
    expect(partialBad!.view.slicer.offset).toBe(2);

    // Clamp MAX_FOCUS_DIST on huge d
    const farView = decodeViewHash(makeHash('{"f":0,"p":[0,0,-100],"d":9999999}'));
    expect(farView!.view.focusDist).toBe(MAX_FOCUS_DIST);
  });

  it('handles non-finite scale readouts, missing qualityOffset, duplicate waypoints, and rotation glides', () => {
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

    const b64 = (s: string) =>
      btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    expect(decodeViewHash(`#v=${b64('{"f":0,"p":[0,0],"d":4}')}`)).toBeNull();
    expect(decodeViewHash(`#v=${b64('42')}`)).toBeNull();
    expect(decodeViewHash(`#v=${b64('{"f":0,"p":[0,0,-4],"d":4,"q":["bad",0,0,1]}')}`)).not.toBeNull();

    // Clamps out-of-range parameters per fractal bounds and normalizes -0 values
    const clampedHash = `#v=${b64(
      JSON.stringify({
        f: -0,
        p: [0, 0, -4],
        d: 4,
        q: [0, 0, 0, 1],
        m: [999, -99, 99, 0],
        s: [1, -0, -9],
      }),
    )}`;
    const clampedDecoded = decodeViewHash(clampedHash)!;
    expect(clampedDecoded).not.toBeNull();
    expect(Object.is(clampedDecoded.fractalType, -0)).toBe(false);
    expect(clampedDecoded.view.parameters.param1).toBe(20);
    expect(clampedDecoded.view.slicer.offset).toBe(-2);
    expect(Object.is(clampedDecoded.view.slicer.axis, -0)).toBe(false);
  });
});
