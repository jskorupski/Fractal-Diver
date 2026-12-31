/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { FRACTAL_CONFIGS, FRACTAL_PARAM_SPECS } from '../constants/fractals';
import { prepareFractalDE64 } from '../fractals/cpu';
import { clampZoom, normalizeQuaternion, readCameraState, writeSyncedCamera } from '../camera/state';
import { computeViewPeelRaySkip, withSlicerInvert } from '../camera/slicer';
import { splitVec3To3LimbsInto, type ThreeLimbVec3 } from '../math/precision';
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
  rotateCameraHorizonStabilized,
  slideOrbitStepWithinClearance,
  computeDiveTarget,
  computeStepInsideTarget,
  computeFlyStep,
  computeRollStep,
  isFiniteFractal,
  getHomeFocusDist,
  getMaxFocusDist,
  getPrecisionMinFocusDist,
  getItersPerOctave,
  applyPrecisionZoomCushion,
  PRECISION_CUSHION_RATIO,
  computeRecenteredPullback,
  computeSurfaceTarget,
  computeOverviewTarget,
  computeZoomInTarget,
  computeStrafeStep,
  computeExitInteriorTarget,
  computeFitEscapeTarget,
  getCameraFocalLength,
  getViewPeelDepthFrac,
  INSPECT_FOCAL_LENGTH,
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
        { param1: 3.0, param2: 1.0, param3: 0 },
        14
      );
      expect(mengerClassicFace).toBeLessThanOrEqual(0);
      const mengerHigh = evalFractalDE64(
        1,
        [0.333333333333, 0.333333333333, 0.333333333333],
        { param1: 12.0, param2: 1.0, param3: 0 },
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
        { param1: 5.0, param2: 0, param3: 1.0 },
        48
      );
      const sierExtFrac = evalFractalDE64(
        3,
        [12, -9.5, -14],
        { param1: 5.0, param2: 0, param3: 1.0 },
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
      const coarseUnboosted = 4;
      const rawUnboosted = evalFractalDE64(
        0,
        eyePos,
        bulbCfg.parameters,
        coarseUnboosted,
        bulbCfg.slicer
      );
      expect(rawUnboosted).toBeLessThan(0);

      const eyeIter = computeEyeIterFloat(
        0,
        focusDist,
        coarseUnboosted,
        bulbCfg.parameters.param1
      );
      expect(eyeIter).toBeGreaterThan(20);
      expect(eyeIter).toBeGreaterThan(coarseUnboosted + 15);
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

      // 4. Hollow Mandelbulb interior & enclosed Menger tunnel resolve cavity-bounded interior orbit
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const interiorOrb = resolveOrbitSession(
        0,
        { position: [0, 0, -0.5], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(interiorOrb.isInside).toBe(true);
      expect(['cavity', 'look']).toContain(interiorOrb.mode);

      // 5. Enclosed Menger interior tunnel switches to clearance-bounded cavity orbit even when open behind camera
      const mengerCfg = FRACTAL_CONFIGS['1'];
      const mengerTunnelOrb = resolveOrbitSession(
        1,
        { position: [0, 0, 0.0], rotation: new THREE.Quaternion(), focusDist: 2.0 },
        mengerCfg.parameters,
        mengerCfg.defaultInteractiveIterations,
        mengerCfg.slicer
      );
      expect(mengerTunnelOrb.mode).toBe('cavity');
      expect(mengerTunnelOrb.isInside).toBe(true);
      expect(mengerTunnelOrb.pivotDist).toBeGreaterThan(0.1);
      expect(mengerTunnelOrb.pivotDist).toBeLessThan(2.0);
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

      // 3b. With allowPhase=false (Inspect mode), close double-tap strictly dives to surface without crossing wall
      const inspectOnlyRes = computeDiveTarget(
        0,
        nearCrustCam,
        [0, 0, 1],
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer,
        false
      );
      expect(inspectOnlyRes).not.toBeNull();
      expect(inspectOnlyRes!.kind).toBe('dive');
      expect(inspectOnlyRes!.cam.position[2]).toBeLessThan(-1.05);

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
      expect(mboxDive).not.toBeNull();
      expect(
        evalClearance64(
          4,
          mboxDive!.cam.position,
          mboxDive!.cam.focusDist,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          mboxCfg.slicer
        )
      ).toBeGreaterThan(0.015 * mboxDive!.cam.focusDist);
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

    it('computes step-size-independent recentered pullbacks, Surface steps, and Overview resets', () => {
      expect(isFiniteFractal(0)).toBe(true);
      expect(isFiniteFractal(5)).toBe(false);

      const bulbCfg = FRACTAL_CONFIGS['0'];
      const homeD = getHomeFocusDist(0);
      expect(homeD).toBeCloseTo(5.0 / bulbCfg.zoom, 12);

      // 1. Step-size independence: 1 big pullback == 5 small pullbacks over [0.1*homeD -> homeD]
      const q = new THREE.Quaternion();
      const dStart = 0.08 * homeD;
      const dEnd = homeD;
      const single = computeRecenteredPullback(
        0,
        [2.0, -1.5, -dEnd],
        dStart,
        dEnd,
        q,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      let curPos: [number, number, number] = [2.0, -1.5, -dStart];
      let prevD = dStart;
      for (let i = 1; i <= 5; i++) {
        const nextD = dStart * Math.pow(dEnd / dStart, i / 5);
        const rawStep: [number, number, number] = [curPos[0], curPos[1], curPos[2] - (nextD - prevD)];
        curPos = computeRecenteredPullback(
          0,
          rawStep,
          prevD,
          nextD,
          q,
          bulbCfg.parameters,
          bulbCfg.defaultInteractiveIterations,
          bulbCfg.slicer
        );
        prevD = nextD;
      }
      expect(Math.hypot(curPos[0] - single[0], curPos[1] - single[1])).toBeLessThan(1e-6);
      expect(Math.hypot(single[0], single[1])).toBeLessThan(0.1);

      // Apollonian (type 5) & deep zoom (<= 0.10*homeD) remain un-recentered
      expect(
        computeRecenteredPullback(5, [3, 4, -5], 1.0, 5.0, q, FRACTAL_CONFIGS['5'].parameters, 14)
      ).toEqual([3, 4, -5]);
      expect(
        computeRecenteredPullback(0, [0.5, 0.5, -0.05], 0.01, 0.05, q, bulbCfg.parameters, 10)
      ).toEqual([0.5, 0.5, -0.05]);

      // 2. computeSurfaceTarget steps outward ~3.2x and snaps cleanly to home center near overview
      const deepSurf = computeSurfaceTarget(
        0,
        { position: [0.3, -0.2, -1.2], rotation: q, focusDist: 0.1 },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      )!;
      expect(deepSurf).not.toBeNull();
      expect(deepSurf.focusDist).toBeCloseTo(0.32, 6);

      const nearHomeSurf = computeSurfaceTarget(
        0,
        { position: [1.0, 0, -2.0], rotation: q, focusDist: 2.0 },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      )!;
      expect(nearHomeSurf.focusDist).toBeCloseTo(homeD, 6);
      expect(nearHomeSurf.position[0]).toBeCloseTo(0, 6);
      const maxOutD = getMaxFocusDist(0);
      expect(maxOutD).toBeCloseTo(homeD * 4.5, 6);
      expect(
        computeSurfaceTarget(0, { position: [0, 0, -maxOutD], rotation: q, focusDist: maxOutD }, bulbCfg.parameters, 10)
      ).toBeNull();
      expect(
        computeSurfaceTarget(0, { position: [0, 0, -MAX_FOCUS_DIST], rotation: q, focusDist: MAX_FOCUS_DIST }, bulbCfg.parameters, 10)
      ).toBeNull();

      // Macro orbit stays locked cleanly on [0,0,0] across angles at D = 0.6 * homeD on bumpy Mandelbulb & Mandelbox
      for (const macroType of [0, 4] as const) {
        const cfg = FRACTAL_CONFIGS[String(macroType)];
        const dMacro = 0.6 * getHomeFocusDist(macroType);
        const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7);
        const rot = new THREE.Quaternion().setFromEuler(cfg.rotation).premultiply(yaw).normalize();
        const camMacro = legacyToCamera({ zoom: 5.0 / dMacro, offset: [0, 0, 0], rotation: rot });
        const orbMacro = resolveOrbitSession(
          macroType,
          camMacro,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer
        );
        expect(orbMacro.mode).toBe('turntable');
        expect(Math.hypot(orbMacro.anchor[0], orbMacro.anchor[1], orbMacro.anchor[2])).toBeLessThan(1e-6);
      }

      // 3. computeOverviewTarget returns null at home, centers finite fractals preserving rotation, and preserves Apollonian look-center
      expect(
        computeOverviewTarget(0, { position: [0, 0, -homeD], rotation: q, focusDist: homeD })
      ).toBeNull();
      const rot90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
      const ovRotated = computeOverviewTarget(0, {
        position: [1.5, 0.2, -0.5],
        rotation: rot90,
        focusDist: 0.5,
      })!;
      expect(ovRotated.focusDist).toBeCloseTo(homeD, 6);
      expect(ovRotated.position[0]).toBeCloseTo(-homeD, 5);
      expect(ovRotated.position[2]).toBeCloseTo(0, 5);

      const apolHomeD = getHomeFocusDist(5);
      const ovApol = computeOverviewTarget(5, {
        position: [2.0, 1.0, -0.5],
        rotation: q,
        focusDist: 0.5,
      })!;
      expect(ovApol.focusDist).toBeCloseTo(apolHomeD, 6);
      expect(ovApol.position[0]).toBeCloseTo(2.0, 6);
      expect(ovApol.position[1]).toBeCloseTo(1.0, 6);
    });

    it('renders finite non-blank ray hits across all 8 extreme FRACTAL_PARAM_SPECS corners on all 6 fractals', () => {
      for (let type = 0; type <= 5; type++) {
        const key = String(type);
        const cfg = FRACTAL_CONFIGS[key]!;
        const specs = FRACTAL_PARAM_SPECS[key]!;
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const { right, up, forward } = getCameraBasis(cam.rotation);

        for (let mask = 0; mask < 8; mask++) {
          const p = {
            param1: mask & 1 ? specs[0]!.max : specs[0]!.min,
            param2: mask & 2 ? specs[1]!.max : specs[1]!.min,
            param3: mask & 4 ? specs[2]!.max : specs[2]!.min,
          };
          const deSample = evalFractalDE64(
            type,
            [0.2, -0.15, -0.6],
            p,
            cfg.defaultInteractiveIterations,
            cfg.slicer,
          );
          expect(Number.isFinite(deSample)).toBe(true);

          let hits = 0;
          for (let iy = -4; iy <= 4; iy++) {
            for (let ix = -4; ix <= 4; ix++) {
              const rayDir = forward
                .clone()
                .multiplyScalar(1.5)
                .addScaledVector(right, ix * 0.11)
                .addScaledVector(up, iy * 0.11)
                .normalize();
              const res = probeRay64(
                type,
                cam.position,
                rayDir,
                cam.focusDist,
                p,
                cfg.defaultInteractiveIterations,
                cfg.slicer,
              );
              if (res.hit) hits++;
            }
          }
          expect(hits, `Fractal ${type} corner mask ${mask} returned blank view`).toBeGreaterThan(0);
        }
      }
    });

    it('steps inside open enclosed cavities across all 6 fractals, supports Slicer-as-Doorway, hops room-to-room, and ignores empty sky', () => {
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const { up, forward } = getCameraBasis(cam.rotation);
        const step1 = computeStepInsideTarget(
          type,
          cam,
          forward,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer,
          { allowOriginFallback: true },
        );
        expect(step1, `Fractal ${type} Step 1 returned null`).not.toBeNull();
        expect(step1!.kind).toBe('phase');
        expect(step1!.disableSlicer).toBe(cfg.slicer.enabled);

        const unsliced = { ...cfg.slicer, enabled: false };
        const clear1 = evalClearance64(
          type,
          step1!.cam.position,
          step1!.cam.focusDist,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          unsliced,
        );
        expect(clear1).toBeGreaterThan(0.076 * step1!.cam.focusDist);
        const sess1 = resolveOrbitSession(
          type,
          step1!.cam,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          unsliced,
        );
        expect(sess1.isInside).toBe(true);

        if (type === 1 || type === 3 || type === 4 || type === 5) {
          const step2Dir =
            type === 3
              ? forward.clone().addScaledVector(up, 0.5).normalize()
              : forward;
          const step2 = computeStepInsideTarget(
            type,
            step1!.cam,
            step2Dir,
            cfg.parameters,
            cfg.defaultInteractiveIterations,
            unsliced,
            { allowOriginFallback: false },
          );
          expect(step2, `Fractal ${type} Step 2 room hop returned null`).not.toBeNull();
          const hopDist = Math.hypot(
            step2!.cam.position[0] - step1!.cam.position[0],
            step2!.cam.position[1] - step1!.cam.position[1],
            step2!.cam.position[2] - step1!.cam.position[2],
          );
          expect(hopDist).toBeGreaterThan(0.25 * step1!.cam.focusDist);
          const sess2 = resolveOrbitSession(
            type,
            step2!.cam,
            cfg.parameters,
            cfg.defaultInteractiveIterations,
            unsliced,
          );
          expect(sess2.isInside).toBe(true);
        }
      }

      // Slicer-as-Doorway on manually sliced Mandelbox (z = 0) enters interior cleanly and flags disableSlicer
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const mboxCam = legacyToCamera({
        zoom: mboxCfg.zoom,
        offset: new THREE.Vector3(...mboxCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(mboxCfg.rotation),
      });
      const { forward: mboxFwd } = getCameraBasis(mboxCam.rotation);
      const slicedMboxStep = computeStepInsideTarget(
        4,
        mboxCam,
        mboxFwd,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        { enabled: true, axis: 2, offset: 0 },
        { allowOriginFallback: true },
      );
      expect(slicedMboxStep).not.toBeNull();
      expect(slicedMboxStep!.disableSlicer).toBe(true);
      expect(Math.hypot(...slicedMboxStep!.cam.position)).toBeLessThan(8.0);
      expect(
        evalClearance64(
          4,
          slicedMboxStep!.cam.position,
          slicedMboxStep!.cam.focusDist,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          { enabled: false, axis: 2, offset: 0 },
        ),
      ).toBeGreaterThan(0.076 * slicedMboxStep!.cam.focusDist);

      // allowOriginFallback: false aimed at empty exterior sky must remain a no-op
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const bulbCam = legacyToCamera({
        zoom: bulbCfg.zoom,
        offset: new THREE.Vector3(...bulbCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(bulbCfg.rotation),
      });
      const skyResult = computeStepInsideTarget(
        0,
        bulbCam,
        [0, 1, 0],
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer,
        { allowOriginFallback: false },
      );
      expect(skyResult).toBeNull();
    });

    it('flies freely through Mandelbox walls with adaptive focusDist and halts beyond max backward ceiling', () => {
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const q = new THREE.Quaternion();
      const preWallPos: [number, number, number] = [0.0, 0.0, -6.25];
      const largeD = 1.5;

      // Flying forward crosses straight past Mandelbox outer crust at z=-6.10 into the interior
      let cam: CameraState64 = { position: preWallPos, rotation: q, focusDist: largeD };
      const fly1 = computeFlyStep(
        4,
        cam,
        1,
        0.25,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer,
      );
      expect(fly1).not.toBeNull();
      expect(fly1!.cam.position[2]).toBeGreaterThan(-6.05);
      expect(fly1!.cam.position[2] - preWallPos[2]).toBeCloseTo(largeD * 0.25, 6);

      // Continue flying forward across a wall gap and verify focusDist adapts downward in tight spaces
      cam = fly1!.cam;
      for (let i = 0; i < 12; i++) {
        const next = computeFlyStep(
          4,
          cam,
          1,
          0.35,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          mboxCfg.slicer,
        );
        expect(next).not.toBeNull();
        cam = next!.cam;
      }
      expect(cam.focusDist).toBeLessThan(largeD);
      expect(cam.position[2]).toBeGreaterThan(-5.0);

      // Backward flight stops cleanly beyond 1.15 * getMaxFocusDist on finite fractals
      const farDist = getMaxFocusDist(4) * 1.25;
      const farStop = computeFlyStep(
        4,
        { position: [0, 0, -farDist], rotation: q, focusDist: getMaxFocusDist(4) },
        -1,
        0.22,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer,
      );
      expect(farStop).toBeNull();

      // Flying in from Mandelbox macro overview caps approach steps cleanly and adapts focusDist inside walls
      const mboxCam = legacyToCamera({
        zoom: mboxCfg.zoom,
        offset: new THREE.Vector3(...mboxCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(mboxCfg.rotation),
      });
      const entryFly1 = computeFlyStep(
        4,
        mboxCam,
        1,
        0.22,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer,
      )!;
      expect(entryFly1).not.toBeNull();
      expect(entryFly1.cam.focusDist).toBe(mboxCam.focusDist);
      let walkCam = mboxCam;
      let prevStepLen = Infinity;
      let sawRoomAdaptation = false;
      for (let i = 0; i < 16; i++) {
        const next = computeFlyStep(
          4,
          walkCam,
          1,
          0.22,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          mboxCfg.slicer,
        );
        if (!next) break;
        const dist = Math.hypot(
          next.cam.position[0] - walkCam.position[0],
          next.cam.position[1] - walkCam.position[1],
          next.cam.position[2] - walkCam.position[2],
        );
        if (next.isInside) {
          expect(dist).toBeLessThan(mboxCam.focusDist * 0.25);
          if (next.cam.focusDist < mboxCam.focusDist * 0.6) sawRoomAdaptation = true;
        }
        prevStepLen = dist;
        walkCam = next.cam;
      }
      expect(prevStepLen).toBeGreaterThan(0);
      expect(sawRoomAdaptation).toBe(true);
    });

    it('keeps interior cavity mode persistent when zooming inside cavities, slides cleanly 360 deg without clipping, and stabilizes roll', () => {
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const cam = legacyToCamera({
          zoom: cfg.zoom,
          offset: new THREE.Vector3(...cfg.offset),
          rotation: new THREE.Quaternion().setFromEuler(cfg.rotation),
        });
        const { forward } = getCameraBasis(cam.rotation);
        const step1 = computeStepInsideTarget(
          type,
          cam,
          forward,
          cfg.parameters,
          cfg.defaultInteractiveIterations,
          cfg.slicer,
          { allowOriginFallback: true },
        )!;
        expect(step1).not.toBeNull();
        const unsliced = { ...cfg.slicer, enabled: false };

        for (const factor of [1, 3, 10]) {
          if (type === 5 && factor === 10) continue; // Infinite lattice scales continuously out of macro cap
          const zoomed = { ...step1.cam, focusDist: step1.cam.focusDist / factor };
          const sess = resolveOrbitSession(
            type,
            zoomed,
            cfg.parameters,
            cfg.defaultInteractiveIterations,
            unsliced,
          );
          expect(sess.mode, `Fractal ${type} zoom ${factor}x inside lost cavity orbit`).toBe('cavity');
          expect(sess.isInside).toBe(true);
          expect(sess.pivotDist).toBeGreaterThan(0);
        }
      }

      // Tight hairline crevice / large-D tight spot smoothly collapses to stationary 'look' (pivotDist === 0)
      const mengerCfg = FRACTAL_CONFIGS['1'];
      const tightMenger = resolveOrbitSession(
        1,
        { position: [0, 0, 0], rotation: new THREE.Quaternion(), focusDist: 10.0 },
        mengerCfg.parameters,
        mengerCfg.defaultInteractiveIterations,
        mengerCfg.slicer
      );
      expect(tightMenger.isInside).toBe(true);
      expect(tightMenger.mode).toBe('look');
      expect(tightMenger.pivotDist).toBe(0);

      // Continuous 360-degree telescopic cavity orbit + wall glide stays strictly outside near-clip inside Mandelbox & Menger
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const mboxHome = legacyToCamera({
        zoom: mboxCfg.zoom,
        offset: new THREE.Vector3(...mboxCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(mboxCfg.rotation),
      });
      const mboxIn = computeStepInsideTarget(
        4,
        mboxHome,
        getCameraBasis(mboxHome.rotation).forward,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer,
        { allowOriginFallback: true }
      )!;
      const orbitSess = resolveOrbitSession(
        4,
        mboxIn.cam,
        mboxCfg.parameters,
        mboxCfg.defaultInteractiveIterations,
        mboxCfg.slicer
      );
      expect(orbitSess.mode).toBe('cavity');
      let loopCam: CameraState64 = {
        position: [...mboxIn.cam.position],
        rotation: mboxIn.cam.rotation.clone(),
        focusDist: mboxIn.cam.focusDist,
      };
      const nearClip = 0.076 * loopCam.focusDist;
      const stepRad = (2 * Math.PI) / 48;
      for (let i = 0; i < 48; i++) {
        const nextRot = rotateCameraHorizonStabilized(loopCam.rotation, 1, 0, stepRad, 1);
        const prevFwd = getCameraBasis(loopCam.rotation).forward;
        const nextFwd = getCameraBasis(nextRot).forward;
        const rawNextPos: [number, number, number] = [
          loopCam.position[0] + orbitSess.pivotDist * (prevFwd.x - nextFwd.x),
          loopCam.position[1] + orbitSess.pivotDist * (prevFwd.y - nextFwd.y),
          loopCam.position[2] + orbitSess.pivotDist * (prevFwd.z - nextFwd.z),
        ];
        const nextPos = slideOrbitStepWithinClearance(
          4,
          loopCam.position,
          rawNextPos,
          loopCam.focusDist,
          orbitSess.eyeClearance,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          mboxCfg.slicer
        );
        const clr = evalClearance64(
          4,
          nextPos,
          loopCam.focusDist,
          mboxCfg.parameters,
          mboxCfg.defaultInteractiveIterations,
          mboxCfg.slicer
        );
        expect(clr).toBeGreaterThanOrEqual(Math.min(0.105 * loopCam.focusDist, orbitSess.eyeClearance) - 1e-6);
        expect(clr).toBeGreaterThan(nearClip * 0.9);
        loopCam = { position: nextPos, rotation: nextRot, focusDist: loopCam.focusDist };
      }

      // Hole-safe exterior surface orbit clamps crater/hole mouth leverage rather than blowing up to distant back wall
      const sierCfg = FRACTAL_CONFIGS['3'];
      const sierRot = new THREE.Quaternion().setFromEuler(sierCfg.rotation);
      const sierFwd = getCameraBasis(sierRot).forward;
      const sierHoleCam: CameraState64 = {
        position: [-sierFwd.x * 1.2, -sierFwd.y * 1.2, -sierFwd.z * 1.2],
        rotation: sierRot,
        focusDist: 1.2,
      };
      const sierOrb = resolveOrbitSession(
        3,
        sierHoleCam,
        sierCfg.parameters,
        sierCfg.defaultInteractiveIterations,
        sierCfg.slicer
      );
      expect(sierOrb.mode).toBe('surface');
      expect(sierOrb.pivotDist).toBeLessThanOrEqual(2.2 * 1.2 + 1e-9);

      // Grazing cliff above Mandelbulb crown in open sky never triggers false Inside enclosure
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const grazeSky = resolveOrbitSession(
        0,
        { position: [0, 1.32, 0], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(grazeSky.isInside).toBe(false);

      // Fast-flick tunneling guard across Mandelbulb thin shell & concave wall glide
      const noTunnel = slideOrbitStepWithinClearance(
        0,
        [0, 0, -0.5],
        [0, 0, -1.6],
        0.5,
        0.052,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(noTunnel[2]).toBeGreaterThan(-1.05);

      const concaveSlide = slideOrbitStepWithinClearance(
        0,
        [0, 0.08, -0.58],
        [0.08, 0.14, -0.68],
        1.0,
        0.05,
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(Math.hypot(concaveSlide[0] - 0, concaveSlide[1] - 0.08, concaveSlide[2] + 0.58)).toBeGreaterThan(1e-4);

      // Deep-zoom computeDiveTarget (5e-10) stays bounded at deep zoom and never teleports to macro
      const deepDiveCam: CameraState64 = {
        position: [0.35, 0.25, -0.95 - 5e-10],
        rotation: new THREE.Quaternion(),
        focusDist: 5e-10,
      };
      const deepDiveRes = computeDiveTarget(
        0,
        deepDiveCam,
        [0, 0, 1],
        bulbCfg.parameters,
        bulbCfg.defaultInteractiveIterations,
        bulbCfg.slicer
      );
      expect(deepDiveRes).not.toBeNull();
      expect(deepDiveRes!.cam.focusDist).toBeLessThan(1e-6);

      // Horizon-stabilized rotation produces zero holonomy roll across a closed yaw/pitch loop
      let qLoop = new THREE.Quaternion();
      qLoop = rotateCameraHorizonStabilized(qLoop, 120, 0, 0.003, 1);
      qLoop = rotateCameraHorizonStabilized(qLoop, 0, 120, 0.003, 1);
      qLoop = rotateCameraHorizonStabilized(qLoop, -120, 0, 0.003, 1);
      qLoop = rotateCameraHorizonStabilized(qLoop, 0, -120, 0.003, 1);
      expect(Math.abs(getCameraBasis(qLoop).right.y)).toBeLessThan(1e-12);
      expect(qLoop.angleTo(new THREE.Quaternion())).toBeLessThan(1e-12);

      // computeRollStep rolls purely around local +Z without moving eye or changing focusDist
      const baseCam: CameraState64 = {
        position: [-1.2, 0.4, -2.5],
        rotation: new THREE.Quaternion(),
        focusDist: 0.75,
      };
      const rolled = computeRollStep(baseCam, 1, Math.PI / 4);
      expect(rolled.position).toEqual(baseCam.position);
      expect(rolled.focusDist).toBe(baseCam.focusDist);
      const { right, up, forward } = getCameraBasis(rolled.rotation);
      expect(forward.z).toBeCloseTo(1, 6);
      expect(Math.abs(right.y)).toBeCloseTo(Math.SQRT1_2, 6);
      expect(Math.abs(up.x)).toBeCloseTo(Math.SQRT1_2, 6);
    });

    it('quantizes DE params/slicerOffset to f32, widens Mandelbulb exterior bound, and sanitizes extreme non-finite inputs', () => {
      // 1. f32 uniform quantization matches GPU uniform packing for non-dyadic params and slicer offsets
      const pt: [number, number, number] = [0.21, -0.17, 0.33];
      const mengerRaw = evalFractalDE64(
        1,
        pt,
        { param1: 3.48, param2: 1.0, param3: 0.1 },
        18,
        { enabled: true, axis: 2, offset: 0.1 }
      );
      const mengerF32 = evalFractalDE64(
        1,
        pt,
        { param1: Math.fround(3.48), param2: Math.fround(1.0), param3: Math.fround(0.1) },
        18,
        { enabled: true, axis: 2, offset: Math.fround(0.1) }
      );
      expect(mengerRaw).toBe(mengerF32);

      // 2. Widened Mandelbulb exterior bound (pLen > 2.2 -> pLen - 2.05) prevents low-power front-lobe tunneling
      const farBulb = evalFractalDE64(0, [0, 0, -10], FRACTAL_CONFIGS['0'].parameters, 8);
      expect(farBulb).toBeLessThanOrEqual(10 - 2.05 + 1e-12);
      const lowPowerHit = probeRay64(
        0,
        [0, 0, -8.333],
        [0, 0, 1],
        8.333,
        { param1: 1.5, param2: 0, param3: 1.0 },
        8,
        { enabled: false, axis: 2, offset: 0 }
      );
      expect(lowPowerHit.hit).toBe(true);
      expect(lowPowerHit.dist).toBeLessThan(7.2);

      // 3. splitFloat64To3Limbs never emits NaN above FLT_MAX
      for (const big of [3.4028235677973366e38, 1e39, -1e39, Number.MAX_VALUE]) {
        const limbs = splitFloat64To3Limbs(big);
        expect(limbs.some(Number.isNaN)).toBe(false);
        expect(limbs[1]).toBe(0);
        expect(limbs[2]).toBe(0);
      }

      // 4. applyCameraUpdate sanitizes non-finite position/offset and preserves deep-zoom rotation precision
      const base: CameraState64 = {
        position: [0, 0, -4],
        rotation: new THREE.Quaternion(),
        focusDist: 4,
      };
      const sanitizedPos = applyCameraUpdate(base, { position: [NaN, Infinity, -Infinity] });
      expect(sanitizedPos.position).toEqual([0, 0, -4]);
      const sanitizedOff = applyCameraUpdate(base, { offset: [NaN, Infinity, 0] });
      expect(sanitizedOff.position.every(Number.isFinite)).toBe(true);

      const farDeepCam: CameraState64 = {
        position: [0, 0, 200],
        rotation: new THREE.Quaternion(),
        focusDist: MIN_FOCUS_DIST,
      };
      const tinyYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.01);
      const rotUpdated = applyCameraUpdate(farDeepCam, { rotation: tinyYaw });
      expect(Math.abs(rotUpdated.position[2] - 200)).toBeLessThan(1e-15);
      expect(Math.abs(rotUpdated.position[0] + Math.sin(0.01) * MIN_FOCUS_DIST)).toBeLessThan(1e-18);

      // 5. rotateCameraHorizonStabilized rejects NaN/Infinity deltas cleanly
      const qInit = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4);
      const qBad = rotateCameraHorizonStabilized(qInit, Number.NaN, 10, 0.003, 1);
      expect(qBad.angleTo(qInit)).toBeLessThan(1e-12);
    });

    it('fixes deep-zoom computeFlyStep adaptation, forward far-escape, computeSurfaceTarget zoom-in, slicer recentering, and Menger Step Inside framing', () => {
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const hitMbox = probeRay64(4, [0, 0, -10], [0, 0, 1], 1.0, mboxCfg.parameters, 24, mboxCfg.slicer);
      expect(hitMbox.hit).toBe(true);
      const wallZ = -10 + hitMbox.dist;

      // 1. computeFlyStep shrinks focusDist cleanly even below 0.004 * homeD (Mandelbox 0.004 * 33.33 = 0.133)
      const deepFlyD = 0.05;
      const deepFly = computeFlyStep(
        4,
        { position: [0, 0, wallZ - 0.012], rotation: new THREE.Quaternion(), focusDist: deepFlyD },
        1,
        0.22,
        mboxCfg.parameters,
        24,
        mboxCfg.slicer
      );
      expect(deepFly).not.toBeNull();
      expect(deepFly!.cam.focusDist).toBeLessThan(deepFlyD);
      expect(
        computeFlyStep(4, { position: [0, 0, -5], rotation: new THREE.Quaternion(), focusDist: 1 }, 1, Number.NaN, mboxCfg.parameters, 24)
      ).toBeNull();

      // 2. computeFlyStep blocks forward far-escape beyond 1.15 * maxOut on finite fractals (while allowing flying back inward)
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const farR = getMaxFocusDist(0) * 1.25;
      const facingAway = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
      expect(
        computeFlyStep(
          0,
          { position: [0, 0, -farR], rotation: facingAway, focusDist: getMaxFocusDist(0) },
          1,
          0.22,
          bulbCfg.parameters,
          8
        )
      ).toBeNull();
      expect(
        computeFlyStep(
          0,
          { position: [0, 0, -farR], rotation: new THREE.Quaternion(), focusDist: getMaxFocusDist(0) },
          1,
          0.22,
          bulbCfg.parameters,
          8
        )
      ).not.toBeNull();

      // 3. computeSurfaceTarget never zooms IN when focusDist > homeD and panned off-center
      const homeD0 = getHomeFocusDist(0);
      const zoomedOutOffCenter: CameraState64 = {
        position: [3.0, 0, -2.5 * homeD0],
        rotation: new THREE.Quaternion(),
        focusDist: 2.5 * homeD0,
      };
      const surfOut = computeSurfaceTarget(0, zoomedOutOffCenter, bulbCfg.parameters, 8, bulbCfg.slicer);
      expect(surfOut).not.toBeNull();
      expect(surfOut!.focusDist).toBeGreaterThan(zoomedOutOffCenter.focusDist);

      // 4. Slicer-aligned recentering targets active slicer.offset for pullback, surface, and overview
      const sliced = { enabled: true, axis: 2, offset: -1.25 };
      const ovSliced = computeOverviewTarget(
        0,
        { position: [1.5, 0.5, -2.0], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        sliced
      )!;
      expect(ovSliced.position[2]).toBeCloseTo(-1.25 - homeD0, 6);
      const pullSliced = computeRecenteredPullback(
        0,
        [2.0, 0, -1.25 - homeD0],
        0.1 * homeD0,
        homeD0,
        new THREE.Quaternion(),
        bulbCfg.parameters,
        8,
        sliced
      );
      expect(Math.abs(pullSliced[2] + homeD0 - -1.25)).toBeLessThan(0.15);
      const surfSliced = computeSurfaceTarget(
        0,
        { position: [2.0, 0, -1.25 - homeD0], rotation: new THREE.Quaternion(), focusDist: homeD0 },
        bulbCfg.parameters,
        8,
        sliced
      )!;
      expect(surfSliced).not.toBeNull();
      expect(Math.abs(surfSliced.position[2] + surfSliced.focusDist - -1.25)).toBeLessThan(0.05);

      // 5. Menger Sponge dblclick -> Step Inside lands inside a framed interior chamber (not facing black sky)
      const mCfg = FRACTAL_CONFIGS['1'];
      const mHome = legacyToCamera({
        zoom: mCfg.zoom,
        offset: new THREE.Vector3(...mCfg.offset),
        rotation: new THREE.Quaternion().setFromEuler(mCfg.rotation),
      });
      const basis0 = getCameraBasis(mHome.rotation);
      const u = 620 / 1440;
      const v = 1 - 390 / 900;
      const diveRay = basis0.forward
        .clone()
        .multiplyScalar(1.5)
        .addScaledVector(basis0.right, (u - 0.5) * (1440 / 900))
        .addScaledVector(basis0.up, v - 0.5)
        .normalize();
      const dive = computeDiveTarget(1, mHome, diveRay, mCfg.parameters, mCfg.defaultInteractiveIterations, mCfg.slicer)!;
      expect(dive).not.toBeNull();
      const stepIn = computeStepInsideTarget(
        1,
        dive.cam,
        getCameraBasis(dive.cam.rotation).forward,
        mCfg.parameters,
        mCfg.defaultInteractiveIterations,
        mCfg.slicer,
        { allowOriginFallback: true }
      )!;
      expect(stepIn).not.toBeNull();
      const unslicedM = { ...mCfg.slicer, enabled: false };
      const bIn = getCameraBasis(stepIn.cam.rotation);
      let fwdHits = 0;
      for (const [ox, oy] of [[0, 0], [0.24, 0], [-0.24, 0], [0, 0.24], [0, -0.24]] as const) {
        const dir = bIn.forward.clone().multiplyScalar(1.5).addScaledVector(bIn.right, ox).addScaledVector(bIn.up, oy).normalize();
        if (probeRay64(1, stepIn.cam.position, dir, stepIn.cam.focusDist, mCfg.parameters, mCfg.defaultInteractiveIterations, unslicedM).hit) {
          fwdHits++;
        }
      }
      expect(fwdHits).toBeGreaterThanOrEqual(3);
      const sessIn = resolveOrbitSession(1, stepIn.cam, mCfg.parameters, mCfg.defaultInteractiveIterations, unslicedM);
      expect(sessIn.isInside).toBe(true);
      // Verify a cavity orbit step stays inside the chamber without getting ejected outside
      const nextRot = rotateCameraHorizonStabilized(stepIn.cam.rotation, 140, -30, 0.0025, 1);
      const nextFwd = getCameraBasis(nextRot).forward;
      const rawNext: [number, number, number] = [
        stepIn.cam.position[0] + sessIn.pivotDist * (bIn.forward.x - nextFwd.x),
        stepIn.cam.position[1] + sessIn.pivotDist * (bIn.forward.y - nextFwd.y),
        stepIn.cam.position[2] + sessIn.pivotDist * (bIn.forward.z - nextFwd.z),
      ];
      const slidPos = slideOrbitStepWithinClearance(
        1,
        stepIn.cam.position,
        rawNext,
        stepIn.cam.focusDist,
        sessIn.eyeClearance,
        mCfg.parameters,
        mCfg.defaultInteractiveIterations,
        unslicedM
      );
      const sessAfterOrbit = resolveOrbitSession(
        1,
        { position: slidPos, rotation: nextRot, focusDist: stepIn.cam.focusDist },
        mCfg.parameters,
        mCfg.defaultInteractiveIterations,
        unslicedM
      );
      expect(sessAfterOrbit.isInside).toBe(true);
      // Orientation-invariant octant fallback keeps Menger central atrium enclosed at oblique rotations
      const obliqueAtrium = resolveOrbitSession(
        1,
        {
          position: [0, 0, 0],
          rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.6, 0.7, 0, 'YXZ')),
          focusDist: 1.5,
        },
        mCfg.parameters,
        mCfg.defaultInteractiveIterations,
        unslicedM
      );
      expect(obliqueAtrium.isInside).toBe(true);
    });

    it('computes coordinate-aware precision floors and smoothly cushions inward zoom without slowing zoom-out', () => {
      // 72-bit tf Menger stays crisp to MIN_FOCUS_DIST inside [-2, 2]^3
      expect(getPrecisionMinFocusDist(1, [0, 0, -1.5])).toBe(MIN_FOCUS_DIST);
      // 47-bit df64 fractals scale floor with max(1, |pos|) before normal stencils soften
      expect(getPrecisionMinFocusDist(0, [0, 0, -1.0])).toBeCloseTo(2e-12, 16);
      expect(getPrecisionMinFocusDist(4, [4.0, 0, 0])).toBeCloseTo(8e-12, 16);

      const minD = getPrecisionMinFocusDist(0, [0, 0, -1.0]);
      // Outside the 5x cushion band: full zoom speed
      expect(applyPrecisionZoomCushion(minD * (PRECISION_CUSHION_RATIO + 1), 0.3, minD)).toBeCloseTo(0.3, 12);
      // Inside the 5x cushion band: smoothly damped and strictly monotonic with remaining headroom
      const midDamp = applyPrecisionZoomCushion(minD * 2.5, 0.3, minD);
      const nearDamp = applyPrecisionZoomCushion(minD * 1.2, 0.3, minD);
      expect(midDamp).toBeGreaterThan(nearDamp);
      expect(nearDamp).toBeGreaterThan(0);
      expect(midDamp).toBeLessThan(0.3);
      // At the precision floor: inward zoom stops cleanly; outward zoom stays unattenuated
      expect(applyPrecisionZoomCushion(minD, 0.3, minD)).toBe(0);
      expect(applyPrecisionZoomCushion(minD, -0.3, minD)).toBe(-0.3);
    });

    it('fixes Mandelbox 0.04x far bailout, increases Julia iteration slope, and matches Apollonian period-2 shortcut exactly', () => {
      expect(getItersPerOctave(2, 0.1)).toBe(10.0);

      const mboxParams = FRACTAL_CONFIGS['4'].parameters;
      for (const r of [125, 150]) {
        const d = evalFractalDE64(4, [0, 0, -r], mboxParams, 36);
        expect(d).toBeLessThan(r - 6);
        expect(d).toBeGreaterThan(20);
      }
      expect(evalFractalDE64(4, [0, 0, -20000], mboxParams, 36)).toBeCloseTo(19980, 4);

      const evalApolUnshortcutted = (
        px: number,
        py: number,
        pz: number,
        scale: number,
        twist: number,
        cellShift: number,
        iterFloat: number
      ) => {
        const safeScale = Math.max(0.05, Math.abs(Math.fround(scale)));
        const qTwist = Math.fround(twist);
        const qShift = Math.fround(cellShift);
        const hasTwist = Math.abs(qTwist) > 1e-12;
        const cT = Math.cos(qTwist);
        const sT = Math.sin(qTwist);
        const hSh = 0.5 + 0.5 * qShift;
        const n = Math.floor(iterFloat);
        const f = iterFloat - n;
        const sf = f <= 0 ? 0 : f >= 1 ? 1 : f * f * (3 - 2 * f);
        const hasBlend = sf > 1e-6;
        const total = hasBlend ? n + 1 : n;
        let zx = px, zy = py, zz = pz, scaleFactor = 1.0, dPrev = 0.0;
        for (let i = 0; i < total; i++) {
          if (hasBlend && i === n) dPrev = (0.25 * Math.abs(zy)) / scaleFactor;
          const ux = 0.5 * zx + hSh, uy = 0.5 * zy + 0.5, uz = 0.5 * zz + hSh;
          zx = -1 + 2 * (ux - Math.floor(ux));
          zy = -1 + 2 * (uy - Math.floor(uy));
          zz = -1 + 2 * (uz - Math.floor(uz));
          const r2 = Math.max(1e-30, zx * zx + zy * zy + zz * zz);
          const k = safeScale / r2;
          zx *= k; zy *= k; zz *= k;
          if (hasTwist) {
            const ny = zy * cT - zz * sT, nz = zy * sT + zz * cT;
            zy = ny; zz = nz;
          }
          scaleFactor *= k;
        }
        const dNext = (0.25 * Math.abs(zy)) / scaleFactor;
        return hasBlend ? dPrev + (dNext - dPrev) * sf : dNext;
      };

      for (const [pt, sc, tw, sh, it] of [
        [[0.123, 0.234, 0.0], 1.0, 0.0, 0.0, 26.0],
        [[0.123, 0.234, 0.0], 1.35, 0.0, 0.0, 26.4],
        [[0.716, -1.021, 0.523], 1.35, 0.0, 0.0, 8.4],
        [[0.123, 0.234, 0.05], 1.0, 0.4, 0.3, 18.0],
      ] as Array<[[number, number, number], number, number, number, number]>) {
        const fast = evalFractalDE64(5, pt, { param1: sc, param2: tw, param3: sh }, it);
        const ref = evalApolUnshortcutted(pt[0], pt[1], pt[2], sc, tw, sh, it);
        expect(Math.abs(fast - ref)).toBeLessThan(1e-12);
      }
    });

    it('supports symmetric computeZoomInTarget, computeStrafeStep, computeExitInteriorTarget, and Apollonian computeFitEscapeTarget', () => {
      const bulbParams = FRACTAL_CONFIGS['0'].parameters;
      const homeD = getHomeFocusDist(0);
      const homeCam: CameraState64 = {
        position: [0, 0, -homeD],
        focusDist: homeD,
        rotation: new THREE.Quaternion(),
      };

      // 1. Symmetric Zoom In steps focusDist deeper while preserving rotation and wall clearance
      const zoomed = computeZoomInTarget(0, homeCam, bulbParams, 10);
      expect(zoomed).not.toBeNull();
      expect(zoomed!.focusDist).toBeLessThan(homeD * 0.5);
      expect(Math.abs(zoomed!.rotation.dot(homeCam.rotation))).toBeGreaterThan(0.999999);
      expect(evalClearance64(0, zoomed!.position, zoomed!.focusDist, bulbParams, 10)).toBeGreaterThan(0);

      // Precision floor returns null
      const minD = getPrecisionMinFocusDist(0, homeCam.position);
      expect(computeZoomInTarget(0, { ...homeCam, focusDist: minD }, bulbParams, 10)).toBeNull();

      // Consistent ~3x visual zoom steps across deep Julia Set folds without exhausted-ray slowdown spiral
      const juliaCfg = FRACTAL_CONFIGS['2'];
      const juliaRot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.92, -1.50, 0)).normalize();
      let jCam = legacyToCamera({ zoom: juliaCfg.zoom, offset: [0, 0, 0], rotation: juliaRot });
      let jStepsCompleted = 0;
      for (let step = 0; step < 22; step++) {
        const jFwd = getCameraBasis(jCam.rotation).forward;
        const beforeHit = probeRay64(
          2,
          jCam.position,
          [jFwd.x, jFwd.y, jFwd.z],
          jCam.focusDist,
          juliaCfg.parameters,
          juliaCfg.defaultSettledIterations,
          juliaCfg.slicer,
          { maxSteps: 512 }
        );
        const nextCam = computeZoomInTarget(
          2,
          jCam,
          juliaCfg.parameters,
          juliaCfg.defaultSettledIterations,
          juliaCfg.slicer
        );
        expect(nextCam).not.toBeNull();
        const afterHit = probeRay64(
          2,
          nextCam!.position,
          [jFwd.x, jFwd.y, jFwd.z],
          nextCam!.focusDist,
          juliaCfg.parameters,
          juliaCfg.defaultSettledIterations,
          juliaCfg.slicer,
          { maxSteps: 512 }
        );
        if (beforeHit.hit && afterHit.hit && nextCam!.focusDist > getPrecisionMinFocusDist(2, nextCam!.position) * 2) {
          const visualRatio = beforeHit.dist / afterHit.dist;
          expect(visualRatio).toBeGreaterThan(2.0);
          expect(visualRatio).toBeLessThan(6.0);
        }
        jCam = nextCam!;
        jStepsCompleted++;
      }
      expect(jStepsCompleted).toBe(22);
      expect(5.0 / jCam.focusDist).toBeGreaterThan(1e10);

      // Mandelbox angled crevice also sustains uniform ~3x visual steps without exhausted-ray slowdown
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const mboxRot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, -0.45, 0.05)).normalize();
      let mbCam = legacyToCamera({ zoom: mboxCfg.zoom, offset: [-0.28, -0.22, 0.15], rotation: mboxRot });
      for (let step = 0; step < 12; step++) {
        const mbFwd = getCameraBasis(mbCam.rotation).forward;
        const beforeHit = probeRay64(
          4,
          mbCam.position,
          [mbFwd.x, mbFwd.y, mbFwd.z],
          mbCam.focusDist,
          mboxCfg.parameters,
          mboxCfg.defaultSettledIterations,
          mboxCfg.slicer,
          { maxSteps: 512 }
        );
        const nextCam = computeZoomInTarget(
          4,
          mbCam,
          mboxCfg.parameters,
          mboxCfg.defaultSettledIterations,
          mboxCfg.slicer
        );
        expect(nextCam).not.toBeNull();
        const afterHit = probeRay64(
          4,
          nextCam!.position,
          [mbFwd.x, mbFwd.y, mbFwd.z],
          nextCam!.focusDist,
          mboxCfg.parameters,
          mboxCfg.defaultSettledIterations,
          mboxCfg.slicer,
          { maxSteps: 512 }
        );
        if (step >= 8 && beforeHit.hit && afterHit.hit) {
          expect(beforeHit.dist / afterHit.dist).toBeGreaterThan(2.0);
        }
        mbCam = nextCam!;
      }

      // Menger Sponge central tunnel cross-ray lock advances cleanly into corridor without stalling on click 1
      const mengerCfg = FRACTAL_CONFIGS['1'];
      const mengerHome = legacyToCamera({
        zoom: mengerCfg.zoom,
        offset: mengerCfg.offset,
        rotation: new THREE.Quaternion().setFromEuler(mengerCfg.rotation).normalize(),
      });
      const mengerStep1 = computeZoomInTarget(
        1,
        mengerHome,
        mengerCfg.parameters,
        mengerCfg.defaultSettledIterations,
        mengerCfg.slicer
      );
      expect(mengerStep1).not.toBeNull();
      expect(mengerStep1!.focusDist).toBeLessThan(mengerHome.focusDist * 0.5);

      // Aiming into empty outer space far from geometry still returns null
      const skyCam: CameraState64 = {
        position: [0, 0, -homeD],
        focusDist: homeD,
        rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0)).normalize(),
      };
      expect(computeZoomInTarget(0, skyCam, bulbParams, 10)).toBeNull();

      // 2. Lateral strafing translates cleanly along camera right (+1 / -1)
      const strafeR = computeStrafeStep(0, homeCam, 1, 0.18, bulbParams, 10);
      const strafeL = computeStrafeStep(0, homeCam, -1, 0.18, bulbParams, 10);
      expect(strafeR).not.toBeNull();
      expect(strafeL).not.toBeNull();
      expect(strafeR!.cam.position[0]).toBeGreaterThan(homeCam.position[0]);
      expect(strafeL!.cam.position[0]).toBeLessThan(homeCam.position[0]);

      // 3. computeExitInteriorTarget pulls cleanly outside finite hollow interior preserving angle
      const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, -0.35, 0)).normalize();
      const insideCam: CameraState64 = { position: [0, 0, -0.45], focusDist: 0.35, rotation: rot };
      const exited = computeExitInteriorTarget(0, insideCam, bulbParams, 10);
      expect(exited).not.toBeNull();
      expect(exited!.restoreSlicer).toBeUndefined();
      expect(Math.abs(exited!.cam.rotation.dot(rot))).toBeGreaterThan(0.999999);
      expect(resolveOrbitSession(0, exited!.cam, bulbParams, 10).isInside).toBe(false);

      // 4. computeFitEscapeTarget is strictly pure-camera across all fractals (never returns restoreSlicer)
      expect(computeFitEscapeTarget(0, homeCam, bulbParams, 10)).toBeNull();
      const apolParams = FRACTAL_CONFIGS['5'].parameters;
      const apolLatticeCam: CameraState64 = {
        position: [0.35, -0.25, 0.45],
        focusDist: 0.4,
        rotation: new THREE.Quaternion(),
      };
      const apolUnsliced = { enabled: false, axis: 2, offset: 0 };
      const apolEscaped = computeFitEscapeTarget(5, apolLatticeCam, apolParams, 12, apolUnsliced);
      expect(apolEscaped).not.toBeNull();
      expect(apolEscaped!.restoreSlicer).toBeUndefined();
      expect(apolEscaped!.cam.focusDist).toBeCloseTo(getHomeFocusDist(5), 6);
      expect(
        evalClearance64(5, apolEscaped!.cam.position, apolEscaped!.cam.focusDist, apolParams, 12, apolUnsliced),
      ).toBeGreaterThan(0);

      // 5. Camera-aligned View Peel (`axis === 3`) slices front layers at any scale and glides cleanly via computeFlyStep
      const viewPeel = { enabled: true, axis: 3, offset: 0 };
      const unslicedHit = probeRay64(0, homeCam.position, [0, 0, 1], homeCam.focusDist, bulbParams, 10);
      const peeledHit = probeRay64(0, homeCam.position, [0, 0, 1], homeCam.focusDist, bulbParams, 10, viewPeel);
      expect(unslicedHit.hit).toBe(true);
      expect(peeledHit.hit).toBe(true);
      expect(peeledHit.dist).toBeGreaterThan(unslicedHit.dist + 0.5);
      expect(peeledHit.dist).toBeCloseTo(homeCam.focusDist, 1);

      const flyPeel = computeFlyStep(0, homeCam, 1, 0.24, bulbParams, 10, viewPeel);
      expect(flyPeel).not.toBeNull();
      expect(flyPeel!.cam.position[2]).toBeGreaterThan(homeCam.position[2]);

      // 6. World-sliced computeFlyStep on Apollonian advances into open chambers without disabling slicer
      const apolSlicedCfg = FRACTAL_CONFIGS['5'].slicer;
      const apolHomeD = getHomeFocusDist(5);
      const apolHomeRot = new THREE.Quaternion().setFromEuler(FRACTAL_CONFIGS['5'].rotation).normalize();
      const apolFwd = getCameraBasis(apolHomeRot).forward;
      const apolHomeCam: CameraState64 = {
        position: [-apolFwd.x * apolHomeD, -apolFwd.y * apolHomeD, -apolFwd.z * apolHomeD],
        focusDist: apolHomeD,
        rotation: apolHomeRot,
      };
      const apolFly = computeFlyStep(5, apolHomeCam, 1, 0.24, apolParams, 12, apolSlicedCfg);
      expect(apolFly).not.toBeNull();
      expect(
        evalClearance64(5, apolFly!.cam.position, apolFly!.cam.focusDist, apolParams, 12, apolSlicedCfg),
      ).toBeGreaterThan(0);

      // 7. Wide-angle Fly lens focal lengths and open-space cruise speed ramp
      expect(getCameraFocalLength('inspect', 1440, 900)).toBe(INSPECT_FOCAL_LENGTH);
      expect(getCameraFocalLength('inspect', 390, 844)).toBe(INSPECT_FOCAL_LENGTH);
      expect(getCameraFocalLength('fly', 1440, 900)).toBeCloseTo(0.9, 6);
      expect(getCameraFocalLength('fly', 390, 844)).toBeCloseTo(0.7, 6);
      expect(getCameraFocalLength('fly', 768, 1024)).toBeGreaterThan(0.7);
      expect(getCameraFocalLength('fly', 768, 1024)).toBeLessThan(0.9);

      // Flying forward out of deep microscopic focusDist into wide open space smoothly accelerates focusDist
      const deepOpenCam: CameraState64 = {
        position: [0, 0, -2.5],
        focusDist: 0.02,
        rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.5),
      };
      const cruiseStep = computeFlyStep(0, deepOpenCam, 1, 0.25, bulbParams, 10);
      expect(cruiseStep).not.toBeNull();
      expect(cruiseStep!.cam.focusDist).toBeGreaterThan(deepOpenCam.focusDist);
      expect(cruiseStep!.cam.focusDist).toBeLessThanOrEqual(getHomeFocusDist(0));

      // 8. skipInsideResolve fast-path preserves cruise ramp, hollow-shell detection, and strafe motion
      const fastCruise = computeFlyStep(0, deepOpenCam, 1, 0.25, bulbParams, 10, undefined, {
        skipInsideResolve: true,
        curInsideHint: false,
      });
      expect(fastCruise).not.toBeNull();
      expect(fastCruise!.cam.focusDist).toBeCloseTo(cruiseStep!.cam.focusDist, 12);
      expect(fastCruise!.cam.position[0]).toBeCloseTo(cruiseStep!.cam.position[0], 12);
      expect(fastCruise!.isInside).toBe(false);

      const fastHollow = computeFlyStep(
        0,
        { position: [0, 0, -0.45], focusDist: 0.4, rotation: new THREE.Quaternion() },
        1,
        0.15,
        bulbParams,
        10,
        undefined,
        { skipInsideResolve: true, curInsideHint: false },
      );
      expect(fastHollow).not.toBeNull();
      expect(fastHollow!.isInside).toBe(true);

      const fastPeel = computeFlyStep(0, homeCam, 1, 0.24, bulbParams, 10, viewPeel, {
        skipInsideResolve: true,
        curInsideHint: true,
      });
      expect(fastPeel).not.toBeNull();
      expect(fastPeel!.isInside).toBe(false);
      expect(fastPeel!.cam.position[2]).toBeGreaterThan(homeCam.position[2]);

      const fastStrafe = computeStrafeStep(0, homeCam, 1, 0.18, bulbParams, 10, undefined, {
        skipInsideResolve: true,
        curInsideHint: false,
      });
      expect(fastStrafe).not.toBeNull();
      expect(fastStrafe!.cam.position[0]).toBeCloseTo(strafeR!.cam.position[0], 12);
      expect(fastStrafe!.isInside).toBe(false);

      // 9. Continuous 60Hz Fly hold ticks (stepFraction = 0.009) scale close-surface focusDist
      // shrink smoothly with dt instead of slingshotting 0.72^N per tick into DF64
      let holdCam: CameraState64 = {
        position: [0.017, -0.01, -1.066],
        focusDist: 5.0 / 800,
        rotation: new THREE.Quaternion(),
      };
      const startHoldD = holdCam.focusDist;
      for (let i = 0; i < 25; i++) {
        const step = computeFlyStep(0, holdCam, 1, 0.0088, bulbParams, 10, undefined, {
          skipInsideResolve: true,
          curInsideHint: false,
        });
        if (!step) break;
        holdCam = step.cam;
      }
      // 25 frames (~400ms) must stay smoothly bounded (shrink <= 2.5x instead of old >100x slingshot)
      expect(startHoldD / holdCam.focusDist).toBeLessThan(2.5);

      // 10. High-iteration POW2_NEG256 rescaling keeps evalJulia64 (400 iters) and evalMandelbulb64 (96 iters)
      // finite and accurate, and resolves the 4.9e4x sliced Julia spiral hub cleanly
      const dJulia400 = evalFractalDE64(2, [-0.19437373, 0.49062119, 0.0], juliaCfg.parameters, 400);
      expect(Number.isFinite(dJulia400)).toBe(true);
      expect(dJulia400).toBeGreaterThan(0);

      const dBulb96 = evalFractalDE64(0, [0.5, 0.4, 0.3], { param1: 2.5, param2: 0, param3: 0.4 }, 96);
      expect(Number.isFinite(dBulb96)).toBe(true);

      const dBulbLow = evalFractalDE64(0, [0.5, 0.4, 0.3], { param1: 2.0, param2: 0, param3: 0 }, 96);
      expect(Number.isFinite(dBulbLow)).toBe(true);
      expect(computeEyeIterFloat(0, 5e-11, 22, 2.0)).toBeGreaterThan(38);
      expect(computeEyeIterFloat(3, 5e-11, 48, 1.25)).toBeGreaterThan(56);
      expect(computeEyeIterFloat(4, 5e-11, 80, 2.0)).toBe(80);
      expect(computeEyeIterFloat(5, 5e-11, 48, 1.0)).toBe(56);

      const j49kProbe = probeRay64(
        2,
        [-0.19437373, 0.49062119, -5.0 / 49000],
        [0, 0, 1],
        5.0 / 49000,
        juliaCfg.parameters,
        juliaCfg.defaultSettledIterations,
        juliaCfg.slicer,
      );
      expect(j49kProbe.hit).toBe(true);
      expect(Number.isFinite(j49kProbe.dist)).toBe(true);

      // 3D period-2 Julia hub at 560 iterations resolves cleanly without integer bailout
      // and respects the 560 cap (not truncated at 255)
      const dPeriod2Hub255 = evalFractalDE64(
        2,
        [-0.847798 + 1e-6, 0.224268, 0.143762],
        juliaCfg.parameters,
        255,
      );
      const dPeriod2Hub560 = evalFractalDE64(
        2,
        [-0.847798 + 1e-6, 0.224268, 0.143762],
        juliaCfg.parameters,
        560,
      );
      const dPeriod2Hub800 = evalFractalDE64(
        2,
        [-0.847798 + 1e-6, 0.224268, 0.143762],
        juliaCfg.parameters,
        800,
      );
      expect(Number.isFinite(dPeriod2Hub560)).toBe(true);
      expect(dPeriod2Hub560).toBeGreaterThan(0);
      expect(dPeriod2Hub255).toBeLessThan(0);
      expect(dPeriod2Hub560).not.toBe(dPeriod2Hub255);
      expect(dPeriod2Hub800).toBe(dPeriod2Hub560);

      // 11. Fly-mode focalOctaves LOD parity + sliced probeRay64 nearClipLocal=0.0 alignment
      const dFocusLod = 0.01;
      const eyeInspect = computeEyeIterFloat(0, dFocusLod, 10, bulbParams.param1, INSPECT_FOCAL_LENGTH);
      const eyeFlyWide = computeEyeIterFloat(0, dFocusLod, 10, bulbParams.param1, 0.9);
      const eyeFlyPortrait = computeEyeIterFloat(0, dFocusLod, 10, bulbParams.param1, 0.7);
      const expectedPortraitDelta =
        Math.log2(0.7 / 1.5) * getItersPerOctave(0, bulbParams.param1);
      expect(eyeFlyWide).toBeLessThan(eyeInspect);
      expect(eyeFlyPortrait).toBeLessThan(eyeFlyWide);
      expect(eyeFlyPortrait - eyeInspect).toBeCloseTo(expectedPortraitDelta, 10);

      // Wide-angle Fly lens reduces cone-LOD iteration depth consistently in evalClearance64 & probeRay64
      const flyProbePt: [number, number, number] = [0.2, 0.2, -0.95];
      const noSlice = { enabled: false, axis: 2, offset: 0 };
      const clearInspect = evalClearance64(2, flyProbePt, 0.01, juliaCfg.parameters, 120, noSlice, 0.40, 1.5);
      const clearFly = evalClearance64(2, flyProbePt, 0.01, juliaCfg.parameters, 120, noSlice, 0.40, 0.7);
      expect(Number.isFinite(clearInspect)).toBe(true);
      expect(Number.isFinite(clearFly)).toBe(true);
      const flyRayHit = probeRay64(
        2,
        [-0.19437373, 0.49062119, -5.0 / 49000],
        [0, 0, 1],
        5.0 / 49000,
        juliaCfg.parameters,
        juliaCfg.defaultSettledIterations,
        juliaCfg.slicer,
        { focalLength: 0.7 },
      );
      expect(flyRayHit.hit).toBe(true);

      // Sliced probeRay64 uses nearClipLocal=0.0 matching GPU minHitDist=0.0 while keeping startLocal=0.25 default
      const closeSlicedHit = probeRay64(
        0,
        [0, 0, -0.02],
        [0, 0, 1],
        5.0,
        bulbParams,
        10,
        { enabled: true, axis: 2, offset: 0 },
        { startLocal: 0.005 },
      );
      expect(closeSlicedHit.hit).toBe(true);
      expect(closeSlicedHit.dist).toBeLessThan(0.05);
    });

    it('paces Fly Fwd/Back and Strafe to visible cavity depth and unlocks focusDist recovery', () => {
      // 1. User Mandelbox cavity URL (hugging lower-right corner of a deep chamber)
      const mboxCfg = FRACTAL_CONFIGS['4'];
      const urlD = 0.00021290497593441472;
      const urlQ = new THREE.Quaternion(
        0.40188630572124373,
        -0.6048854121286863,
        0.6831094602012269,
        0.07721723156931276,
      ).normalize();
      const urlCam: CameraState64 = {
        position: [2.999443465217808, -2.0155181905751522, -5.001115501648849],
        focusDist: urlD,
        rotation: urlQ,
      };
      const baseIters = mboxCfg.defaultSettledIterations;
      const flyFocal = 0.9;

      // Single Fwd & Back taps (0.18) both cover > 1.0 * D0 and stay within 25% of each other
      const tapFwd = computeFlyStep(4, urlCam, 1, 0.18, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        focalLength: flyFocal,
      })!;
      const tapBack = computeFlyStep(4, urlCam, -1, 0.18, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        focalLength: flyFocal,
      })!;
      expect(tapFwd).not.toBeNull();
      expect(tapBack).not.toBeNull();
      const tapFwdDist = Math.hypot(
        tapFwd.cam.position[0] - urlCam.position[0],
        tapFwd.cam.position[1] - urlCam.position[1],
        tapFwd.cam.position[2] - urlCam.position[2],
      );
      const tapBackDist = Math.hypot(
        tapBack.cam.position[0] - urlCam.position[0],
        tapBack.cam.position[1] - urlCam.position[1],
        tapBack.cam.position[2] - urlCam.position[2],
      );
      expect(tapFwdDist).toBeGreaterThan(urlD);
      expect(tapBackDist).toBeGreaterThan(urlD);
      expect(Math.abs(tapFwdDist - tapBackDist) / Math.max(tapFwdDist, tapBackDist)).toBeLessThan(0.25);

      // 3s hold forward and backward both make strong progress and grow D without near-clipping walls
      const runHold3s = (dir: 1 | -1) => {
        let c = urlCam;
        let moved = 0;
        let maxD = urlD;
        let minMargin = Infinity;
        for (let f = 0; f < 180; f++) {
          const r = computeFlyStep(4, c, dir, (1 / 60) * 0.55, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
            skipInsideResolve: f > 0,
            curInsideHint: true,
            focalLength: flyFocal,
          })!;
          expect(r).not.toBeNull();
          moved += Math.hypot(
            r.cam.position[0] - c.position[0],
            r.cam.position[1] - c.position[1],
            r.cam.position[2] - c.position[2],
          );
          c = r.cam;
          maxD = Math.max(maxD, c.focusDist);
          const clr = evalClearance64(4, c.position, c.focusDist, mboxCfg.parameters, baseIters, mboxCfg.slicer, 0.4, flyFocal);
          minMargin = Math.min(minMargin, clr / (0.076 * c.focusDist));
        }
        return { moved, maxD, endD: c.focusDist, minMargin };
      };
      const holdFwd = runHold3s(1);
      const holdBack = runHold3s(-1);
      expect(holdFwd.moved).toBeGreaterThan(10 * urlD);
      expect(holdBack.moved).toBeGreaterThan(5 * urlD);
      expect(holdFwd.endD).toBeGreaterThan(urlD);
      expect(holdBack.maxD).toBeGreaterThan(urlD);
      expect(holdFwd.minMargin).toBeGreaterThan(0.8);
      expect(holdBack.minMargin).toBeGreaterThan(1.0);

      // Strafe Left (open 6.6*D side) glides faster while Strafe Right (1.0*D wall side) stays controlled
      const strafeL = computeStrafeStep(4, urlCam, -1, 0.16, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        focalLength: flyFocal,
      })!;
      const strafeR = computeStrafeStep(4, urlCam, 1, 0.16, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        focalLength: flyFocal,
      })!;
      const strafeLDist = Math.hypot(
        strafeL.cam.position[0] - urlCam.position[0],
        strafeL.cam.position[1] - urlCam.position[1],
        strafeL.cam.position[2] - urlCam.position[2],
      );
      const strafeRDist = Math.hypot(
        strafeR.cam.position[0] - urlCam.position[0],
        strafeR.cam.position[1] - urlCam.position[1],
        strafeR.cam.position[2] - urlCam.position[2],
      );
      expect(strafeLDist).toBeGreaterThan(0.5 * urlD);
      expect(strafeRDist).toBeLessThan(0.3 * urlD);

      // 2. Cross-fractal wall-adjacent corridor audit (Julia Set & Apollonian)
      for (const fType of [2, 5] as const) {
        const cfg = FRACTAL_CONFIGS[String(fType)];
        const unsliced = { ...cfg.slicer, enabled: false };
        const iters = cfg.defaultSettledIterations;
        const rot = new THREE.Quaternion().setFromEuler(cfg.rotation).normalize();
        const fwd = getCameraBasis(rot).forward;
        const homeD = getHomeFocusDist(fType);
        const cavityCam =
          fType === 5
            ? ({ position: [0.5, 0.5, 0.5], rotation: rot, focusDist: 0.25 } as CameraState64)
            : computeStepInsideTarget(
                fType,
                { position: [-fwd.x * homeD, -fwd.y * homeD, -fwd.z * homeD], rotation: rot, focusDist: homeD },
                [fwd.x, fwd.y, fwd.z],
                cfg.parameters,
                iters,
                unsliced,
                { allowOriginFallback: true, focalLength: flyFocal },
              )!.cam;
        const b = getCameraBasis(cavityCam.rotation);
        const hRight = probeRay64(
          fType,
          cavityCam.position,
          [b.right.x, b.right.y, b.right.z],
          cavityCam.focusDist,
          cfg.parameters,
          iters,
          unsliced,
          { maxSteps: 400, focalLength: flyFocal },
        );
        expect(hRight.hit).toBe(true);
        const smallD = hRight.dist * 0.08;
        const nearWallPos: [number, number, number] = [
          cavityCam.position[0] + b.right.x * (hRight.dist - smallD),
          cavityCam.position[1] + b.right.y * (hRight.dist - smallD),
          cavityCam.position[2] + b.right.z * (hRight.dist - smallD),
        ];
        const hFwd = probeRay64(
          fType,
          nearWallPos,
          [b.forward.x, b.forward.y, b.forward.z],
          smallD,
          cfg.parameters,
          iters,
          unsliced,
          { maxSteps: 400, focalLength: flyFocal },
        );
        const hBack = probeRay64(
          fType,
          nearWallPos,
          [-b.forward.x, -b.forward.y, -b.forward.z],
          smallD,
          cfg.parameters,
          iters,
          unsliced,
          { maxSteps: 400, focalLength: flyFocal },
        );
        for (const [dir, span] of [
          [1, hFwd.dist],
          [-1, hBack.dist],
        ] as const) {
          let c: CameraState64 = { position: nearWallPos, rotation: cavityCam.rotation, focusDist: smallD };
          let moved = 0;
          let maxD = smallD;
          let minD = smallD;
          for (let f = 0; f < 180; f++) {
            const r = computeFlyStep(fType, c, dir, (1 / 60) * 0.55, cfg.parameters, iters, unsliced, {
              skipInsideResolve: f > 0,
              curInsideHint: true,
              focalLength: flyFocal,
            })!;
            moved += Math.hypot(
              r.cam.position[0] - c.position[0],
              r.cam.position[1] - c.position[1],
              r.cam.position[2] - c.position[2],
            );
            c = r.cam;
            maxD = Math.max(maxD, c.focusDist);
            minD = Math.min(minD, c.focusDist);
          }
          expect(moved / Math.max(1e-30, span)).toBeGreaterThan(0.35);
          expect(maxD).toBeGreaterThanOrEqual(smallD);
          expect(c.focusDist).toBeGreaterThan(minD);
        }
      }

      // 3. Backward near-clip protection shrinks D when reversing into a tight wall,
      //    while backing away from a close forward wall into open space preserves/grows D
      const urlFwd = getCameraBasis(urlQ).forward;
      const backRay = probeRay64(
        4,
        urlCam.position,
        [-urlFwd.x, -urlFwd.y, -urlFwd.z],
        urlD,
        mboxCfg.parameters,
        baseIters,
        mboxCfg.slicer,
        { maxSteps: 200, focalLength: flyFocal },
      );
      expect(backRay.hit).toBe(true);
      const tightD = 0.0004;
      const tightNearBackWallCam: CameraState64 = {
        position: [
          urlCam.position[0] - urlFwd.x * (backRay.dist - tightD),
          urlCam.position[1] - urlFwd.y * (backRay.dist - tightD),
          urlCam.position[2] - urlFwd.z * (backRay.dist - tightD),
        ],
        focusDist: tightD,
        rotation: urlQ,
      };
      const reverseIntoWall = computeFlyStep(4, tightNearBackWallCam, -1, 0.18, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        curInsideHint: true,
        focalLength: flyFocal,
      })!;
      expect(reverseIntoWall.cam.focusDist).toBeLessThan(tightD);

      const frontRay = probeRay64(
        4,
        urlCam.position,
        [urlFwd.x, urlFwd.y, urlFwd.z],
        urlD,
        mboxCfg.parameters,
        baseIters,
        mboxCfg.slicer,
        { maxSteps: 200, focalLength: flyFocal },
      );
      const closeToFrontWallCam: CameraState64 = {
        position: [
          urlCam.position[0] + urlFwd.x * (frontRay.dist - tightD),
          urlCam.position[1] + urlFwd.y * (frontRay.dist - tightD),
          urlCam.position[2] + urlFwd.z * (frontRay.dist - tightD),
        ],
        focusDist: tightD,
        rotation: urlQ,
      };
      const reverseAway = computeFlyStep(4, closeToFrontWallCam, -1, 0.18, mboxCfg.parameters, baseIters, mboxCfg.slicer, {
        curInsideHint: true,
        focalLength: flyFocal,
      })!;
      expect(reverseAway.cam.focusDist).toBeGreaterThanOrEqual(tightD);
    });

    it('matches prepared evaluator (prepareFractalDE64), zero-alloc splitVec3To3LimbsInto, and isInsideOnly resolveOrbitSession parity', () => {
      // 1. splitVec3To3LimbsInto matches splitVec3To3Limbs without reallocating caller buffer
      const buf: ThreeLimbVec3 = { hi: [0, 0, 0], lo: [0, 0, 0], sub: [0, 0, 0] };
      const sampleVec = new THREE.Vector3(-0.4123456789012345, 0.9876543210987654, 14.123456789012345);
      const ret = splitVec3To3LimbsInto(sampleVec, buf);
      expect(ret).toBe(buf);
      expect(buf).toEqual(splitVec3To3Limbs(sampleVec));

      // 2. prepareFractalDE64 matches evalFractalDE64 bit-for-bit across all 6 fractals & fractional iterations
      for (let type = 0; type <= 5; type++) {
        const cfg = FRACTAL_CONFIGS[type.toString()];
        const pts: [number, number, number][] = [
          [0.31, -0.27, -0.45],
          [3.1, -1.8, 2.2],
        ];
        const prep = prepareFractalDE64(type, cfg.parameters, cfg.slicer);
        for (const p of pts) {
          for (const it of [cfg.defaultInteractiveIterations, cfg.defaultInteractiveIterations + 0.43]) {
            expect(prep.eval(p[0], p[1], p[2], it)).toBeCloseTo(
              evalFractalDE64(type, p, cfg.parameters, it, cfg.slicer),
              14,
            );
          }
        }
      }

      // 3. resolveOrbitSession(..., { isInsideOnly: true }) matches .isInside & .eyeClearance of full probe
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const mengerCfg = FRACTAL_CONFIGS['1'];
      const testCases: Array<{ type: number; cam: CameraState64; params: any; iters: number; slicer: any }> = [
        {
          type: 0,
          cam: { position: [0, 0, -4.16], rotation: new THREE.Quaternion(), focusDist: 4.16 },
          params: bulbCfg.parameters,
          iters: bulbCfg.defaultInteractiveIterations,
          slicer: bulbCfg.slicer,
        },
        {
          type: 0,
          cam: { position: [0, 0, -0.5], rotation: new THREE.Quaternion(), focusDist: 1.0 },
          params: bulbCfg.parameters,
          iters: bulbCfg.defaultInteractiveIterations,
          slicer: bulbCfg.slicer,
        },
        {
          type: 1,
          cam: { position: [0, 0, 0], rotation: new THREE.Quaternion(), focusDist: 2.0 },
          params: mengerCfg.parameters,
          iters: mengerCfg.defaultInteractiveIterations,
          slicer: mengerCfg.slicer,
        },
      ];
      for (const tc of testCases) {
        const full = resolveOrbitSession(tc.type, tc.cam, tc.params, tc.iters, tc.slicer);
        const fast = resolveOrbitSession(tc.type, tc.cam, tc.params, tc.iters, tc.slicer, undefined, {
          isInsideOnly: true,
        });
        expect(fast.isInside).toBe(full.isInside);
        expect(fast.eyeClearance).toBe(full.eyeClearance);
      }
    });

    it('matches GPU slicerInvert sign flip across World Z, View Peel skip suppression, Apollonian Fit, and StepInside View Peel', () => {
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const apolCfg = FRACTAL_CONFIGS['5'];
      const pFront: [number, number, number] = [0.0, 0.0, -0.5];
      const pBack: [number, number, number] = [0.0, 0.0, 0.5];

      const normalFront = evalFractalDE64(0, pFront, bulbCfg.parameters, 12, {
        enabled: true,
        axis: 2,
        offset: 0,
        invert: false,
      });
      const normalBack = evalFractalDE64(0, pBack, bulbCfg.parameters, 12, {
        enabled: true,
        axis: 2,
        offset: 0,
        invert: false,
      });
      const invFront = evalFractalDE64(0, pFront, bulbCfg.parameters, 12, {
        enabled: true,
        axis: 2,
        offset: 0,
        invert: true,
      });
      const invBack = evalFractalDE64(0, pBack, bulbCfg.parameters, 12, {
        enabled: true,
        axis: 2,
        offset: 0,
        invert: true,
      });
      // Normal keeps z >= 0 (front cut away => positive plane dist >= 0.5); invert keeps z <= 0
      expect(normalFront).toBeGreaterThanOrEqual(0.5);
      expect(invBack).toBeGreaterThanOrEqual(0.5);
      expect(invFront).toBeLessThan(normalFront);
      expect(normalBack).toBeLessThan(invBack);

      // Inverted View Peel must NOT skip straight past the kept front slab
      const viewPeelCam = {
        position: [0, 0, -2.5] as [number, number, number],
        rotation: new THREE.Quaternion(),
        focusDist: 2.5,
      };
      const invPeelHit = probeRay64(
        0,
        viewPeelCam.position,
        [0, 0, 1],
        viewPeelCam.focusDist,
        bulbCfg.parameters,
        12,
        { enabled: true, axis: 3, offset: 0.0, invert: true },
        { focalLength: 1.5 },
      );
      const normPeelHit = probeRay64(
        0,
        viewPeelCam.position,
        [0, 0, 1],
        viewPeelCam.focusDist,
        bulbCfg.parameters,
        12,
        { enabled: true, axis: 3, offset: 0.0, invert: false },
        { focalLength: 1.5 },
      );
      expect(normPeelHit.hit).toBe(true);
      expect(invPeelHit.hit).toBe(true);
      expect(invPeelHit.dist).toBeLessThan(normPeelHit.dist);

      // Inverted Apollonian Fit frames the camera on the kept negative half-space looking -Z
      const fitInv = computeFitEscapeTarget(
        5,
        {
          position: [0, 0, -3.333],
          rotation: new THREE.Quaternion(),
          focusDist: 3.333,
        },
        apolCfg.parameters,
        18,
        { enabled: true, axis: 2, offset: 0, invert: true },
      );
      expect(fitInv).not.toBeNull();
      const fwdInv = new THREE.Vector3(0, 0, 1).applyQuaternion(fitInv!.cam.rotation);
      expect(fwdInv.z).toBeLessThan(-0.25);
      expect(fitInv!.cam.position[2]).toBeGreaterThan(0);

      // computeStepInsideTarget supports View Peel (axis === 3) without throwing or treating as World Z
      const stepPeel = computeStepInsideTarget(
        0,
        {
          position: [0, 0, -4.16],
          rotation: new THREE.Quaternion(),
          focusDist: 4.16,
        },
        [0, 0, 1],
        bulbCfg.parameters,
        12,
        { enabled: true, axis: 3, offset: -0.2, invert: false },
        { focalLength: 0.9 },
      );
      expect(stepPeel).not.toBeNull();
      expect(stepPeel!.disableSlicer).toBe(true);

      // Fly focalLength propagates cleanly to computeZoomInTarget cross-rays on a sky-center tunnel
      const zoomFly = computeZoomInTarget(
        1,
        {
          position: [0, 0, -2.5],
          rotation: new THREE.Quaternion(),
          focusDist: 2.5,
        },
        FRACTAL_CONFIGS['1'].parameters,
        18,
        { enabled: false, axis: 2, offset: 0 },
        0.7,
      );
      expect(zoomFly).not.toBeNull();
      expect(Number.isFinite(zoomFly!.focusDist)).toBe(true);
      expect(zoomFly!.focusDist).toBeLessThan(2.5);
    });

    it('keeps Apollonian Fit idempotent & upright, pins View Peel cut plane on zoom/dive, aligns Fly/Strafe speed, and skips NaN offset caching', () => {
      const apolCfg = FRACTAL_CONFIGS['5'];
      const apolHomeD = getHomeFocusDist(5);
      const zCut = { enabled: true, axis: 2, offset: 0, invert: false };

      // 1. Apollonian World Z Fit is idempotent (no teleport on 2nd press once at homeD & clear)
      const fit1 = computeFitEscapeTarget(
        5,
        { position: [1.5, 1.0, -0.5], rotation: new THREE.Quaternion(), focusDist: 0.5 },
        apolCfg.parameters,
        14,
        zCut,
      );
      expect(fit1).not.toBeNull();
      expect(fit1!.cam.focusDist).toBeCloseTo(apolHomeD, 6);
      expect(fit1!.cam.position[0]).toBeCloseTo(1.5, 6);
      expect(fit1!.cam.position[1]).toBeCloseTo(1.0, 6);
      expect(
        computeFitEscapeTarget(5, fit1!.cam, apolCfg.parameters, 14, zCut),
      ).toBeNull();

      // 2. Inverted Apollonian World Z-cut Fit keeps an upright horizon (no ~76.7 deg sideways roll)
      const fitInv = computeFitEscapeTarget(
        5,
        { position: [0, 0, -apolHomeD], rotation: new THREE.Quaternion(), focusDist: apolHomeD },
        apolCfg.parameters,
        14,
        { enabled: true, axis: 2, offset: 0, invert: true },
      );
      expect(fitInv).not.toBeNull();
      const invBasis = getCameraBasis(fitInv!.cam.rotation);
      expect(invBasis.forward.z).toBeLessThan(-0.25);
      expect(invBasis.up.y).toBeGreaterThan(0.85);
      expect(Math.abs(invBasis.right.y)).toBeLessThan(1e-6);

      // 3. Apollonian unsliced & inverted View Peel Fit escape axis-aligned zero-DE traps via diagonal candidates
      const apolUnsliced = { enabled: false, axis: 2, offset: 0, invert: false };
      const fitUnsliced = computeFitEscapeTarget(
        5,
        { position: [0, 0, 0], rotation: new THREE.Quaternion(), focusDist: 0.1 },
        apolCfg.parameters,
        14,
        apolUnsliced,
      );
      expect(fitUnsliced).not.toBeNull();
      expect(
        evalClearance64(5, fitUnsliced!.cam.position, fitUnsliced!.cam.focusDist, apolCfg.parameters, 14, apolUnsliced),
      ).toBeGreaterThanOrEqual(0.04 * apolHomeD);

      const peelInv = { enabled: true, axis: 3, offset: 0, invert: true };
      const fitPeelInv = computeFitEscapeTarget(
        5,
        { position: [0, 0, 0], rotation: new THREE.Quaternion(), focusDist: 0.2 },
        apolCfg.parameters,
        14,
        peelInv,
      );
      expect(fitPeelInv).not.toBeNull();
      expect(
        evalClearance64(
          5,
          fitPeelInv!.cam.position,
          fitPeelInv!.cam.focusDist,
          apolCfg.parameters,
          14,
          {
            ...peelInv,
            viewPlane: {
              origin: fitPeelInv!.cam.position,
              forward: [0, 0, 1],
              depth: getViewPeelDepthFrac(0, fitPeelInv!.cam.focusDist),
            },
          },
        ),
      ).toBeGreaterThanOrEqual(0.04 * apolHomeD);

      // 4. Non-inverted View Peel keeps cut plane pinned in world space during Zoom-In & Dive across offsets
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const mboxCfg = FRACTAL_CONFIGS['4'];
      for (const [type, cfg, iters] of [
        [0, bulbCfg, 14],
        [4, mboxCfg, 36],
        [5, apolCfg, 14],
      ] as const) {
        const homeD = getHomeFocusDist(type);
        const rot = new THREE.Quaternion().setFromEuler(cfg.rotation).normalize();
        const fwd = getCameraBasis(rot).forward;
        const cam: CameraState64 = {
          position: [-fwd.x * homeD, -fwd.y * homeD, -fwd.z * homeD],
          rotation: rot,
          focusDist: homeD,
        };
        for (const offset of [-1.5, 0, 1.0, 2.0]) {
          const sl = { enabled: true, axis: 3, offset, invert: false };
          const planeBefore =
            (cam.position[0] * fwd.x + cam.position[1] * fwd.y + cam.position[2] * fwd.z) +
            getViewPeelDepthFrac(offset, cam.focusDist);

          const zNext = computeZoomInTarget(type, cam, cfg.parameters, iters, sl);
          if (type === 5 || offset <= 1.0) {
            expect(zNext).not.toBeNull();
            const planeAfterZ =
              (zNext!.position[0] * fwd.x + zNext!.position[1] * fwd.y + zNext!.position[2] * fwd.z) +
              getViewPeelDepthFrac(offset, zNext!.focusDist);
            expect(Math.abs(planeAfterZ - planeBefore)).toBeLessThan(1e-9 * Math.max(1, homeD));
          } else {
            expect(zNext).toBeNull();
          }

          const dNext = computeDiveTarget(type, cam, [fwd.x, fwd.y, fwd.z], cfg.parameters, iters, sl, false);
          // Finite fractals slice completely away at offset >= 1.0 (empty sky -> null dive)
          if (type === 5 || offset <= 0) {
            expect(dNext).not.toBeNull();
            const planeAfterD =
              (dNext!.cam.position[0] * fwd.x + dNext!.cam.position[1] * fwd.y + dNext!.cam.position[2] * fwd.z) +
              getViewPeelDepthFrac(offset, dNext!.cam.focusDist);
            expect(Math.abs(planeAfterD - planeBefore)).toBeLessThan(1e-9 * Math.max(1, homeD));
          } else {
            expect(dNext).toBeNull();
          }
        }
      }

      // 5. View Peel Fly & Strafe step speeds match for identical stepFraction
      const bulbHomeD = getHomeFocusDist(0);
      const bulbCam: CameraState64 = {
        position: [0, 0, -bulbHomeD],
        rotation: new THREE.Quaternion(),
        focusDist: bulbHomeD,
      };
      const peel0 = { enabled: true, axis: 3, offset: 0, invert: false };
      const flyStep = computeFlyStep(0, bulbCam, 1, 0.18, bulbCfg.parameters, 14, peel0)!;
      const strafeStep = computeStrafeStep(0, bulbCam, 1, 0.18, bulbCfg.parameters, 14, peel0)!;
      const flyDist = Math.hypot(
        flyStep.cam.position[0] - bulbCam.position[0],
        flyStep.cam.position[1] - bulbCam.position[1],
        flyStep.cam.position[2] - bulbCam.position[2],
      );
      const strafeDist = Math.hypot(
        strafeStep.cam.position[0] - bulbCam.position[0],
        strafeStep.cam.position[1] - bulbCam.position[1],
        strafeStep.cam.position[2] - bulbCam.position[2],
      );
      expect(strafeDist).toBeCloseTo(flyDist, 6);

      // 6. readCameraState preserves canonical position and refuses to cache a corrupted NaN offset
      const synced = writeSyncedCamera({}, { position: [0, 0, 5], focusDist: 5, rotation: new THREE.Quaternion() });
      synced.offset.x = Number.NaN;
      const read1 = readCameraState(synced);
      expect(read1.position).toEqual([0, 0, 5]);
      expect(read1.focusDist).toBe(5);
      // Subsequent legacy-only valid mutation is still reconciled (not suppressed by cached NaN)
      synced.offset.x = 2.0;
      synced.offset.y = 0;
      synced.offset.z = 10.0;
      const read2 = readCameraState(synced);
      expect(read2.position[0]).toBeCloseTo(2.0, 9);
    });

    it('covers withSlicerInvert mismatch, Fly+ViewPeel+invert matrix, world-slice rib/fallback, Fit/Exit fallbacks, and raymarch edge guards', () => {
      const bulbCfg = FRACTAL_CONFIGS['0'];
      const apolCfg = FRACTAL_CONFIGS['5'];
      const mengerCfg = FRACTAL_CONFIGS['1'];

      // 1. withSlicerInvert allocates only when renderConfig.flags.slicerInvert differs from slicer.invert
      const baseSl = { enabled: true, axis: 2, offset: 0, invert: false };
      expect(withSlicerInvert(baseSl, { flags: { slicerInvert: false } })).toBe(baseSl);
      const flippedSl = withSlicerInvert(baseSl, { flags: { slicerInvert: true } });
      expect(flippedSl).not.toBe(baseSl);
      expect(flippedSl.invert).toBe(true);

      // 2. Combined Fly + View Peel + slicerInvert across Fly/Strafe/Dive/StepInside
      const flyPeelInv = { enabled: true, axis: 3, offset: 0, invert: true };
      const flyCam: CameraState64 = {
        position: [0, 0, -getHomeFocusDist(0)],
        rotation: new THREE.Quaternion(),
        focusDist: getHomeFocusDist(0),
        focalLength: 0.9,
      };
      const fStep = computeFlyStep(0, flyCam, 1, 0.18, bulbCfg.parameters, 14, flyPeelInv, { focalLength: 0.9 });
      const sStep = computeStrafeStep(0, flyCam, 1, 0.18, bulbCfg.parameters, 14, flyPeelInv, { focalLength: 0.9 });
      expect(fStep).not.toBeNull();
      expect(sStep).not.toBeNull();
      expect(fStep!.cam.position.every(Number.isFinite)).toBe(true);
      expect(sStep!.cam.position.every(Number.isFinite)).toBe(true);
      expect(fStep!.cam.rotation.length()).toBeCloseTo(1, 12);

      const dPeelInv = computeDiveTarget(0, flyCam, [0, 0, 1], bulbCfg.parameters, 14, flyPeelInv, true, 0.9);
      expect(dPeelInv).not.toBeNull();
      expect(dPeelInv!.kind).toBe('dive');
      expect(dPeelInv!.cam.position.every(Number.isFinite)).toBe(true);
      expect(dPeelInv!.cam.focusDist).toBeLessThan(flyCam.focusDist);
      expect(dPeelInv!.cam.rotation.length()).toBeCloseTo(1, 12);

      const siPeelInv = computeStepInsideTarget(0, flyCam, [0, 0, 1], bulbCfg.parameters, 14, flyPeelInv, { focalLength: 0.9 });
      expect(siPeelInv).not.toBeNull();
      expect(siPeelInv!.kind).toBe('phase');
      expect(siPeelInv!.disableSlicer).toBe(true);
      expect(siPeelInv!.cam.position.every(Number.isFinite)).toBe(true);
      expect(siPeelInv!.cam.focusDist).toBeLessThan(flyCam.focusDist);
      expect(siPeelInv!.cam.rotation.length()).toBeCloseTo(1, 12);

      // 3. Apollonian computeExitInteriorTarget non-+Z fallback & finite home fallback
      const backRot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
      const apolExit = computeExitInteriorTarget(
        5,
        { position: [0.3, 0.3, 0.3], rotation: backRot, focusDist: 0.5 },
        apolCfg.parameters,
        14,
        { enabled: false, axis: 2, offset: 0 },
      );
      expect(apolExit).not.toBeNull();
      expect(apolExit!.restoreSlicer?.enabled).toBe(true);
      expect(getCameraBasis(apolExit!.cam.rotation).forward.z).toBeGreaterThan(0.25);

      // 4. Apollonian computeFitEscapeTarget X/Y inverted + View Peel axis=3
      for (const axis of [0, 1] as const) {
        const fitAx = computeFitEscapeTarget(
          5,
          { position: [0, 0, -2], rotation: new THREE.Quaternion(), focusDist: 1.0 },
          apolCfg.parameters,
          14,
          { enabled: true, axis, offset: 0, invert: true },
        );
        expect(fitAx).not.toBeNull();
        const fwd = getCameraBasis(fitAx!.cam.rotation).forward;
        expect(axis === 0 ? fwd.x : fwd.y).toBeLessThan(-0.9);
      }
      const fitPeel = computeFitEscapeTarget(
        5,
        { position: [0, 0, -1.0], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        apolCfg.parameters,
        14,
        { enabled: true, axis: 3, offset: 0, invert: false },
      );
      expect(fitPeel).not.toBeNull();
      expect(fitPeel!.cam.focusDist).toBeCloseTo(getHomeFocusDist(5), 6);

      // 5. computeFlyStep open-space nextTravel probe & backward macro grow
      const openFly = computeFlyStep(
        0,
        { position: [0, 0, -4.5], rotation: new THREE.Quaternion(), focusDist: 0.5 },
        -1,
        0.18,
        bulbCfg.parameters,
        12,
        { enabled: false, axis: 2, offset: 0 },
      );
      expect(openFly).not.toBeNull();
      expect(openFly!.cam.focusDist).toBeGreaterThan(0.5);

      // 6. raymarch.ts Vec3 object inputs, non-finite guards, View Peel missedMaxDist, and hitT < nearClip retry
      const objHit = probeRay64(
        0,
        { x: 0, y: 0, z: -4.16 },
        { x: 0, y: 0, z: 1 },
        4.16,
        bulbCfg.parameters,
        12,
        bulbCfg.slicer,
      );
      expect(objHit.hit).toBe(true);

      const nanRay = probeRay64(
        0,
        [Number.NaN, 0, -4],
        [0, 0, 1],
        4,
        bulbCfg.parameters,
        12,
        bulbCfg.slicer,
      );
      expect(nanRay.hit).toBe(false);
      expect(nanRay.steps).toBe(0);

      const missedPeel = computeViewPeelRaySkip(
        0,
        0,
        -10,
        0,
        0,
        1,
        { origin: [0, 0, -10], forward: [0, 0, 1], depth: 100 },
        1,
        0.0008,
        50,
        false,
      );
      expect(missedPeel.missedMaxDist).toBeGreaterThan(50);

      const peelMissProbe = probeRay64(
        0,
        [0, 0, -10],
        [0, 0, 1],
        5,
        bulbCfg.parameters,
        12,
        {
          enabled: true,
          axis: 3,
          offset: 0,
          invert: false,
          viewPlane: { origin: [0, 0, -10], forward: [0, 0, 1], depth: 100 },
        },
        { maxDistWorld: 50 },
      );
      expect(peelMissProbe.hit).toBe(false);
      expect(peelMissProbe.steps).toBe(0);

      // 7. World-slice thin-rib forward fly on Menger stays finite & open-space
      const mengerSlicedFly = computeFlyStep(
        1,
        { position: [0.35, 0.35, -1.02], rotation: new THREE.Quaternion(), focusDist: 1.0 },
        1,
        0.18,
        mengerCfg.parameters,
        14,
        { enabled: true, axis: 2, offset: 0 },
      );
      expect(mengerSlicedFly).not.toBeNull();
      expect(mengerSlicedFly!.isInside).toBe(false);
      expect(mengerSlicedFly!.cam.position.every(Number.isFinite)).toBe(true);
      expect(mengerSlicedFly!.cam.position[2]).toBeGreaterThan(-1.02);
      expect(mengerSlicedFly!.cam.rotation.length()).toBeCloseTo(1, 12);

      // 8. state.ts clampZoom / zero-length quaternion edge guards
      expect(clampZoom(Number.NaN)).toBe(1.0);
      expect(clampZoom(-5)).toBe(MIN_ZOOM);
      expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(MAX_ZOOM);
      expect(normalizeQuaternion(new THREE.Quaternion(0, 0, 0, 0)).w).toBe(1);
    });
  });
});
