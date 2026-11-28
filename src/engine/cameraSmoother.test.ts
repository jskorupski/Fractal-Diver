/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { CameraSmoother, resolveTargetCamera } from './cameraSmoother';

describe('CameraSmoother & resolveTargetCamera', () => {
  it('resolves canonical and legacy camera props and sanitizes non-finite inputs', () => {
    const rot = new THREE.Quaternion(0, 0, 0, 1);
    const canonical = resolveTargetCamera({
      cameraPosition: [1, 2, 3],
      focusDist: 4.5,
      rotation: rot,
    });
    expect(canonical.position).toEqual([1, 2, 3]);
    expect(canonical.focusDist).toBe(4.5);

    const fallback = resolveTargetCamera(
      {
        cameraPosition: [Number.NaN, 0, -2],
        focusDist: 2.5,
        zoom: 2.0,
        offset: new THREE.Vector3(0, 0, 0),
        rotation: rot,
      },
      [0, 0, -3],
    );
    expect(fallback.position).toEqual([0, 0, -3]);
    expect(fallback.focusDist).toBe(2.5);

    const legacy = resolveTargetCamera({
      zoom: 2.0,
      offset: new THREE.Vector3(0, 0, 0),
      rotation: rot,
    });
    expect(legacy.focusDist).toBe(2.5);
    expect(legacy.position[2]).toBeCloseTo(-2.5, 6);
  });

  it('interpolates pure orbital rotation along a constant-radius Chasles circular arc', () => {
    const R = 5.0 / 1.2;
    const rot0 = new THREE.Quaternion();
    const rot90 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);

    const smoother = new CameraSmoother({
      fractalType: 0,
      cameraPosition: [0, 0, -R],
      focusDist: R,
      rotation: rot0,
      focalLength: 1.5,
    });

    for (let i = 0; i < 10; i++) {
      const prepared = smoother.prepareFrame({
        fractalType: 0,
        cameraPosition: [-R, 0, 0],
        focusDist: R,
        rotation: rot90,
        focalLength: 1.5,
      });
      expect(prepared.isStillSmoothing).toBe(true);
      const frame = smoother.advanceFrame(
        prepared,
        { isInteracting: true, interactionType: 1 },
        0.025,
      );
      const radius = Math.hypot(frame.position[0], frame.position[1], frame.position[2]);
      expect(Math.abs(radius - R) / R).toBeLessThan(1e-5);
    }
  });

  it('disables circular arc until converged after wallSlideId increments and applies macro backoff on cameraJumpId', () => {
    const rot0 = new THREE.Quaternion();
    const rot45 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4);
    const smoother = new CameraSmoother({
      fractalType: 0,
      cameraPosition: [0, 0, -0.0004],
      focusDist: 0.0004,
      rotation: rot0,
      cameraJumpId: 0,
      wallSlideId: 0,
    });

    // wallSlideId bump sets disableArcUntilConverged and restores once converged
    const slidePrep = smoother.prepareFrame({
      fractalType: 0,
      cameraPosition: [-0.0002, 0, -0.0003],
      focusDist: 0.0004,
      rotation: rot45,
      wallSlideId: 1,
    });
    smoother.advanceFrame(slidePrep, { isInteracting: true, interactionType: 1, wallSlideId: 1 }, 0.016);
    expect(smoother.disableArcUntilConverged).toBe(true);

    // Programmatic macro jump from 0.0004 to 33.33 triggers 1.35x backoff
    const jumpPrep = smoother.prepareFrame({
      fractalType: 0,
      cameraPosition: [0, 0, -33.33],
      focusDist: 33.33,
      rotation: rot0,
      cameraJumpId: 1,
    });
    expect(smoother.smoothedFocusDist).toBeCloseTo(33.33 * 1.35, 3);
    const jumped = smoother.advanceFrame(jumpPrep, { isInteracting: false, interactionType: 0 }, 0.016);
    expect(jumped.rawMode).toBe(0);
  });

  it('applies cross-fractal macro backoff when switching fractals from deep zoom', () => {
    const smoother = new CameraSmoother({
      fractalType: 0,
      cameraPosition: [0, 0, -5e-8],
      focusDist: 5e-8,
      rotation: new THREE.Quaternion(),
    });
    expect(smoother.precisionMode).toBe(1);

    const prep = smoother.prepareFrame({
      fractalType: 1,
      cameraPosition: [0, 0, -5],
      focusDist: 5,
      rotation: new THREE.Quaternion(),
    });
    expect(smoother.precisionMode).toBe(0);
    expect(smoother.smoothedFocusDist).toBeCloseTo(5 * 1.35, 5);
    const frame = smoother.advanceFrame(prep, { isInteracting: false, interactionType: 0 }, 0.016);
    expect(frame.rawMode).toBe(0);
  });
});
