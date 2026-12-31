/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  MAX_F32_FALLBACK_ZOOM,
  MAX_SPLIT_F32_FALLBACK_DPR,
  MAX_SPLIT_F32_FALLBACK_ZOOM,
  PerformanceController,
  resolveEffectiveMinInteractiveSteps,
} from './engine/performanceController';
import { FRACTAL_DEFINITIONS, getFractalDefinition, isValidFractalId } from './fractals/catalog';
import {
  DEFAULT_RENDER_CONFIG,
  RENDER_CONFIG_BOUNDS,
  type RenderConfig,
  clampRenderConfig,
  diffRenderConfig,
  renderConfigEquals,
} from './renderConfig/types';
import {
  MAX_FOCUS_DIST,
  MIN_FOCUS_DIST,
  applyCameraUpdate,
  computeFlyStep,
  computePrecisionMode,
  computeRollStep,
  computeStrafeStep,
  getCameraFocalLength,
  getHomeFocusDist,
  withSlicerInvert,
} from './utils/cpuFractalDE';
import { isSplitDf64Kernel } from './utils/dpr';
import type { Df64KernelMode, GpuTierId } from './utils/gpuTier';
import {
  MAX_VIEW_HASH_LENGTH,
  MAX_WAYPOINTS,
  type ViewNavMode,
  type ViewParameters,
  type ViewSlicer,
  type ViewWaypoint,
  createWaypoint,
  decodeViewHash,
  encodeViewHash,
  formatScaleReadout,
  pushWaypoint,
} from './utils/viewHistory';

interface SimView {
  position: [number, number, number];
  focusDist: number;
  rotation: THREE.Quaternion;
  parameters: ViewParameters;
  slicer: ViewSlicer;
  renderConfig: RenderConfig;
  navMode: ViewNavMode;
}

const SEEDS = [0x5f3759df, 0x13579bdf, 0x2468ace1, 0x9e3779b9] as const;
const ACTIONS_PER_SEED = 250;
const GPU_TIERS: readonly GpuTierId[] = ['desktop-high', 'mobile-high', 'mobile-low'];
const DF64_KERNELS: readonly (Df64KernelMode | null)[] = ['fma', 'split', null];

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randRange(rng: () => number, lo: number, hi: number): number {
  return lo + (hi - lo) * rng();
}

function randInt(rng: () => number, lo: number, hiInclusive: number): number {
  return lo + Math.floor(rng() * (hiInclusive - lo + 1));
}

function randHex(rng: () => number): string {
  const n = Math.floor(rng() * 0x1000000);
  return `#${n.toString(16).padStart(6, '0')}`;
}

function cloneRenderConfig(rc: RenderConfig): RenderConfig {
  return {
    lighting: { ...rc.lighting, keyDir: [...rc.lighting.keyDir] },
    material: { ...rc.material },
    atmosphere: { ...rc.atmosphere },
    flags: { ...rc.flags },
  };
}

function makeDefaultSimView(fractalType: number): SimView {
  const def = getFractalDefinition(fractalType);
  const focusDist = 5.0 / def.defaults.zoom;
  return {
    position: [def.defaults.offset[0], def.defaults.offset[1], def.defaults.offset[2] - focusDist],
    focusDist,
    rotation: new THREE.Quaternion()
      .setFromEuler(
        new THREE.Euler(
          def.defaults.rotationTuple[0],
          def.defaults.rotationTuple[1],
          def.defaults.rotationTuple[2],
        ),
      )
      .normalize(),
    parameters: {
      qualityOffset: 0,
      param1: def.defaults.parameters.param1,
      param2: def.defaults.parameters.param2,
      param3: def.defaults.parameters.param3,
      baseColor: def.defaults.parameters.baseColor,
      accentColor: def.defaults.parameters.accentColor,
    },
    slicer: { ...def.defaults.slicer },
    renderConfig: cloneRenderConfig(DEFAULT_RENDER_CONFIG),
    navMode: 'inspect',
  };
}

function decodeHashPayloadJson(hash: string): Record<string, unknown> {
  const b64url = hash.replace(/^#v=/, '');
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function assertFiniteVec3(v: readonly [number, number, number], ctx: string): void {
  expect(Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]), ctx).toBe(true);
}

function assertUnitQuat(q: THREE.Quaternion | readonly [number, number, number, number], ctx: string): void {
  const x = Array.isArray(q) ? q[0] : (q as THREE.Quaternion).x;
  const y = Array.isArray(q) ? q[1] : (q as THREE.Quaternion).y;
  const z = Array.isArray(q) ? q[2] : (q as THREE.Quaternion).z;
  const w = Array.isArray(q) ? q[3] : (q as THREE.Quaternion).w;
  const len = Math.hypot(x, y, z, w);
  expect(Number.isFinite(len) && Math.abs(len - 1) < 1e-6, `${ctx} len=${len}`).toBe(true);
}

function assertValidSimView(fractalType: number, view: SimView, ctx: string): void {
  expect(isValidFractalId(fractalType), `${ctx} fractalType=${fractalType}`).toBe(true);
  assertFiniteVec3(view.position, `${ctx} position`);
  expect(Number.isFinite(view.focusDist), `${ctx} focusDist finite`).toBe(true);
  expect(view.focusDist, `${ctx} focusDist min`).toBeGreaterThanOrEqual(MIN_FOCUS_DIST);
  expect(view.focusDist, `${ctx} focusDist max`).toBeLessThanOrEqual(MAX_FOCUS_DIST);
  assertUnitQuat(view.rotation, `${ctx} rotation`);
  expect(view.navMode === 'inspect' || view.navMode === 'fly', `${ctx} navMode`).toBe(true);
  expect([0, 1, 2, 3], `${ctx} slicer.axis`).toContain(view.slicer.axis);
  expect(Number.isFinite(view.slicer.offset), `${ctx} slicer.offset`).toBe(true);
  expect(view.slicer.offset, `${ctx} slicer.offset min`).toBeGreaterThanOrEqual(-2);
  expect(view.slicer.offset, `${ctx} slicer.offset max`).toBeLessThanOrEqual(2);
  expect(typeof view.renderConfig.flags.slicerInvert, `${ctx} slicerInvert bool`).toBe('boolean');
  expect(Number.isFinite(view.parameters.param1), `${ctx} param1`).toBe(true);
  expect(Number.isFinite(view.parameters.param2), `${ctx} param2`).toBe(true);
  expect(Number.isFinite(view.parameters.param3), `${ctx} param3`).toBe(true);
}

describe('campaign deterministic cross-subsystem fuzz', () => {
  it('maintains invariants across 4 seeds x 250 combinatorial state transitions', () => {
    for (const seed of SEEDS) {
      const rng = makeRng(seed);
      const views: Record<number, SimView> = {};
      for (const def of FRACTAL_DEFINITIONS) {
        views[def.id] = makeDefaultSimView(def.id);
      }

      let activeType = 0;
      let precisionRegime: 0 | 1 = 0;
      let undoStack: ViewWaypoint[] = [];
      let redoStack: ViewWaypoint[] = [];

      let tierId: GpuTierId = GPU_TIERS[randInt(rng, 0, GPU_TIERS.length - 1)];
      let df64Kernel: Df64KernelMode | null = DF64_KERNELS[randInt(rng, 0, DF64_KERNELS.length - 1)];
      let isInteracting = false;
      let nowMs = 1000;
      let cameraJumpId = 0;

      const controller = new PerformanceController(activeType, isInteracting, {
        tierId,
        df64Kernel,
        maxInteractiveDpr: tierId.startsWith('mobile') ? 1.0 : 1.5,
        minInteractiveScale: 0.375,
        minSettledScale: 0.5,
        maxTileCount: 16,
        allowInteractiveF32Fallback: true,
        isDeepZoom: false,
        zoom: 1,
        precisionDemand: 1,
        cameraJumpId,
      });

      const snapshotWaypoint = (): ViewWaypoint => {
        const cur = views[activeType];
        return createWaypoint(activeType, {
          position: cur.position,
          focusDist: cur.focusDist,
          rotation: cur.rotation,
          parameters: cur.parameters,
          slicer: cur.slicer,
          renderConfig: cur.renderConfig,
          navMode: cur.navMode,
        });
      };

      const recordHistory = () => {
        undoStack = pushWaypoint(undoStack, snapshotWaypoint());
        redoStack = [];
        expect(undoStack.length, `seed=0x${seed.toString(16)} undo cap`).toBeLessThanOrEqual(MAX_WAYPOINTS);
      };

      const restoreWaypoint = (wp: ViewWaypoint) => {
        activeType = wp.fractalType;
        views[activeType] = {
          position: [wp.position[0], wp.position[1], wp.position[2]],
          focusDist: wp.focusDist,
          rotation: new THREE.Quaternion(
            wp.rotation[0],
            wp.rotation[1],
            wp.rotation[2],
            wp.rotation[3],
          ).normalize(),
          parameters: { ...wp.parameters },
          slicer: { ...wp.slicer },
          renderConfig: wp.renderConfig
            ? cloneRenderConfig(wp.renderConfig)
            : cloneRenderConfig(DEFAULT_RENDER_CONFIG),
          navMode: wp.navMode === 'fly' ? 'fly' : 'inspect',
        };
      };

      for (let step = 0; step < ACTIONS_PER_SEED; step++) {
        const ctx = `seed=0x${seed.toString(16)} step=${step} world=${activeType}`;
        const view = views[activeType];
        const roll = rng();

        if (roll < 0.12) {
          // 1. Fractal switch (0..5)
          const nextType = randInt(rng, 0, FRACTAL_DEFINITIONS.length - 1);
          if (nextType !== activeType) {
            recordHistory();
            activeType = nextType;
            cameraJumpId += 1;
          }
        } else if (roll < 0.28) {
          // 2. Zoom sweep (1x - 1e12x) + precision hysteresis + scale readout
          recordHistory();
          const exp10 = randRange(rng, 0, 12);
          const zoom = Math.pow(10, exp10);
          const focusDist = Math.max(MIN_FOCUS_DIST, Math.min(MAX_FOCUS_DIST, 5.0 / zoom));
          const updated = applyCameraUpdate(view, {
            position: view.position,
            focusDist,
            rotation: view.rotation,
          });
          view.focusDist = updated.focusDist;
          view.position = updated.position;
          view.rotation = updated.rotation;

          precisionRegime = computePrecisionMode(view.position, updated.zoom, precisionRegime);
          expect(precisionRegime === 0 || precisionRegime === 1, `${ctx} precisionRegime`).toBe(true);
          const readout = formatScaleReadout(view.focusDist);
          expect(Number.isFinite(readout.zoom) && Number.isFinite(readout.log10Zoom), `${ctx} readout finite`).toBe(true);
          expect(readout.progress, `${ctx} readout progress`).toBeGreaterThanOrEqual(0);
          expect(readout.progress, `${ctx} readout progress`).toBeLessThanOrEqual(1);
          expect(readout.zoomLabel.length, `${ctx} readout label`).toBeGreaterThan(0);
        } else if (roll < 0.41) {
          // 3. Inspect <-> Fly toggle + occasional CPU Fly/Strafe/Roll step
          recordHistory();
          view.navMode = view.navMode === 'fly' ? 'inspect' : 'fly';
          const focal = getCameraFocalLength(view.navMode, 844, 390);
          expect(Number.isFinite(focal) && focal > 0, `${ctx} focalLength`).toBe(true);

          if (rng() < 0.45) {
            const sl = withSlicerInvert(view.slicer, view.renderConfig);
            expect(Boolean(sl.invert), `${ctx} withSlicerInvert parity`).toBe(view.renderConfig.flags.slicerInvert);
            const dirSign: 1 | -1 = rng() < 0.5 ? 1 : -1;
            const kind = rng();
            if (kind < 0.4) {
              const moved = computeFlyStep(activeType, view, dirSign, 0.12, view.parameters, 10, sl, {
                focalLength: focal,
                skipInsideResolve: true,
              });
              if (moved) {
                assertFiniteVec3(moved.cam.position, `${ctx} flyStep`);
                assertUnitQuat(moved.cam.rotation, `${ctx} flyStep rot`);
                view.position = moved.cam.position;
                view.focusDist = moved.cam.focusDist;
                view.rotation = moved.cam.rotation;
              }
            } else if (kind < 0.75) {
              const strafed = computeStrafeStep(activeType, view, dirSign, 0.12, view.parameters, 10, sl, {
                focalLength: focal,
                skipInsideResolve: true,
              });
              if (strafed) {
                assertFiniteVec3(strafed.cam.position, `${ctx} strafeStep`);
                view.position = strafed.cam.position;
                view.focusDist = strafed.cam.focusDist;
              }
            } else {
              const rolled = computeRollStep(view, dirSign, 0.12);
              assertUnitQuat(rolled.rotation, `${ctx} rollStep`);
              view.rotation = rolled.rotation;
            }
          }
        } else if (roll < 0.54) {
          // 4. Slicer axis 0..3 + enabled + offset + invert
          recordHistory();
          view.slicer = {
            enabled: rng() < 0.65,
            axis: randInt(rng, 0, 3),
            offset: Math.max(-2, Math.min(2, Number(randRange(rng, -2.5, 2.5).toFixed(3)))),
          };
          view.renderConfig = {
            ...view.renderConfig,
            flags: {
              ...view.renderConfig.flags,
              slicerInvert: rng() < 0.5,
            },
          };
          const syncedSl = withSlicerInvert(view.slicer, view.renderConfig);
          expect(Boolean(syncedSl.invert), `${ctx} synced slicerInvert`).toBe(view.renderConfig.flags.slicerInvert);
        } else if (roll < 0.66) {
          // 5. RenderConfig tweaks (incl. occasional out-of-bounds / NaN injection)
          recordHistory();
          const injectBad = rng() < 0.15;
          const clamped = clampRenderConfig({
            lighting: {
              keyDir: injectBad
                ? [0, 0, 0]
                : [randRange(rng, -1, 1), randRange(rng, -1, 1), randRange(rng, -1, 1)],
              keyIntensity: injectBad ? Number.NaN : randRange(rng, -0.5, 5.0),
              fillIntensity: randRange(rng, 0, 4.5),
              ambient: randRange(rng, 0, 2.5),
              specPower: randRange(rng, 0, 300),
              specStrength: randRange(rng, 0, 2.5),
              rimStrength: randRange(rng, 0, 2.5),
            },
            material: {
              exposure: injectBad ? Number.POSITIVE_INFINITY : randRange(rng, 0.05, 5.0),
              trapBias: randRange(rng, -1.5, 1.5),
              variationMix: randRange(rng, -0.1, 1.2),
              paletteMode: randInt(rng, -1, 6),
            },
            atmosphere: {
              fogDensity: randRange(rng, -0.2, 2.5),
              fogStart: randRange(rng, -1, 60),
              fogScaleExp: randRange(rng, -0.2, 2.0),
              aoStrength: randRange(rng, 0, 2.5),
              fogColor: injectBad ? 'not-a-hex' : randHex(rng),
              skyColor: randHex(rng),
            },
            flags: {
              aoEnabled: rng() < 0.7,
              fogEnabled: rng() < 0.7,
              slicerInvert: view.renderConfig.flags.slicerInvert,
            },
          });
          expect(renderConfigEquals(clamped, clamped), `${ctx} renderConfigEquals reflexive`).toBe(true);
          expect(clamped.material.exposure, `${ctx} exposure bounds`).toBeGreaterThanOrEqual(
            RENDER_CONFIG_BOUNDS.material.exposure[0],
          );
          expect(clamped.material.exposure, `${ctx} exposure bounds`).toBeLessThanOrEqual(
            RENDER_CONFIG_BOUNDS.material.exposure[1],
          );
          expect(clamped.lighting.keyIntensity, `${ctx} keyIntensity bounds`).toBeGreaterThanOrEqual(
            RENDER_CONFIG_BOUNDS.lighting.keyIntensity[0],
          );
          expect(clamped.lighting.keyIntensity, `${ctx} keyIntensity bounds`).toBeLessThanOrEqual(
            RENDER_CONFIG_BOUNDS.lighting.keyIntensity[1],
          );
          const diff = diffRenderConfig(clamped);
          expect(typeof diff, `${ctx} diffRenderConfig`).toBe('object');
          view.renderConfig = clamped;
        } else if (roll < 0.74) {
          // 6. Sculpt Reset — preserves slicerInvert, slicer, camera, and navMode
          const def = getFractalDefinition(activeType);
          const prevInvert = view.renderConfig.flags.slicerInvert;
          const prevSlicer = { ...view.slicer };
          const prevPos: [number, number, number] = [...view.position];
          const prevFocusDist = view.focusDist;
          const prevNavMode = view.navMode;
          view.parameters = {
            ...view.parameters,
            param1: def.defaults.parameters.param1,
            param2: def.defaults.parameters.param2,
            param3: def.defaults.parameters.param3,
            baseColor: def.defaults.parameters.baseColor,
            accentColor: def.defaults.parameters.accentColor,
          };
          view.renderConfig = {
            ...cloneRenderConfig(DEFAULT_RENDER_CONFIG),
            flags: {
              ...DEFAULT_RENDER_CONFIG.flags,
              slicerInvert: prevInvert,
            },
          };
          expect(view.renderConfig.flags.slicerInvert, `${ctx} reset keeps slicerInvert`).toBe(prevInvert);
          expect(view.slicer, `${ctx} reset keeps slicer`).toEqual(prevSlicer);
          expect(view.position, `${ctx} reset keeps position`).toEqual(prevPos);
          expect(view.focusDist, `${ctx} reset keeps focusDist`).toBe(prevFocusDist);
          expect(view.navMode, `${ctx} reset keeps navMode`).toBe(prevNavMode);
          expect(view.renderConfig.material.exposure, `${ctx} reset exposure`).toBe(
            DEFAULT_RENDER_CONFIG.material.exposure,
          );
        } else if (roll < 0.85) {
          // 7. Undo / Redo round-trip (24-entry cap)
          if (rng() < 0.65 && undoStack.length > 0) {
            redoStack = pushWaypoint(redoStack, snapshotWaypoint());
            expect(redoStack.length, `${ctx} redo cap`).toBeLessThanOrEqual(MAX_WAYPOINTS);
            const prev = undoStack[undoStack.length - 1];
            undoStack = undoStack.slice(0, -1);
            restoreWaypoint(prev);
          } else if (redoStack.length > 0) {
            undoStack = pushWaypoint(undoStack, snapshotWaypoint());
            expect(undoStack.length, `${ctx} undo cap`).toBeLessThanOrEqual(MAX_WAYPOINTS);
            const next = redoStack[redoStack.length - 1];
            redoStack = redoStack.slice(0, -1);
            restoreWaypoint(next);
          }
        } else {
          // 8. PerformanceController pressure / recovery / 0.1875x SPLIT floor / forceInteractiveF32
          if (rng() < 0.2) {
            tierId = GPU_TIERS[randInt(rng, 0, GPU_TIERS.length - 1)];
            df64Kernel = DF64_KERNELS[randInt(rng, 0, DF64_KERNELS.length - 1)];
          }
          isInteracting = rng() < 0.65;
          const zoom = 5.0 / Math.max(MIN_FOCUS_DIST, view.focusDist);
          const coordScale = Math.max(1, Math.abs(view.position[0]), Math.abs(view.position[1]), Math.abs(view.position[2]));
          const precisionDemand = zoom * coordScale;
          const isDeepZoom = precisionDemand > 2400;
          const isMobile = tierId === 'mobile-high' || tierId === 'mobile-low';
          const isSplit = isSplitDf64Kernel(df64Kernel);
          const maxInteractiveDpr = isMobile ? (rng() < 0.25 ? 0.375 : 1.0) : 1.5;
          const minInteractiveScale =
            isMobile && isSplit && isDeepZoom
              ? Math.min(1.0, 0.1875 / maxInteractiveDpr)
              : Math.min(1.0, 0.375 / maxInteractiveDpr);
          const minSettledScale = 0.5;
          const maxTileCount = 16;

          const opts = {
            tierId,
            df64Kernel,
            maxInteractiveDpr,
            minInteractiveScale,
            minSettledScale,
            maxTileCount,
            allowInteractiveF32Fallback: true,
            isDeepZoom,
            zoom,
            precisionDemand,
            cameraJumpId,
          };
          controller.syncContext(activeType, isInteracting, opts);

          const frames = randInt(rng, 2, 6);
          const quality = getFractalDefinition(activeType).perfProfile.quality;
          const allowDeepF32 = getFractalDefinition(activeType).perfProfile.allowDeepInteractiveF32;
          const effMinSteps = resolveEffectiveMinInteractiveSteps(quality, isDeepZoom, isSplit);

          for (let f = 0; f < frames; f++) {
            const deltaSec = randRange(rng, 0.005, 0.25);
            nowMs += deltaSec * 1000;
            controller.onFrameTime(deltaSec, nowMs, {
              mode: isInteracting ? 'interactive' : 'settled-slice',
              isMoving: isInteracting,
              gpuProbePending: rng() < 0.1,
            });
            const snap = controller.getSnapshot(activeType);
            expect(Number.isFinite(snap.interactiveResolutionScale), `${ctx} intScale`).toBe(true);
            expect(Number.isFinite(snap.settledResolutionScale), `${ctx} setScale`).toBe(true);
            expect(Number.isFinite(snap.interactiveEpsilon), `${ctx} intEps`).toBe(true);
            expect(Number.isFinite(snap.smoothedDelta), `${ctx} smoothedDelta`).toBe(true);
            expect(snap.interactiveResolutionScale, `${ctx} intScale floor`).toBeGreaterThanOrEqual(
              minInteractiveScale - 1e-6,
            );
            expect(snap.interactiveResolutionScale, `${ctx} intScale ceil`).toBeLessThanOrEqual(1.0 + 1e-6);
            expect(snap.settledResolutionScale, `${ctx} setScale floor`).toBeGreaterThanOrEqual(
              minSettledScale - 1e-6,
            );
            expect(snap.settledResolutionScale, `${ctx} setScale ceil`).toBeLessThanOrEqual(1.0 + 1e-6);
            expect(snap.interactiveSteps, `${ctx} intSteps floor`).toBeGreaterThanOrEqual(effMinSteps);
            expect(snap.interactiveSteps, `${ctx} intSteps ceil`).toBeLessThanOrEqual(quality.interactiveSteps);
            expect(snap.interactiveIterations, `${ctx} intIter floor`).toBeGreaterThanOrEqual(
              quality.minInteractiveIterations,
            );
            expect(snap.interactiveIterations, `${ctx} intIter ceil`).toBeLessThanOrEqual(
              quality.defaultInteractiveIterations,
            );
            expect(snap.interactiveEpsilon, `${ctx} intEps floor`).toBeGreaterThanOrEqual(
              quality.minInteractiveEpsilon - 1e-9,
            );
            expect(snap.interactiveEpsilon, `${ctx} intEps ceil`).toBeLessThanOrEqual(
              quality.maxInteractiveEpsilon + 1e-9,
            );
            expect(snap.settledTileCount, `${ctx} tiles`).toBeGreaterThanOrEqual(1);
            expect(snap.settledTileCount, `${ctx} tiles max`).toBeLessThanOrEqual(maxTileCount);

            // Julia (id === 2) must NEVER activate deep interactive F32 fallback.
            if (activeType === 2 || !allowDeepF32) {
              expect(snap.forceInteractiveF32, `${ctx} Julia/blocked forceInteractiveF32`).toBe(false);
            }
            if (snap.forceInteractiveF32) {
              const curDpr = snap.interactiveResolutionScale * maxInteractiveDpr;
              const underBaseCap = precisionDemand < MAX_F32_FALLBACK_ZOOM;
              const underSplitMobileCap =
                isMobile &&
                isSplit &&
                precisionDemand <= MAX_SPLIT_F32_FALLBACK_ZOOM &&
                curDpr <= MAX_SPLIT_F32_FALLBACK_DPR + 1e-6;
              expect(underBaseCap || underSplitMobileCap, `${ctx} f32 valve demand=${precisionDemand} dpr=${curDpr}`).toBe(
                true,
              );
            }
          }
          if (rng() < 0.08) {
            controller.resetKnobs();
          }
        }

        // Verify live view invariants + #v= V2 encode/decode round-trip (incl. m: 1 & slicerInvert)
        const curView = views[activeType];
        assertValidSimView(activeType, curView, ctx);

        if (step % 4 === 0 || roll < 0.54) {
          const hash = encodeViewHash(activeType, {
            position: curView.position,
            focusDist: curView.focusDist,
            rotation: curView.rotation,
            parameters: curView.parameters,
            slicer: curView.slicer,
            renderConfig: curView.renderConfig,
            navMode: curView.navMode,
          });
          expect(hash.length, `${ctx} hash len`).toBeLessThanOrEqual(MAX_VIEW_HASH_LENGTH);
          const rawPayload = decodeHashPayloadJson(hash);
          expect(rawPayload.v, `${ctx} hash v=2`).toBe(2);
          if (curView.navMode === 'fly') {
            expect(rawPayload.m, `${ctx} fly sets m=1`).toBe(1);
          } else {
            expect(Object.prototype.hasOwnProperty.call(rawPayload, 'm'), `${ctx} inspect omits m`).toBe(false);
          }
          const decoded = decodeViewHash(hash);
          expect(decoded, `${ctx} decodeViewHash non-null`).not.toBeNull();
          expect(decoded!.fractalType, `${ctx} decoded fractalType`).toBe(activeType);
          expect(decoded!.navMode === 'fly', `${ctx} decoded navMode`).toBe(curView.navMode === 'fly');
          expect(decoded!.view.slicer.enabled, `${ctx} decoded slicer.enabled`).toBe(curView.slicer.enabled);
          expect(decoded!.view.slicer.axis, `${ctx} decoded slicer.axis`).toBe(curView.slicer.axis);
          expect(decoded!.view.slicer.offset, `${ctx} decoded slicer.offset`).toBeCloseTo(curView.slicer.offset, 10);
          expect(decoded!.renderConfig?.flags.slicerInvert ?? false, `${ctx} decoded slicerInvert`).toBe(
            curView.renderConfig.flags.slicerInvert,
          );
          expect(
            renderConfigEquals(decoded!.renderConfig ?? DEFAULT_RENDER_CONFIG, curView.renderConfig),
            `${ctx} decoded renderConfig parity`,
          ).toBe(true);
          expect(
            Math.abs(decoded!.view.focusDist - curView.focusDist) / curView.focusDist,
            `${ctx} decoded focusDist rel err`,
          ).toBeLessThan(1e-12);
          expect(decoded!.view.rotation.angleTo(curView.rotation), `${ctx} decoded rot angle`).toBeLessThan(1e-6);
          assertFiniteVec3(decoded!.view.position, `${ctx} decoded position`);
          const homeD = getHomeFocusDist(activeType);
          expect(homeD > 0 && Number.isFinite(homeD), `${ctx} homeD`).toBe(true);
        }
      }
    }
  });
});
