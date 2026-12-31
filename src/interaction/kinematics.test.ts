/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { FRACTAL_CONFIGS } from '../constants/fractals';
import { INSPECT_FOCAL_LENGTH, type OrbitSessionResult, cameraToLegacy } from '../camera/state';
import { getPrecisionMinFocusDist } from '../math/precision';
import {
  type ViewportBounds,
  canReuseStickyOrbitSession,
  computeOrbitSensitivity,
  createStaticLookSession,
  createStickyOrbitRecord,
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

  it('creates and validates sticky exterior orbit records across safe reuse and invalidation conditions', () => {
    const cam = {
      position: [0, 0, -2.5] as [number, number, number],
      rotation: new THREE.Quaternion(),
      focusDist: 2.0,
    };
    const surfaceSession = {
      mode: 'surface' as const,
      anchor: [0, 0, -0.5] as [number, number, number],
      isInside: false,
      pivotDist: 2.0,
      refDepth: 2.0,
      nearDepth: 2.0,
      eyeClearance: 1.0,
      macroWeight: 0,
    };
    const params = { param1: 1, param2: 0, param3: 0 };
    const slicer = { enabled: true, axis: 2, offset: 0 };

    const record = createStickyOrbitRecord(surfaceSession, cam, params, slicer);
    expect(record).not.toBeNull();
    expect(canReuseStickyOrbitSession(record, cam, params, slicer)).toBe(true);

    // Rejects interior/look modes
    expect(
      createStickyOrbitRecord({ ...surfaceSession, mode: 'cavity', isInside: true }, cam, params, slicer),
    ).toBeNull();
    expect(createStickyOrbitRecord(createStaticLookSession(cam, false), cam, params, slicer)).toBeNull();

    // Invalidates on zoom change, external position jump, param/slicer edit, and off-axis drift (< 0.75 dot)
    expect(canReuseStickyOrbitSession(record, { ...cam, focusDist: 1.9 }, params, slicer)).toBe(false);
    expect(canReuseStickyOrbitSession(record, { ...cam, position: [0.2, 0, -2.5] }, params, slicer)).toBe(
      false,
    );
    expect(
      canReuseStickyOrbitSession(record, cam, { ...params, param1: 1.2 }, slicer),
    ).toBe(false);
    expect(
      canReuseStickyOrbitSession(record, cam, params, { ...slicer, axis: 3 }),
    ).toBe(false);
    expect(
      canReuseStickyOrbitSession(record, cam, params, { ...slicer, invert: true }),
    ).toBe(false);
    // Rejects degenerate zero-distance anchor and exceeded pivotDist tolerance (> 0.65)
    expect(
      canReuseStickyOrbitSession(
        { ...record!, session: { ...record!.session, anchor: [...cam.position] } },
        cam,
        params,
        slicer,
      ),
    ).toBe(false);
    expect(
      canReuseStickyOrbitSession(
        { ...record!, session: { ...record!.session, anchor: [0, 0, -2.5 + 4.0] } },
        cam,
        params,
        slicer,
      ),
    ).toBe(false);
    const turnedFar = {
      ...cam,
      rotation: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 3),
    };
    expect(canReuseStickyOrbitSession(record, turnedFar, params, slicer)).toBe(false);

    // stepContextAwareOrbit reuses stickyOrbit directly when orbitSession is null (zero resolveOrbit calls)
    const resolveSpy = vi.fn();
    const bulbView = makeBulbView(cam.position, cam.focusDist);
    bulbView.slicer = { ...slicer };
    bulbView.parameters = { qualityOffset: 0, ...params };
    const stickyStep = stepContextAwareOrbit({
      current: bulbView,
      fractalType: 0,
      dx: 30,
      dy: -10,
      inputKind: 'mouse',
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      orbitSession: null,
      stickyOrbit: record,
      navMode: 'inspect',
      wasInside: false,
      sessionUpSign: 1,
      deps: { resolveOrbitSession: resolveSpy },
    });
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(stickyStep.session?.anchor).toEqual(record!.session.anchor);
  });

  it('preserves surface anchor during grazing wall-slides on sliced Apollonian, recovers on reverse, and re-anchors on deep block', () => {
    const apolCfg = FRACTAL_CONFIGS['5'];
    // Camera near the Z=0 slice plane looking slightly downward toward an anchor ahead in +Z:
    // pitching (+dy) swings the eye toward Z=0, triggering slice wall-glide on grazing contact.
    const startPos: [number, number, number] = [0.2, 0.2, -0.075];
    const startRot = new THREE.Quaternion();
    const startFocusDist = 1.0;
    const initView = {
      ...cameraToLegacy({ position: startPos, rotation: startRot, focusDist: startFocusDist }),
      position: startPos,
      focusDist: startFocusDist,
      parameters: { qualityOffset: 0, ...apolCfg.parameters },
      slicer: { ...apolCfg.slicer },
    };

    const initialSession: OrbitSessionResult = {
      mode: 'surface',
      anchor: [0.2, 0.2, 0.425],
      isInside: false,
      pivotDist: 0.5,
      refDepth: 0.5,
      nearDepth: 0.5,
      eyeClearance: 0.075,
      macroWeight: 0,
    };

    // Graze into Z=0 slice plane: +dy swings eye Z toward 0 (blocked by slicer cushion)
    let curView = initView;
    let curSession: OrbitSessionResult = initialSession;
    let sawSlide = false;
    for (let i = 0; i < 6; i++) {
      const step = stepContextAwareOrbit({
        current: curView,
        fractalType: 5,
        dx: 0,
        dy: 45,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: curSession,
        navMode: 'inspect',
        wasInside: false,
        sessionUpSign: 1,
      });
      curView = step.view;
      curSession = step.session!;
      if (step.didWallSlide) sawSlide = true;
    }
    expect(sawSlide).toBe(true);
    // Anchor must remain fixed (non-destructive during recoverable graze) and idealPosition diverges from blocked camera pos
    expect(curSession.anchor).toEqual(initialSession.anchor);
    expect(curSession.idealPosition).toBeDefined();
    expect(
      Math.hypot(
        curSession.idealPosition![0] - curView.position[0],
        curSession.idealPosition![1] - curView.position[1],
        curSession.idealPosition![2] - curView.position[2],
      ),
    ).toBeGreaterThan(1e-3);

    // Reverse drag (-dy x 6 steps): recovers smoothly back to the original starting camera position!
    for (let i = 0; i < 6; i++) {
      const step = stepContextAwareOrbit({
        current: curView,
        fractalType: 5,
        dx: 0,
        dy: -45,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: curSession,
        navMode: 'inspect',
        wasInside: false,
        sessionUpSign: 1,
      });
      curView = step.view;
      curSession = step.session!;
    }
    expect(
      Math.hypot(
        curView.position[0] - startPos[0],
        curView.position[1] - startPos[1],
        curView.position[2] - startPos[2],
      ),
    ).toBeLessThan(0.01);

    // Deep block beyond maxRecoverDist gracefully re-anchors onto the new view axis
    const deepBlocked = stepContextAwareOrbit({
      current: initView,
      fractalType: 5,
      dx: 0,
      dy: 600,
      inputKind: 'mouse',
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      orbitSession: initialSession,
      navMode: 'inspect',
      wasInside: false,
      sessionUpSign: 1,
    });
    expect(deepBlocked.didWallSlide).toBe(true);
    expect(deepBlocked.session!.anchor).not.toEqual(initialSession.anchor);
    expect(deepBlocked.session!.idealPosition).toEqual(deepBlocked.view.position);

    // Cavity mode also tracks idealPosition across grazing wall contact and recovers on reverse
    let cavView = initView;
    let cavSession: OrbitSessionResult = {
      ...initialSession,
      mode: 'cavity',
      isInside: true,
    };
    let cavSlid = false;
    for (let i = 0; i < 6; i++) {
      const step = stepContextAwareOrbit({
        current: cavView,
        fractalType: 5,
        dx: 0,
        dy: 45,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: cavSession,
        navMode: 'inspect',
        wasInside: true,
        sessionUpSign: 1,
      });
      cavView = step.view;
      cavSession = step.session!;
      if (step.didWallSlide) cavSlid = true;
    }
    expect(cavSlid).toBe(true);
    for (let i = 0; i < 6; i++) {
      const step = stepContextAwareOrbit({
        current: cavView,
        fractalType: 5,
        dx: 0,
        dy: -45,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: cavSession,
        navMode: 'inspect',
        wasInside: true,
        sessionUpSign: 1,
      });
      cavView = step.view;
      cavSession = step.session!;
    }
    expect(
      Math.hypot(
        cavView.position[0] - startPos[0],
        cavView.position[1] - startPos[1],
        cavView.position[2] - startPos[2],
      ),
    ).toBeLessThan(0.01);
  });

  it('skips redundant resolveOrbitSession in resolveDiveWithInterior when deep cavity scan already proved isInside', () => {
    const bulbCfg = FRACTAL_CONFIGS['0'];
    // Standing close to the Mandelbulb crust at D=0.4 enters the deep cavity scan (deepCand)
    // which already verified isInside: true, so resolveDiveWithInterior skips re-probing.
    const view = {
      ...cameraToLegacy({
        position: [0, 0, -1.22],
        rotation: new THREE.Quaternion(),
        focusDist: 0.4,
      }),
      position: [0, 0, -1.22] as [number, number, number],
      focusDist: 0.4,
      parameters: { qualityOffset: 0, ...bulbCfg.parameters },
      slicer: { ...bulbCfg.slicer },
    };
    const resolveSpy = vi.fn();
    const res = resolveDiveWithInterior({
      viewObj: view,
      fractalType: 0,
      clientX: 640,
      clientY: 360,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      navMode: 'fly',
      deps: { resolveOrbitSession: resolveSpy },
    });
    expect(res).not.toBeNull();
    expect(res!.dive.kind).toBe('phase');
    expect(res!.isInside).toBe(true);
    expect(resolveSpy).not.toHaveBeenCalled();
  });

  it('shrinks lagging idealPosition error when reversing away from a wall and strips out-of-bounds idealPosition in StickyOrbitRecord', () => {
    const view = makeBulbView([0, 0, -2], 2.0);
    const cavSession: OrbitSessionResult = {
      mode: 'cavity',
      anchor: [0, 0, 0],
      isInside: true,
      pivotDist: 2.0,
      refDepth: 2.0,
      nearDepth: 2.0,
      eyeClearance: 0.5,
      macroWeight: 0,
      idealPosition: [0.4, 0, -2],
    };
    const r1 = stepContextAwareOrbit({
      current: view,
      fractalType: 0,
      dx: 20,
      dy: 0,
      inputKind: 'mouse',
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      orbitSession: cavSession,
      navMode: 'inspect',
      wasInside: true,
      sessionUpSign: 1,
      deps: { resolveOrbitSession: () => cavSession },
    });
    const err1 = Math.hypot(
      r1.session!.idealPosition![0] - r1.view.position[0],
      r1.session!.idealPosition![1] - r1.view.position[1],
      r1.session!.idealPosition![2] - r1.view.position[2],
    );
    expect(err1).toBeLessThan(0.32);

    const r2 = stepContextAwareOrbit({
      current: r1.view,
      fractalType: 0,
      dx: 20,
      dy: 0,
      inputKind: 'mouse',
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      orbitSession: r1.session!,
      navMode: 'inspect',
      wasInside: true,
      sessionUpSign: 1,
      deps: { resolveOrbitSession: () => cavSession },
    });
    const err2 = Math.hypot(
      r2.session!.idealPosition![0] - r2.view.position[0],
      r2.session!.idealPosition![1] - r2.view.position[1],
      r2.session!.idealPosition![2] - r2.view.position[2],
    );
    expect(err2).toBeLessThan(err1 - 0.08);

    // StickyOrbitRecord keeps bounded valid idealPosition, strips non-finite / out-of-bounds idealPosition
    const boundedSurface: OrbitSessionResult = {
      mode: 'surface',
      anchor: [0, 0, 0],
      isInside: false,
      pivotDist: 2.0,
      refDepth: 2.0,
      nearDepth: 2.0,
      eyeClearance: 0.5,
      macroWeight: 0,
      idealPosition: [0, 0, -1.6],
    };
    expect(
      createStickyOrbitRecord(boundedSurface, view, view.parameters, view.slicer)?.session.idealPosition,
    ).toEqual([0, 0, -1.6]);
    expect(
      createStickyOrbitRecord(
        { ...boundedSurface, idealPosition: [0, 0, 5.0] },
        view,
        view.parameters,
        view.slicer,
      )?.session.idealPosition,
    ).toBeUndefined();
    expect(
      createStickyOrbitRecord(
        { ...boundedSurface, idealPosition: [NaN, 0, -1.6] },
        view,
        view.parameters,
        view.slicer,
      )?.session.idealPosition,
    ).toBeUndefined();
  });

  it('guards non-finite/null inputs, clamps partial precision zoom & slicer rollback, and preserves 1e10x drift stability', () => {
    const view = makeBulbView();

    // Non-finite dx/dy & null viewObj guards
    expect(
      stepDepthLockedPan({
        current: view,
        fractalType: 0,
        dx: Number.NaN,
        dy: 10,
        pointerX: 640,
        pointerY: 360,
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        panDepth: 2.0,
        lastPointerPos: null,
      }).view,
    ).toBe(view);

    expect(
      stepContextAwareOrbit({
        current: view,
        fractalType: 0,
        dx: 10,
        dy: Number.POSITIVE_INFINITY,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: null,
        navMode: 'inspect',
        wasInside: false,
        sessionUpSign: 1,
      }).view,
    ).toBe(view);

    expect(
      resolveDiveWithInterior({
        viewObj: null,
        fractalType: 0,
        clientX: 640,
        clientY: 360,
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        lastPointerPos: null,
        navMode: 'inspect',
      }),
    ).toBeNull();

    // Partial precision clamp scaling on zoom-in just above precisionMinD
    const nearMinD = getPrecisionMinFocusDist(0, [0, 0, -1.104]);
    const aboveMinView = makeBulbView([0, 0, -1.104 - nearMinD * 1.15], nearMinD * 1.15);
    const clampedZoom = stepPowersOfTenZoom({
      current: aboveMinView,
      fractalType: 0,
      rawDelta: 1.5,
      pointerX: 640,
      pointerY: 360,
      isSyntheticEvent: false,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
      deps: { probeRay64: () => ({ hit: true, dist: nearMinD * 1.15, steps: 8, exhausted: false }) },
    });
    expect(clampedZoom.focusDist).toBeGreaterThanOrEqual(nearMinD);
    expect(Number.isFinite(clampedZoom.position[2])).toBe(true);

    // Near-wall slicer zoom rollback: starting just in front of z=0 cut plane never crosses z>=0
    const slicedNear = makeBulbView([0, 0, -0.002], 1.0);
    slicedNear.slicer = { enabled: true, axis: 2, offset: 0 };
    const rolled = stepPowersOfTenZoom({
      current: slicedNear,
      fractalType: 0,
      rawDelta: 0.4,
      pointerX: 640,
      pointerY: 360,
      isSyntheticEvent: false,
      viewport: VIEWPORT,
      focalLength: INSPECT_FOCAL_LENGTH,
      lastPointerPos: null,
    });
    expect(rolled.position[2]).toBeLessThan(0);

    // Deep 1e10x multi-step orbit + pan + zoom loop preserves finite coords & unit quaternion
    let deepView = makeBulbView([0.05, 0.05, -0.9854886466 - 5e-10], 5e-10);
    for (let i = 0; i < 6; i++) {
      const orb = stepContextAwareOrbit({
        current: deepView,
        fractalType: 0,
        dx: i % 2 === 0 ? 18 : -18,
        dy: i % 2 === 0 ? 10 : -10,
        inputKind: 'mouse',
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        orbitSession: null,
        navMode: 'inspect',
        wasInside: false,
        sessionUpSign: 1,
      });
      deepView = orb.view;
      const pan = stepDepthLockedPan({
        current: deepView,
        fractalType: 0,
        dx: i % 2 === 0 ? 12 : -12,
        dy: i % 2 === 0 ? -8 : 8,
        pointerX: 640,
        pointerY: 360,
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        panDepth: null,
        lastPointerPos: null,
      });
      deepView = pan.view;
      deepView = stepPowersOfTenZoom({
        current: deepView,
        fractalType: 0,
        rawDelta: i % 2 === 0 ? 0.08 : -0.08,
        pointerX: 640,
        pointerY: 360,
        isSyntheticEvent: false,
        viewport: VIEWPORT,
        focalLength: INSPECT_FOCAL_LENGTH,
        lastPointerPos: null,
      });
    }
    expect(deepView.position.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(deepView.focusDist)).toBe(true);
    expect(deepView.rotation.length()).toBeCloseTo(1.0, 12);
    expect(deepView.focusDist).toBeGreaterThan(1e-12);
    expect(deepView.focusDist).toBeLessThan(1e-7);
  });
});
