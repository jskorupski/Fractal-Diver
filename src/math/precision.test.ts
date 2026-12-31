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
  clampFocusDist,
  computePrecisionMode,
  getPrecisionMinFocusDist,
  getUlpFloor,
  medianNumber,
  smoothstep01,
  splitFloat64To3Limbs,
  splitVec3To3Limbs,
  splitVec3To3LimbsInto,
  toFiniteVec3Tuple,
  toVec3Tuple,
} from './precision';

describe('math/precision', () => {
  it('converts tuple and object vec3 inputs and sanitizes non-finite components and focusDist bounds', () => {
    expect(toVec3Tuple([1, 2, 3])).toEqual([1, 2, 3]);
    expect(toVec3Tuple({ x: 4, y: 5, z: 6 })).toEqual([4, 5, 6]);

    expect(toFiniteVec3Tuple([1, Number.NaN, Infinity])).toEqual([1, 0, 0]);
    expect(toFiniteVec3Tuple({ x: -Infinity, y: 2.5, z: Number.NaN }, [7, 8, 9])).toEqual([7, 2.5, 9]);

    expect(clampFocusDist(Number.NaN)).toBe(5.0);
    expect(clampFocusDist(0)).toBe(MIN_FOCUS_DIST);
    expect(clampFocusDist(-10)).toBe(MIN_FOCUS_DIST);
    expect(clampFocusDist(Infinity)).toBe(MAX_FOCUS_DIST);
    expect(clampFocusDist(-Infinity)).toBe(MIN_FOCUS_DIST);
    expect(clampFocusDist(MIN_FOCUS_DIST * 0.1)).toBe(MIN_FOCUS_DIST);
    expect(clampFocusDist(MAX_FOCUS_DIST * 2)).toBe(MAX_FOCUS_DIST);
    expect(clampFocusDist(3.25)).toBe(3.25);
  });

  it('splits float64 scalars and vec3 into 3 non-overlapping float32 limbs preserving 53-bit precision', () => {
    const samples = [
      0,
      -0,
      1.2345678901234567,
      -12345.678901234567,
      0.5123456789012345,
      1e-12,
      Number.MIN_VALUE,
      -3.9623925440362546,
    ];
    for (const v of samples) {
      const [hi, lo, sub] = splitFloat64To3Limbs(v);
      expect(hi).toBe(Math.fround(hi));
      expect(lo).toBe(Math.fround(lo));
      expect(sub).toBe(Math.fround(sub));
      if (v === Number.MIN_VALUE) {
        expect(hi).toBe(0);
      } else {
        expect(hi + lo + sub).toBe(v === 0 ? 0 : v);
      }
    }

    expect(splitFloat64To3Limbs(Number.NaN)[0]).toBeNaN();
    expect(splitFloat64To3Limbs(Number.POSITIVE_INFINITY)).toEqual([Infinity, 0, 0]);
    expect(splitFloat64To3Limbs(Number.NEGATIVE_INFINITY)).toEqual([-Infinity, 0, 0]);
    // Finite float64 > f32 max overflows hi to Infinity with zeroed lower limbs
    expect(splitFloat64To3Limbs(1e39)).toEqual([Infinity, 0, 0]);
    expect(splitFloat64To3Limbs(-1e39)).toEqual([-Infinity, 0, 0]);
    expect(Object.is(splitFloat64To3Limbs(-0)[0], -0)).toBe(true);

    const vecLimbs = splitVec3To3Limbs({ x: 0.1234567890123456, y: -2.987654321098765, z: 42.5 });
    expect(vecLimbs.hi[0] + vecLimbs.lo[0] + vecLimbs.sub[0]).toBe(0.1234567890123456);
    expect(vecLimbs.hi[1] + vecLimbs.lo[1] + vecLimbs.sub[1]).toBe(-2.987654321098765);
    expect(vecLimbs.hi[2] + vecLimbs.lo[2] + vecLimbs.sub[2]).toBe(42.5);

    // splitVec3To3LimbsInto mutates caller-owned buffer in-place for both tuples and objects
    const target = { hi: [0, 0, 0] as [number, number, number], lo: [0, 0, 0] as [number, number, number], sub: [0, 0, 0] as [number, number, number] };
    const returned = splitVec3To3LimbsInto([1e39, -Infinity, 0.3], target);
    expect(returned).toBe(target);
    expect(target.hi[0]).toBe(Infinity);
    expect(target.lo[0]).toBe(0);
    expect(target.sub[0]).toBe(0);
    expect(target.hi[1]).toBe(-Infinity);
    expect(target.lo[1]).toBe(0);
    expect(target.hi[2] + target.lo[2] + target.sub[2]).toBe(0.3);

    splitVec3To3LimbsInto({ x: Number.NaN, y: 1.5, z: -0.25 }, target);
    expect(target.hi[0]).toBeNaN();
    expect(target.lo[0]).toBe(0);
    expect(target.sub[0]).toBe(0);
    expect(target.hi[1]).toBe(1.5);
    expect(target.hi[2]).toBe(-0.25);
  });

  it('enforces [1800, 2400] precision hysteresis scaled by max coordinate magnitude', () => {
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_HIGH, 0)).toBe(0);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_HIGH + 1, 0)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], 2000, 1)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_LOW, 1)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], PRECISION_HYSTERESIS_LOW - 1, 1)).toBe(0);

    // Coordinate magnitude 10x amplifies demand 10x (both tuple and object inputs)
    expect(computePrecisionMode([0, -10, 0], 241, 0)).toBe(1);
    expect(computePrecisionMode({ x: 0, y: -10, z: 0 }, 179, 1)).toBe(0);

    // Non-finite demand fallback (positive zoom finite pos -> 1; zoom<=0 or non-finite pos -> prevMode)
    expect(computePrecisionMode([0, 0, 0], Infinity, 0)).toBe(1);
    expect(computePrecisionMode([0, 0, 0], Number.NaN, 1)).toBe(1);
    expect(computePrecisionMode([Infinity, 0, 0], 0, 0)).toBe(0);
    expect(computePrecisionMode([Infinity, 0, 0], 0, 1)).toBe(1);
    expect(computePrecisionMode([Number.NaN, 0, 0], -1, 0)).toBe(0);
    expect(computePrecisionMode([Infinity, 0, 0], 100, 0)).toBe(0);
  });

  it('reads deepZoomRegime from catalog so TF72 Menger supports 5e-13 while DF64 worlds respect 2e-12*maxCoord', () => {
    // Menger Sponge (id=1) uses TF72
    expect(getPrecisionMinFocusDist(1, [0.5, -0.5, 0.5])).toBe(MIN_FOCUS_DIST);
    expect(getPrecisionMinFocusDist(1, [4, 0, 0])).toBeCloseTo(MIN_FOCUS_DIST * 2, 20);

    // Mandelbulb (id=0), Julia (id=2), Apollonian (id=5) use DF64
    expect(getPrecisionMinFocusDist(0, [0.2, 0.2, 0.2])).toBe(2e-12);
    expect(getPrecisionMinFocusDist(2, [3, -1, 0])).toBe(6e-12);
    expect(getPrecisionMinFocusDist(5, [1e10, 0, 0])).toBe(Math.min(MAX_FOCUS_DIST, 2e-12 * 1e10));

    // Invalid fractal IDs and non-finite coordinates fall back safely to DF64 floor
    expect(getPrecisionMinFocusDist(99, [0, 0, 0])).toBe(2e-12);
    expect(getPrecisionMinFocusDist(-1, [Number.NaN, Infinity, -Infinity])).toBe(2e-12);
    expect(getPrecisionMinFocusDist(Number.NaN, { x: Number.NaN, y: 5, z: -Infinity })).toBe(1e-11);
  });

  it('cushions inward zoom smoothly over the final 5x without affecting outward zoom', () => {
    const minD = 2e-12;
    expect(applyPrecisionZoomCushion(minD * 0.5, -0.3, minD)).toBe(-0.3);
    expect(applyPrecisionZoomCushion(minD * 0.5, 0, minD)).toBe(0);
    expect(applyPrecisionZoomCushion(minD * (PRECISION_CUSHION_RATIO + 1), 0.25, minD)).toBe(0.25);
    expect(applyPrecisionZoomCushion(minD, 0.25, minD)).toBe(0);
    expect(applyPrecisionZoomCushion(Number.NaN, 0.25, minD)).toBe(0);

    const midD = minD * 2.5;
    const damped = applyPrecisionZoomCushion(midD, 0.25, minD);
    expect(damped).toBeGreaterThan(0);
    expect(damped).toBeLessThan(0.25);

    // Huge inward step inside cushion band clamps cleanly to maxInward = log(curFocusDist / minD)
    const maxInward = Math.log(midD / minD);
    expect(applyPrecisionZoomCushion(midD, 100, minD)).toBeCloseTo(maxInward, 12);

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
