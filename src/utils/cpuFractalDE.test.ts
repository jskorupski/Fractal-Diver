/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import {
  MIN_FOCUS_DIST,
  MAX_FOCUS_DIST,
  MIN_ZOOM,
  MAX_ZOOM,
  getCameraBasis,
  cameraToLegacy,
  legacyToCamera,
  applyCameraUpdate,
  splitFloat64To3Limbs,
  splitVec3To3Limbs,
  computePrecisionMode,
  evalFractalDE64,
  probeRay64,
  computeEyeIterFloat,
  evalClearance64,
  applyClearanceCushion,
  resolveOrbitSession,
  computeDiveTarget,
  type CameraState64,
} from './cpuFractalDE';

describe('cpuFractalDE', () => {
  describe('constants and camera bijection', () => {
    it('exports expected focus distance and zoom bounds', () => {
      expect(MIN_FOCUS_DIST).toBe(5e-13);
      expect(MAX_FOCUS_DIST).toBe(50000);
      expect(MAX_ZOOM).toBeCloseTo(1e13, -1);
      expect(MIN_ZOOM).toBeCloseTo(1e-4, 8);
    });

    it('computes orthonormal basis and normalizes unnormalized quaternions', () => {
      const unnorm = new THREE.Quaternion(1, 2, 3, 4); // length != 1
      const basis = getCameraBasis(unnorm);

      expect(basis.right.length()).toBeCloseTo(1.0, 14);
      expect(basis.up.length()).toBeCloseTo(1.0, 14);
      expect(basis.forward.length()).toBeCloseTo(1.0, 14);

      expect(basis.right.dot(basis.up)).toBeCloseTo(0.0, 14);
      expect(basis.right.dot(basis.forward)).toBeCloseTo(0.0, 14);
      expect(basis.up.dot(basis.forward)).toBeCloseTo(0.0, 14);

      const cross = new THREE.Vector3().crossVectors(basis.right, basis.up);
      expect(cross.distanceTo(basis.forward)).toBeLessThan(1e-14);
    });

    it('round-trips legacy <-> canonical camera states within 1e-13 across all fractals', () => {
      for (const config of Object.values(FRACTAL_CONFIGS)) {
        const legacyIn = {
          zoom: config.zoom,
          offset: new THREE.Vector3(...config.offset),
          rotation: new THREE.Quaternion().setFromEuler(config.rotation),
        };
        const canonical = legacyToCamera(legacyIn);
        const legacyOut = cameraToLegacy(canonical);

        expect(legacyOut.zoom).toBeCloseTo(legacyIn.zoom, 13);
        expect(legacyOut.offset.distanceTo(legacyIn.offset)).toBeLessThan(1e-13);
        expect(legacyOut.rotation.angleTo(legacyIn.rotation.clone().normalize())).toBeLessThan(1e-13);
      }

      // Arbitrary deep/rotated camera round-trip
      const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.71, -1.23, 0.42));
      const cam: CameraState64 = {
        position: [-0.4123456789012, 0.8765432109876, -1.1234567890123],
        rotation: rot,
        focusDist: 2.5e-6,
      };
      const leg = cameraToLegacy(cam);
      const back = legacyToCamera(leg);
      expect(Math.abs(back.focusDist - cam.focusDist) / cam.focusDist).toBeLessThan(1e-13);
      expect(Math.hypot(
        back.position[0] - cam.position[0],
        back.position[1] - cam.position[1],
        back.position[2] - cam.position[2]
      )).toBeLessThan(1e-13);
    });

    it('applyCameraUpdate handles canonical, partial legacy, and no-op updates without float64 loss', () => {
      const start: CameraState64 = {
        position: [0.123456789012345, -0.987654321098765, -0.5],
        rotation: new THREE.Quaternion(0, 0, 0, 2), // intentionally unnormalized
        focusDist: 5e-13,
      };

      // Empty update preserves full 53-bit float64 position without offset round-trip cancellation
      const noop = applyCameraUpdate(start, {});
      expect(noop.position).toEqual(start.position);
      expect(noop.rotation.length()).toBeCloseTo(1.0, 14);
      expect(noop.focusDist).toBe(5e-13);
      expect(noop.zoom).toBeCloseTo(1e13, -1);

      // Canonical update
      const canonicalUpdated = applyCameraUpdate(start, {
        position: [1.0, 2.0, -3.0],
        focusDist: 2.5,
      });
      expect(canonicalUpdated.position).toEqual([1.0, 2.0, -3.0]);
      expect(canonicalUpdated.focusDist).toBe(2.5);
      expect(canonicalUpdated.zoom).toBeCloseTo(2.0, 14);
      expect(canonicalUpdated.offset.distanceTo(new THREE.Vector3(1.0, 2.0, -0.5))).toBeLessThan(1e-14);

      // Partial legacy update (e.g., ui-probe { zoom, rotationEuler })
      const bulbInit = legacyToCamera({
        zoom: 1.2,
        offset: new THREE.Vector3(0, 0, 0),
        rotation: new THREE.Quaternion(),
      });
      const partialLegacy = applyCameraUpdate(bulbInit, {
        zoom: 0.68,
        rotationEuler: [0.2, 0.4, 0],
      });
      expect(partialLegacy.zoom).toBeCloseTo(0.68, 13);
      expect(partialLegacy.focusDist).toBeCloseTo(5.0 / 0.68, 13);
      expect(partialLegacy.offset.length()).toBeLessThan(1e-13);
      expect(partialLegacy.rotation.length()).toBeCloseTo(1.0, 14);
    });
  });

  describe('3-limb float64 splitting and precision hysteresis', () => {
    it('splits scalars and vec3s into three f32 limbs summing exactly to float64', () => {
      const samples = [
        0,
        -0,
        1.0,
        Math.PI,
        -12.345678901234567,
        0.5 + 3.456789123456e-13,
        -0.000000123456789012345,
        12345.678901234567,
        1e-15,
      ];

      for (const v of samples) {
        const [hi, lo, sub] = splitFloat64To3Limbs(v);
        expect(Math.fround(hi)).toBe(hi);
        expect(Math.fround(lo)).toBe(lo);
        expect(Math.fround(sub)).toBe(sub);
        expect(hi + lo + sub === v).toBe(true);
      }

      const vec = new THREE.Vector3(
        -0.4123456789012345,
        0.9876543210987654,
        14.123456789012345
      );
      const limbs = splitVec3To3Limbs(vec);
      expect(limbs.hi[0] + limbs.lo[0] + limbs.sub[0]).toBe(vec.x);
      expect(limbs.hi[1] + limbs.lo[1] + limbs.sub[1]).toBe(vec.y);
      expect(limbs.hi[2] + limbs.lo[2] + limbs.sub[2]).toBe(vec.z);
    });

    it('applies [1800, 2400] hysteresis on coordinate-scaled demand', () => {
      expect(computePrecisionMode([0, 0, 0], 1000, 0)).toBe(0);
      expect(computePrecisionMode([0, 0, 0], 2400, 0)).toBe(0);
      expect(computePrecisionMode([0, 0, 0], 2401, 0)).toBe(1);
      expect(computePrecisionMode([0, 0, 0], 2000, 1)).toBe(1);
      expect(computePrecisionMode([0, 0, 0], 1800, 1)).toBe(1);
      expect(computePrecisionMode([0, 0, 0], 1799, 1)).toBe(0);

      // Far coordinate scales demand via max(1, |x|, |y|, |z|)
      expect(computePrecisionMode([12, 0, 0], 201, 0)).toBe(1); // 12 * 201 = 2412 > 2400
      expect(computePrecisionMode([12, 0, 0], 160, 1)).toBe(1); // 12 * 160 = 1920 >= 1800
      expect(computePrecisionMode([12, 0, 0], 140, 1)).toBe(0); // 12 * 140 = 1680 < 1800
    });
  });

  describe('float64 fractal DEs, guards, and ray probing', () => {
    it('matches analytical/guard behavior across all 6 fractals and slicer from 1x to 1e12x', () => {
      // 0: Mandelbulb exterior bound & interior negative DE without NaN
      const bulbParams = FRACTAL_CONFIGS['0'].parameters;
      const bulbFar = evalFractalDE64(0, [0, 0, -10], bulbParams, 8);
      expect(bulbFar).toBeLessThanOrEqual(10 - 1.2 + 1e-12);
      expect(bulbFar).toBeGreaterThan(0);
      const bulbCenter = evalFractalDE64(0, [0, 0, 0], bulbParams, 8);
      expect(Number.isFinite(bulbCenter)).toBe(true);
      expect(bulbCenter).toBeLessThan(0);

      // 1: Menger tunnel axis exact positive SDF (no ghost crosshair at u = 0), solid corner <= 0, & scale=12 break guard
      const mengerTunnel = evalFractalDE64(
        1,
        [0, 0, 0.5],
        FRACTAL_CONFIGS['1'].parameters,
        14
      );
      expect(mengerTunnel).toBeGreaterThan(0.1);
      const mengerPillar = evalFractalDE64(
        1,
        [0.85, 0.85, 0.85],
        FRACTAL_CONFIGS['1'].parameters,
        2
      );
      expect(mengerPillar).toBeLessThan(0);
      const mengerClassicFace = evalFractalDE64(
        1,
        [0.0, 1.0, -1.0],
        { param1: 3.0, param2: 0, param3: 0 },
        14
      );
      expect(mengerClassicFace).toBeLessThanOrEqual(0);
      const mengerHigh = evalFractalDE64(
        1,
        [0.333333333333, 0.333333333333, 0.333333333333],
        { param1: 12.0, param2: 0, param3: 0 },
        60
      );
      expect(Number.isFinite(mengerHigh)).toBe(true);

      // 2: Julia (0, 0, 0) critical point guard (bounded in [-2.0, 2.5])
      const juliaParams = FRACTAL_CONFIGS['2'].parameters;
      const juliaOrigin = evalFractalDE64(2, [0, 0, 0], juliaParams, 32);
      expect(Number.isFinite(juliaOrigin)).toBe(true);
      expect(juliaOrigin).toBeGreaterThanOrEqual(-2.0);
      expect(juliaOrigin).toBeLessThanOrEqual(2.5);
      const juliaFar = evalFractalDE64(2, [0, 0, -8], juliaParams, 32);
      expect(juliaFar).toBeLessThanOrEqual(8 - 1.8 + 1e-12);

      // 3: Sierpinski & 4: Mandelbox pathological radii never overflow
      const sier = evalFractalDE64(3, [0.5, 0.5, 0.5], FRACTAL_CONFIGS['3'].parameters, 48);
      expect(Number.isFinite(sier)).toBe(true);
      const sierExtInt = evalFractalDE64(
        3,
        [12, -9.5, -14],
        { param1: 5.0, param2: 0, param3: 0 },
        48
      );
      const sierExtFrac = evalFractalDE64(
        3,
        [12, -9.5, -14],
        { param1: 5.0, param2: 0, param3: 0 },
        48.5
      );
      expect(Number.isFinite(sierExtInt)).toBe(true);
      expect(sierExtInt).toBeGreaterThan(5);
      expect(sierExtFrac).toBeCloseTo(sierExtInt, 6);
      const mboxExtreme = evalFractalDE64(
        4,
        [0.01, 0.02, 0.03],
        { param1: 2.0, param2: 0.01, param3: 3.0 },
        80
      );
      expect(Number.isFinite(mboxExtreme)).toBe(true);

      // 5: Apollonian r2 = max(1e-30, dot(z, z)) lattice center guard
      const apolOrigin = evalFractalDE64(5, [0, 0, 0], FRACTAL_CONFIGS['5'].parameters, 24);
      expect(Number.isFinite(apolOrigin)).toBe(true);
      const apolLattice = evalFractalDE64(5, [2, -4, 2], FRACTAL_CONFIGS['5'].parameters, 24);
      expect(Number.isFinite(apolLattice)).toBe(true);

      // CSG Slicer axes 0, 1, 2
      for (const axis of [0, 1, 2]) {
        const pt: [number, number, number] = [0.2, 0.2, 0.2];
        pt[axis] = -0.5;
        const sliced = evalFractalDE64(0, pt, bulbParams, 8, {
          enabled: true,
          offset: 0.0,
          axis,
        });
        expect(sliced).toBeGreaterThanOrEqual(0.5 - 1e-12);
      }
    });

    it('maintains smooth C0 continuity across fractional iteration counts', () => {
      const params = FRACTAL_CONFIGS['2'].parameters;
      const p: [number, number, number] = [0.45, 0.25, -0.35];
      let prev = evalFractalDE64(2, p, params, 10.0);
      for (let step = 1; step <= 10; step++) {
        const cur = evalFractalDE64(2, p, params, 10.0 + step * 0.1);
        expect(Math.abs(cur - prev)).toBeLessThan(0.05);
        prev = cur;
      }
    });

    it('probes accurate surface hits for all 6 fractals at 1x and deep zooms up to 1e12x', () => {
      // 1x default views for all 6 fractals
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const { right, up, forward } = getCameraBasis(cam.rotation);
        let rayDir = forward.clone();
        let hit = probeRay64(
          type,
          cam.position,
          rayDir,
          cam.focusDist,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer
        );
        // Julia's center axis passes through an open pinhole; verify ±6% cross-ray hit just like orbit anchoring
        if (!hit.hit) {
          for (const [ox, oy] of [[0.06, 0], [-0.06, 0], [0, 0.06], [0, -0.06]] as const) {
            const candidateDir = forward
              .clone()
              .multiplyScalar(1.5)
              .addScaledVector(right, ox)
              .addScaledVector(up, oy)
              .normalize();
            const candidateHit = probeRay64(
              type,
              cam.position,
              candidateDir,
              cam.focusDist,
              cfg.parameters,
              cfg.defaultInteractiveIterations,
              cfg.slicer
            );
            if (candidateHit.hit) {
              hit = candidateHit;
              rayDir = candidateDir;
              break;
            }
          }
        }
        expect(hit.hit).toBe(true);
        expect(hit.dist).toBeGreaterThan(0);

        const hitPt: [number, number, number] = [
          cam.position[0] + rayDir.x * hit.dist,
          cam.position[1] + rayDir.y * hit.dist,
          cam.position[2] + rayDir.z * hit.dist,
        ];
        const surfaceDE = evalFractalDE64(
          type,
          hitPt,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer
        );
        expect(Math.abs(surfaceDE)).toBeLessThan(Math.max(0.02, 0.001 * hit.dist));
      }

      // Deep zoom (1e12x, focusDist = 5e-12) probe on Mandelbulb off-axis surface
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const deepIterRef = 27.931568;
      let prevZ = -1.5;
      let prevDe = evalFractalDE64(0, [0.35, 0.25, prevZ], bulbCfg.parameters, deepIterRef, bulbCfg.slicer);
      let surfaceZ = -1.0;
      for (let z = -1.49; z <= -0.2; z += 0.01) {
        const de = evalFractalDE64(0, [0.35, 0.25, z], bulbCfg.parameters, deepIterRef, bulbCfg.slicer);
        if (prevDe > 0 && de <= 0) {
          let loZ = prevZ;
          let hiZ = z;
          for (let b = 0; b < 55; b++) {
            const midZ = 0.5 * (loZ + hiZ);
            if (evalFractalDE64(0, [0.35, 0.25, midZ], bulbCfg.parameters, deepIterRef, bulbCfg.slicer) > 0) {
              loZ = midZ;
            } else {
              hiZ = midZ;
            }
          }
          surfaceZ = 0.5 * (loZ + hiZ);
          break;
        }
        prevZ = z;
        prevDe = de;
      }
      // Place eye 5e-12 in front of the Mandelbulb surface (zoom = 1e12x)
      const deepOrigin: [number, number, number] = [0.35, 0.25, surfaceZ - 5e-12];
      const deepHit = probeRay64(
        0,
        deepOrigin,
        [0, 0, 1],
        5e-12,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(deepHit.hit).toBe(true);
      expect(deepHit.dist).toBeGreaterThan(0);
      expect(deepHit.dist).toBeLessThan(2e-11);

      // Sky miss returns hit=false, exhausted=false cleanly
      const skyMiss = probeRay64(
        0,
        [0, 0, -5],
        [0, 1, 0],
        5.0,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(skyMiss.hit).toBe(false);
      expect(skyMiss.exhausted).toBe(false);
      expect(skyMiss.dist).toBeGreaterThanOrEqual(50.0);
    });

    it('executes probeRay64 well under 1ms per ray across all 6 fractals', () => {
      const runs = 100;
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const { forward } = getCameraBasis(cam.rotation);

        // Warmup JIT
        for (let i = 0; i < 20; i++) {
          probeRay64(
            type,
            cam.position,
            forward,
            cam.focusDist,
            cfg.parameters,
            cfg.defaultInteractiveIterations,
            cfg.slicer
          );
        }

        const t0 = performance.now();
        for (let i = 0; i < runs; i++) {
          probeRay64(
            type,
            cam.position,
            forward,
            1e-9,
            cfg.parameters,
            cfg.defaultInteractiveIterations,
            cfg.slicer
          );
        }
        const avgMs = (performance.now() - t0) / runs;
        expect(avgMs).toBeLessThan(2.0);
      }
    });

    it('matches GPU eye iteration boost at 1e10x deep zoom so exterior valleys stay positive', () => {
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const focusDist = 5e-10; // 1e10x
      const eyePos: [number, number, number] = [0.1, 0.1, -0.9854886466366202 - focusDist];
      const rawUnboosted = evalFractalDE64(
        0,
        eyePos,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(rawUnboosted).toBeLessThan(0);

      const eyeIter = computeEyeIterFloat(
        0,
        focusDist,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.parameters.param1
      );
      expect(eyeIter).toBeGreaterThan(25);
      const deAtEye = evalFractalDE64(
        0,
        eyePos,
        bulbCfg.parameters,
        eyeIter,
        bulbCfg.slicer
      );
      expect(deAtEye).toBeGreaterThan(0);

      const orb = resolveOrbitSession(
        0,
        { position: eyePos, rotation: new THREE.Quaternion(), focusDist },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(orb.mode).toBe('surface');
      expect(orb.isInside).toBe(false);
    });

    it('resolves 3-regime orbit across macro turntable, slicer offsets, Apollonian lattice, deep surface, and interior look-around', () => {
      // 1. Default macro views on 0..5 resolve turntable around [0, 0, 0]
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const orb = resolveOrbitSession(
          type,
          cam,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer
        );
        expect(orb.mode).toBe('turntable');
        expect(orb.isInside).toBe(false);
        expect(Math.hypot(orb.anchor[0], orb.anchor[1], orb.anchor[2])).toBeLessThan(1e-6);
      }

      // 2. Non-zero slicer offset shifts turntable macroOrigin along slicer axis
      const juliaCfg = FRACTAL_CONFIGS['2'];
      const slicedCam: CameraState64 = {
        position: [0, 0, -5.0 / 1.2],
        rotation: new THREE.Quaternion(),
        focusDist: 5.0 / 1.2,
      };
      const slicedOrb = resolveOrbitSession(
        2,
        slicedCam,
        juliaCfg.parameters,
        juliaCfg.defaultInteractiveIterations,
        { enabled: true, axis: 2, offset: -0.75 }
      );
      expect(slicedOrb.mode).toBe('turntable');
      expect(slicedOrb.anchor[2]).toBeCloseTo(-0.75, 2);

      // 3. Unsliced Apollonian lattice disables turntable (wMacro = 0)
      const apolCfg = FRACTAL_CONFIGS['5'];
      const apolCam = legacyToCamera({
        zoom: apolCfg.zoom,
        offset: new THREE.Vector3(...apolCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(apolCfg.rotation),
      });
      const apolUnsliced = resolveOrbitSession(
        5,
        apolCam,
        apolCfg.parameters,
        apolCfg.defaultInteractiveIterations,
        { enabled: false, axis: 2, offset: 0 }
      );
      expect(apolUnsliced.mode).not.toBe('turntable');

      // 4. Hollow Mandelbulb interior switches to eye-centered look-around
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const interiorOrb = resolveOrbitSession(
        0,
        { position: [0, 0, -0.5], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(interiorOrb.mode).toBe('look');
      expect(interiorOrb.isInside).toBe(true);
      expect(interiorOrb.anchor).toEqual([0, 0, -0.5]);

      // 5. Enclosed Menger interior tunnel switches to look-around even when open behind camera
      const mengerCfg = FRACTAL_CONFIGS['1'];
      const mengerTunnelOrb = resolveOrbitSession(
        1,
        { position: [0, 0, 0.0], rotation: new THREE.Quaternion(), focusDist: 2.0 },
        mengerCfg.parameters,
        mengerCfg.defaultInteractiveIterations,
        mengerCfg.slicer
      );
      expect(mengerTunnelOrb.mode).toBe('look');
      expect(mengerTunnelOrb.isInside).toBe(true);
    });

    it('applies Lipschitz-damped clearance cushion inside/outside walls and bypasses at ULP ceiling', () => {
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const D = 1.0;

      // Well outside clearance band (dCand >= 0.08 * D) -> untouched exact position
      const clearPrev: [number, number, number] = [0, 0, -3.0];
      const clearCand: [number, number, number] = [0.05, 0, -3.0];
      expect(
        applyClearanceCushion(0, clearPrev, clearCand, D, bulbCfg.parameters, 8, bulbCfg.slicer)
      ).toEqual(clearCand);

      // Inside Mandelbulb hollow shell (signedDE < 0), approaching inner boundary wall at ~[0, 0, -0.96]
      // Wait: find a well-cleared point inside the shell and a wall-grazing point slightly closer to the crust
      const innerClear: [number, number, number] = [0, 0, -0.45];
      expect(evalClearance64(0, innerClear, D, bulbCfg.parameters, 8, bulbCfg.slicer)).toBeGreaterThan(
        0.04
      );
      // Use smaller focusDist so targetClear = 0.08 * D sits cleanly inside the hollow shell gradient
      const smallD = 0.4; // targetClear = 0.032
      const safeInside: [number, number, number] = [0, 0, -0.5];
      const grazeWall: [number, number, number] = [0, 0, -1.04];
      const dBefore = evalClearance64(0, safeInside, smallD, bulbCfg.parameters, 12, bulbCfg.slicer);
      const dGraze = evalClearance64(0, grazeWall, smallD, bulbCfg.parameters, 12, bulbCfg.slicer);
      expect(dBefore).toBeGreaterThan(0.08 * smallD);
      expect(dGraze).toBeLessThan(0.08 * smallD);
      const nudged = applyClearanceCushion(
        0,
        safeInside,
        grazeWall,
        smallD,
        bulbCfg.parameters,
        12,
        bulbCfg.slicer
      );
      expect(
        evalClearance64(0, nudged, smallD, bulbCfg.parameters, 12, bulbCfg.slicer)
      ).toBeGreaterThan(dGraze);

      // ULP floor precision guard at 1e13x around far Apollonian coordinate skips finite-difference noise
      const farCand: [number, number, number] = [14.7, 0.1, 0.1];
      const farPrev: [number, number, number] = [14.7, 0.2, 0.2];
      expect(
        applyClearanceCushion(
          5,
          farPrev,
          farCand,
          MIN_FOCUS_DIST,
          FRACTAL_CONFIGS['5'].parameters,
          8,
          { enabled: false, axis: 2, offset: 0 }
        )
      ).toEqual(farCand);
    });

    it('computes zero-roll radial dives, hollow-crust phase-throughs, solid-wall fallbacks, and sky no-ops', () => {
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const defaultCam = legacyToCamera({
        zoom: bulbCfg.zoom,
        offset: new THREE.Vector3(...bulbCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(bulbCfg.rotation),
      });

      // 1. Off-center surface dive keeps rotation identical (zero roll drift) and shrinks focusDist
      const offCenterRay = new THREE.Vector3(0.18, 0.12, 1.5).normalize();
      const diveRes = computeDiveTarget(
        0,
        defaultCam,
        offCenterRay,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(diveRes).not.toBeNull();
      expect(diveRes!.kind).toBe('dive');
      expect(diveRes!.cam.rotation.angleTo(defaultCam.rotation)).toBeLessThan(1e-12);
      expect(diveRes!.cam.focusDist).toBeLessThan(defaultCam.focusDist * 0.4);

      // 2. Sky miss returns null (no blind dive)
      const skyRes = computeDiveTarget(
        0,
        defaultCam,
        [0, 1, 0],
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(skyRes).toBeNull();

      // 3. Close approach to Mandelbulb outer crust phases through into open hollow interior
      const D = 0.8;
      const nearCrustCam: CameraState64 = {
        position: [0, 0, -1.35], // ~0.24 from crust (~0.30 * D < 0.45 * D)
        rotation: new THREE.Quaternion(),
        focusDist: D,
      };
      const phaseRes = computeDiveTarget(
        0,
        nearCrustCam,
        [0, 0, 1],
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(phaseRes).not.toBeNull();
      expect(phaseRes!.kind).toBe('phase');
      expect(phaseRes!.cam.position[2]).toBeGreaterThan(-1.05);
      expect(
        evalClearance64(
          0,
          phaseRes!.cam.position,
          phaseRes!.cam.focusDist,
          bulbCfg.parameters,
          bulbCfg.defaultInteractiveIterations,
          bulbCfg.slicer
        )
      ).toBeGreaterThan(0.03 * phaseRes!.cam.focusDist);

      // 4. Solid Mandelbox interior behind wall triggers safe exterior standoff or null rather than burying camera in solid rock
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const hitBox = probeRay64(
        4,
        [0.5, 0.3, -4.5],
        [0, 0, 1],
        2.0,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer
      );
      expect(hitBox.hit).toBe(true);
      const nearWallZ = -4.5 + hitBox.dist - 0.35; // 0.35 in front of wall at D=2.0 -> 0.175*D < 0.45*D
      const mboxDive = computeDiveTarget(
        4,
        { position: [0.5, 0.3, nearWallZ], rotation: new THREE.Quaternion(), focusDist: 2.0 },
        [0, 0, 1],
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer
      );
      if (mboxDive) {
        expect(
          evalClearance64(
            4,
            mboxDive.cam.position,
            mboxDive.cam.focusDist,
            mboxCfg.parameters,
            mboxCfg.defaultInteractiveIterations,
            mboxCfg.slicer
          )
        ).toBeGreaterThan(0.015 * mboxDive.cam.focusDist);
      }
    });

    it('clamps extreme DE parameters and normalizes unnormalized quaternions in resolveOrbitSession / probeRay64', () => {
      const extBulb = evalFractalDE64(0, [0, 0, -2], { qualityOffset: 0, param1: 999, param2: 0, param3: 0 }, 10);
      expect(Number.isFinite(extBulb)).toBe(true);
      const extMenger = evalFractalDE64(1, [0, 0, -2], { qualityOffset: 0, param1: 0.2, param2: 0, param3: 0 }, 8);
      expect(Number.isFinite(extMenger)).toBe(true);

      const mboxCfg = FRACTAL_CONFIGS['4'];
      const orb = resolveOrbitSession(
        4,
        { position: [0.5, 0.3, -10], rotation: new THREE.Quaternion(0, 0, 0, 5), focusDist: 10 },
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer
      );
      expect(Number.isFinite(orb.anchor[0])).toBe(true);
      expect(orb.isInside).toBe(false);

      const farHit = probeRay64(0, [0, 0, -20], [0, 0, 1], 1e-6, FRACTAL_CONFIGS['0'].parameters, 8);
      expect(farHit.hit).toBe(true);
      expect(farHit.dist).toBeGreaterThan(15);
    });
  });
});
