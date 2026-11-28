/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { INSPECT_FOCAL_LENGTH, cameraToLegacy } from '../camera/state';
import {
  type ViewportBounds,
  computeOrbitSensitivity,
  createStaticLookSession,
  projectScreenToRay,
  resolveDiveWithInterior,
  stepContextAwareOrbit,
  stepDepthLockedPan,
  stepPowersOfTenZoom,
} from './kinematics';

const VIEWPORT: ViewportBounds = {
  left: 0,
  top: 0,
  width: 1280,
  height: 720,
  hasRealRect: true,
};

function makeBulbView(pos: [number, number, number] = [0, 0, -5 / 1.2], focusDist = 5 / 1.2) {
  const cfg = FRACTAL_CONFIGS['0'];
  const rot = new THREE.Quaternion();
  return {
    ...cameraToLegacy({ position: pos, rotation: rot, focusDist }),
    position: pos,
    focusDist,
    parameters: { qualityOffset: 0, ...cfg.parameters },
    slicer: { ...cfg.slicer },
  };
}

describe('interaction/kinematics', () => {
  it('projects viewport coordinates to normalized rays with synthetic/lastPointer fallback', () => {
    const q = new THREE.Quaternion();
    const centerRay = projectScreenToRay(640, 360, VIEWPORT, q, INSPECT_FOCAL_LENGTH);
    expect(centerRay.x).toBeCloseTo(0, 12);
    expect(centerRay.y).toBeCloseTo(0, 12);
    expect(centerRay.z).toBeCloseTo(1, 12);

    const rightRay = projectScreenToRay(1280, 360, VIEWPORT, q, INSPECT_FOCAL_LENGTH);
    expect(rightRay.x).toBeGreaterThan(0.45);
    expect(rightRay.length()).toBeCloseTo(1, 12);

    const syntheticFallback = projectScreenToRay(
      0,
      0,
      VIEWPORT,
      q,
      INSPECT_FOCAL_LENGTH,
      { x: 960, y: 180 },
      true,
    );
    const explicit = projectScreenToRay(960, 180, VIEWPORT, q, INSPECT_FOCAL_LENGTH);
    expect(syntheticFallback.distanceTo(explicit)).toBeLessThan(1e-12);
  });

  it('computes orbit sensitivity and static look sessions cleanly', () => {
    const cam = {
      position: [0, 0, -3] as [number, number, number],
      rotation: new THREE.Quaternion(),
      focusDist: 3,
    };
    const look = createStaticLookSession(cam, true);
    expect(look.mode).toBe('look');
    expect(look.pivotDist).toBe(0);
    expect(look.isInside).toBe(true);

    const mouseSens = computeOrbitSensitivity(look, VIEWPORT, 'mouse', 1.0, INSPECT_FOCAL_LENGTH);
    const touchSens = computeOrbitSensitivity(look, VIEWPORT, 'touch', 1.0, INSPECT_FOCAL_LENGTH);
    expect(touchSens).toBeGreaterThan(mouseSens);
    expect(
      computeOrbitSensitivity(look, VIEWPORT, 'mouse', 2.0, INSPECT_FOCAL_LENGTH),
    ).toBeCloseTo(mouseSens * 2.0, 12);
  });

  it('performs pointer-centered Powers-of-Ten zoom without pushback and respects injected deps', () => {
    const probeSpy = vi.fn(() => ({ hit: true, dist: 3.0, steps: 12, exhausted: false }));
    const view = makeBulbView();

    const zoomedIn = stepPowersOfTenZoom({
      current: view,
      fractalType: 0,
      rawDelta: 0.25,
      pointerX: 640,
      pointerY: 360,
      isSyntheticEvent: false,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      deps: { probeRay64: probeSpy },
    });
    expect(probeSpy).toHaveBeenCalled();
    expect(zoomedIn.focusDist).toBeLessThan(view.focusDist);
    expect(zoomedIn.position[2]).toBeGreaterThan(view.position[2]);

    const zoomedOut = stepPowersOfTenZoom({
      current: zoomedIn,
      fractalType: 0,
      rawDelta: -0.25,
      pointerX: 640,
      pointerY: 360,
      isSyntheticEvent: false,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      deps: { probeRay64: probeSpy },
    });
    expect(zoomedOut.focusDist).toBeGreaterThan(zoomedIn.focusDist);
  });

  it('locks pan depth on first step and computes 1:1 depth-locked camera-plane motion', () => {
    const view = makeBulbView();
    const first = stepDepthLockedPan({
      current: view,
      fractalType: 0,
      dx: 100,
      dy: -50,
      pointerX: 640,
      pointerY: 360,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      panDepth: null,
      lastPointerPos: null,
    });
    expect(first.panDepth).not.toBeNull();
    expect(first.view.position[0]).toBeLessThan(0);
    expect(first.view.position[1]).toBeLessThan(0);

    const second = stepDepthLockedPan({
      current: first.view,
      fractalType: 0,
      dx: 100,
      dy: 0,
      pointerX: 740,
      pointerY: 360,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      panDepth: first.panDepth,
      lastPointerPos: null,
    });
    expect(second.panDepth).toBe(first.panDepth);
    expect(second.view.position[0]).toBeLessThan(first.view.position[0]);
  });

  it('short-circuits Fly-mode orbit to zero-ray static look and resolves dives cleanly', () => {
    const orbitSpy = vi.fn();
    const view = makeBulbView();

    const flyRes = stepContextAwareOrbit({
      current: view,
      fractalType: 0,
      dx: 40,
      dy: -20,
      inputKind: 'mouse',
      viewport: VIEWPORT,
      focalLength: 0.9,
      orbitSession: null,
      navMode: 'fly',
      wasInside: false,
      sessionUpSign: 1,
      deps: { resolveOrbitSession: orbitSpy },
    });
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(flyRes.session?.mode).toBe('look');
    expect(flyRes.view.position).toEqual(view.position);

    const diveRes = resolveDiveWithInterior({
      viewObj: view,
      fractalType: 0,
      clientX: 640,
      clientY: 360,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      navMode: 'inspect',
    });
    expect(diveRes).not.toBeNull();
    expect(diveRes!.dive.kind).toBe('dive');
    expect(diveRes!.dive.cam.focusDist).toBeLessThan(view.focusDist);

    const farSkyView = makeBulbView([0, 0, -25], 5 / 1.2);
    const skyDive = resolveDiveWithInterior({
      viewObj: farSkyView,
      fractalType: 0,
      clientX: 10,
      clientY: 10,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      navMode: 'inspect',
    });
    expect(skyDive).toBeNull();
  });
});
