/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  PRECISION_CUSHION_RATIO,
  PRECISION_HYSTERESIS_HIGH,
  PRECISION_HYSTERESIS_LOW,
  applyPrecisionZoomCushion,
  computePrecisionMode,
  getPrecisionMinFocusDist,
  getUlpFloor,
  medianNumber,
  smoothstep01,
  splitFloat64To3Limbs,
  splitVec3To3Limbs,
} from './precision';

describe('math/precision', () => {
  it('splits float64 scalars and vec3 into 3 non-overlapping float32 limbs preserving 53-bit precision', () => {
    const samples = [
      0,
      -0,
      1.2345678901234567,
      -12345.678901234567,
      0.5123456789012345,
      1e-12,
      -3.9623925440362546,
    ];
    for (const v of samples) {
      const [hi, lo, sub] = splitFloat64To3Limbs(v);
      expect(hi).toBe(Math.fround(hi));
      expect(lo).toBe(Math.fround(lo));
      expect(sub).toBe(Math.fround(sub));
      expect(hi + lo + sub).toBe(v === 0 ? 0 : v);
    }

    expect(splitFloat64To3Limbs(Number.NaN)[0]).toBeNaN();
    expect(splitFloat64To3Limbs(Number.POSITIVE_INFINITY)).toEqual([Infinity, 0, 0]);

    const vecLimbs = splitVec3To3Limbs({ x: 0.1234567890123456, y: -2.987654321098765, z: 42.5 });
    expect(vecLimbs.hi[0] + vecLimbs.lo[0] + vecLimbs.sub[0]).toBe(0.1234567890123456);
    expect(vecLimbs.hi[1] + vecLimbs.lo[1] + vecLimbs.sub[1]).toBe(-2.987654321098765);
    expect(vecLimbs.hi[2] + vecLimbs.lo[2] + vecLimbs.sub[2]).toBe(42.5);
  });

  it('enforces [1800, 2400] precision hysteresis scaled by max coordinate magnitude', () => {
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_HIGH, 0)).toBe(0);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_HIGH + 1, 0)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], 2000, 1)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_LOW, 1)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_LOW - 1, 1)).toBe(0);

    // Coordinate magnitude 10x amplifies demand 10x
    expect(computePrecisionMode([0, -10, 0], 241, 0)).toBe(1);
    expect(computePrecisionMode([0, -10, 0], 179, 1)).toBe(0);

    // Non-finite demand fallback
    expect(computePrecisionMode([0, 0, 0], Infinity, 0)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], Number.NaN, 1)).toBe(1);
  });

  it('reads deepZoomRegime from catalog so TF72 Menger supports 5e-13 while DF64 worlds respect 2e-12*maxCoord', () => {
    // Menger Sponge (id=1) uses TF72
    expect(getPrecisionMinFocusDist(1, [0.5, -0.5, 0.5])).toBe(MIN_FOCUS_DIST);
    expect(getPrecisionMinFocusDist(1, [4, 0, 0])).toBeCloseTo(MIN_FOCUS_DIST * 2, 20);

    // Mandelbulb (id=0), Julia (id=2), Apollonian (id=5) use DF64
    expect(getPrecisionMinFocusDist(0, [0.2, 0.2, 0.2])).toBe(2e-12);
    expect(getPrecisionMinFocusDist(2, [3, -1, 0])).toBe(6e-12);
    expect(getPrecisionMinFocusDist(5, [1e10, 0, 0])).toBe(Math.min(MAX_FOCUS_DIST, 2e-12 * 1e10));
  });

  it('cushions inward zoom smoothly over the final 5x without affecting outward zoom', () => {
    const minD = 2e-12;
    expect(applyPrecisionZoomCushion(minD * 0.5, -0.3, minD)).toBe(-0.3);
    expect(applyPrecisionZoomCushion(minD * (PRECISION_CUSHION_RATIO + 1), 0.25, minD)).toBe(0.25);
    expect(applyPrecisionZoomCushion(minD, 0.25, minD)).toBe(0);

    const midD = minD * 2.5;
    const damped = applyPrecisionZoomCushion(midD, 0.25, minD);
    expect(damped).toBeGreaterThan(0);
    expect(damped).toBeLessThan(0.25);

    // Non-finite inwardDeltaLog and precisionMinD guards
    expect(applyPrecisionZoomCushion(1.0, Infinity, minD)).toBe(0);
    expect(applyPrecisionZoomCushion(1.0, Number.NaN, minD)).toBe(0);
    expect(applyPrecisionZoomCushion(1.0, 0.25, Number.NaN)).toBe(0.25);
    expect(applyPrecisionZoomCushion(MIN_FOCUS_DIST, 0.25, Number.NaN)).toBe(0);
  });

  it('computes ULP floors, smoothstep01, and medians accurately', () => {
    expect(getUlpFloor([0, 0, 0])).toBe(32 * Number.EPSILON);
    expect(getUlpFloor([0, -100, 0])).toBe(3200 * Number.EPSILON);
    expect(getUlpFloor([Number.NaN, Infinity, -10])).toBe(320 * Number.EPSILON);
    expect(getUlpFloor([Number.NaN, -Infinity, 0])).toBe(32 * Number.EPSILON);
    expect(smoothstep01(-1)).toBe(0);
    expect(smoothstep01(0.5)).toBe(0.5);
    expect(smoothstep01(2)).toBe(1);
    expect(medianNumber([])).toBe(Infinity);
    expect(medianNumber([9, 1, 5])).toBe(5);
    expect(medianNumber([10, 2, 4, 8])).toBe(6);
  });
});
