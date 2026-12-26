/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { describe, expect, it } from 'vitest';
import {
  GESTURE_THROTTLE_MS,
  GESTURE_WAYPOINT_GAP_MS,
  PAN_THRESHOLD,
  PINCH_THRESHOLD,
  TWO_FINGER_TAP_WINDOW_MS,
  WHEEL_SETTLE_MS,
  createInitialGestureState,
  transitionDoubleClick,
  transitionMouseDown,
  transitionMouseMove,
  transitionMouseUp,
  transitionTouchCancel,
  transitionTouchEnd,
  transitionTouchMove,
  transitionTouchSessionStart,
  transitionWheelEvent,
  transitionWheelFlush,
  transitionWheelSettle,
} from './gestureMachine';

describe('interaction/gestureMachine', () => {
  it('distinguishes pinch (>15px) vs pan (>10px), throttles at 16ms, and detects 2-finger tap surface within 320ms', () => {
    const s1 = createInitialGestureState();
    transitionTouchSessionStart(s1, [{ x: 100, y: 100 }, { x: 200, y: 100 }], 1000, false);
    expect(s1.twoFingerTap).not.toBeNull();

    // Quick 2-finger release with no motion -> surfaceOneLevel
    const endTapEffs = transitionTouchEnd(s1, [], undefined, 1180);
    expect(endTapEffs.some((e) => e.type === 'surfaceOneLevel')).toBe(true);

    // Pinch separation > PINCH_THRESHOLD locks gestureMode = 1 without deadzone lurch
    const s2 = createInitialGestureState();
    transitionTouchSessionStart(s2, [{ x: 100, y: 100 }, { x: 200, y: 100 }], 2000, false);
    const pinchLockEffs = transitionTouchMove(
      s2,
      [{ x: 100 - PINCH_THRESHOLD, y: 100 }, { x: 200 + PINCH_THRESHOLD, y: 100 }],
      2020,
    );
    expect(s2.gestureMode).toBe(1);
    expect(pinchLockEffs.some((e) => e.type === 'pinchZoom')).toBe(false);
    expect(s2.lastPinchDist).toBe(100 + 2 * PINCH_THRESHOLD);
    // Throttled within 16ms
    const throttled = transitionTouchMove(
      s2,
      [{ x: 80, y: 100 }, { x: 220, y: 100 }],
      2020 + GESTURE_THROTTLE_MS - 1,
    );
    expect(throttled).toEqual([]);
    // Subsequent move > 16ms emits smooth incremental pinchZoom
    const pinchEffs = transitionTouchMove(
      s2,
      [{ x: 75, y: 100 }, { x: 225, y: 100 }],
      2020 + GESTURE_THROTTLE_MS + 2,
    );
    expect(pinchEffs.some((e) => e.type === 'pinchZoom')).toBe(true);
    const zoomEff = pinchEffs.find((e) => e.type === 'pinchZoom') as { type: 'pinchZoom'; rawDelta: number };
    expect(zoomEff.rawDelta).toBeCloseTo(Math.log(150 / (100 + 2 * PINCH_THRESHOLD)), 6);

    // Midpoint shift > PAN_THRESHOLD locks gestureMode = 2 (pan)
    const s3 = createInitialGestureState();
    transitionTouchSessionStart(s3, [{ x: 100, y: 100 }, { x: 200, y: 100 }], 3000, false);
    const panEffs = transitionTouchMove(
      s3,
      [{ x: 100 + PAN_THRESHOLD + 4, y: 100 }, { x: 200 + PAN_THRESHOLD + 4, y: 100 }],
      3020,
    );
    expect(s3.gestureMode).toBe(2);
    expect(panEffs.some((e) => e.type === 'pan')).toBe(true);
  });

  it('suppresses staggered 1-finger orbit jitter during 2-finger tap window and detects double-tap dives vs touchcancel', () => {
    const s = createInitialGestureState();
    transitionTouchSessionStart(s, [{ x: 100, y: 100 }, { x: 200, y: 100 }], 1000, false);
    // Lift 1 finger immediately while still inside TWO_FINGER_TAP_WINDOW_MS
    transitionTouchEnd(s, [{ x: 100, y: 100 }], { x: 200, y: 100 }, 1040);
    // Tiny jitter on remaining finger within 320ms must be suppressed
    const suppressed = transitionTouchMove(s, [{ x: 103, y: 102 }], 1040 + TWO_FINGER_TAP_WINDOW_MS - 50);
    expect(suppressed).toEqual([]);

    // Double-tap dive
    const sd = createInitialGestureState();
    transitionTouchSessionStart(sd, [{ x: 300, y: 300 }], 2000, false);
    transitionTouchEnd(sd, [], { x: 301, y: 301 }, 2080);
    transitionTouchSessionStart(sd, [{ x: 304, y: 302 }], 2180, false);
    const diveEffs = transitionTouchEnd(sd, [], { x: 304, y: 302 }, 2240);
    expect(diveEffs.some((e) => e.type === 'dive')).toBe(true);

    // touchCancel resets state without firing dive
    const sc = createInitialGestureState();
    transitionTouchSessionStart(sc, [{ x: 300, y: 300 }], 3000, false);
    transitionTouchEnd(sc, [], { x: 300, y: 300 }, 3050);
    transitionTouchSessionStart(sc, [{ x: 300, y: 300 }], 3120, false);
    const cancelEffs = transitionTouchCancel(sc);
    expect(cancelEffs.some((e) => e.type === 'dive')).toBe(false);
    expect(cancelEffs.some((e) => e.type === 'endInteraction')).toBe(true);
    expect(sc.lastTap).toBeNull();
  });

  it('handles mouse drag, orphan buttons recovery, 600ms waypoints, and double-click guards', () => {
    const s = createInitialGestureState();
    transitionMouseDown(s, { button: 0, clientX: 500, clientY: 300, shiftKey: false, altKey: false });
    const move1 = transitionMouseMove(
      s,
      { isInteracting: true, isTrusted: true, buttons: 1, clientX: 520, clientY: 310, shiftKey: false, altKey: false },
      1000,
    );
    expect(move1.some((e) => e.type === 'commitGestureWaypoint')).toBe(true);
    expect(move1.some((e) => e.type === 'orbit')).toBe(true);

    // Next move < 600ms later does not re-commit waypoint
    const move2 = transitionMouseMove(
      s,
      { isInteracting: true, isTrusted: true, buttons: 1, clientX: 530, clientY: 312, shiftKey: false, altKey: false },
      1000 + GESTURE_WAYPOINT_GAP_MS - 100,
    );
    expect(move2.some((e) => e.type === 'commitGestureWaypoint')).toBe(false);

    // Double-click blocked when mouseDragTravel >= 6
    transitionMouseUp(s);
    const blockedDbl = transitionDoubleClick(
      s,
      { button: 0, clientX: 530, clientY: 312, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false },
      2000,
    );
    expect(blockedDbl).toEqual([]);

    // Orphan buttons === 0 on trusted mousemove triggers mouseUp cleanup
    transitionMouseDown(s, { button: 0, clientX: 500, clientY: 300, shiftKey: false, altKey: false });
    const orphanEffs = transitionMouseMove(
      s,
      { isInteracting: true, isTrusted: true, buttons: 0, clientX: 505, clientY: 305, shiftKey: false, altKey: false },
      2500,
    );
    expect(orphanEffs.some((e) => e.type === 'cleanupMouseGuards')).toBe(true);
    expect(orphanEffs.some((e) => e.type === 'endInteraction')).toBe(true);
  });

  it('coalesces 16ms wheel bursts, normalizes deltaMode (32px line), boosts ctrlKey trackpad pinch, and settles cleanly after 200ms', () => {
    const s = createInitialGestureState();
    const eff1 = transitionWheelEvent(
      s,
      { deltaY: -3, deltaMode: 1, viewportHeight: 800, clientX: 640, clientY: 360, isTrusted: true },
      1000,
    );
    const w1 = eff1.find((e) => e.type === 'wheelZoom') as { type: 'wheelZoom'; rawDelta: number };
    expect(w1.rawDelta).toBeCloseTo(3 * 32 * 0.001, 6);
    expect(eff1).toContainEqual({ type: 'scheduleWheelSettle', delayMs: WHEEL_SETTLE_MS });

    // Trackpad pinch (ctrlKey=true) gets 4x zoom gain
    const sPinch = createInitialGestureState();
    const effPinch = transitionWheelEvent(
      sPinch,
      { deltaY: -10, deltaMode: 0, ctrlKey: true, viewportHeight: 800, clientX: 640, clientY: 360, isTrusted: true },
      1000,
    );
    const wPinch = effPinch.find((e) => e.type === 'wheelZoom') as { type: 'wheelZoom'; rawDelta: number };
    expect(wPinch.rawDelta).toBeCloseTo(10 * 0.004, 6);

    // Burst within 16ms schedules a single flush timer instead of firing immediately
    const eff2 = transitionWheelEvent(
      s,
      { deltaY: -40, deltaMode: 0, viewportHeight: 800, clientX: 640, clientY: 360, isTrusted: true },
      1005,
    );
    expect(eff2.some((e) => e.type === 'wheelZoom')).toBe(false);
    expect(eff2).toContainEqual({ type: 'scheduleWheelFlush', delayMs: GESTURE_THROTTLE_MS });

    const flushEffs = transitionWheelFlush(s, 1020);
    expect(flushEffs.some((e) => e.type === 'wheelZoom')).toBe(true);

    // Residual wheel settle
    transitionWheelEvent(
      s,
      { deltaY: -1, deltaMode: 2, viewportHeight: 600, clientX: 640, clientY: 360, isTrusted: true },
      1025,
    );
    const settleEffs = transitionWheelSettle(s, 1225);
    expect(settleEffs.some((e) => e.type === 'wheelZoom')).toBe(true);
    expect(settleEffs.some((e) => e.type === 'refreshInterior')).toBe(true);
    expect(settleEffs.some((e) => e.type === 'endInteraction')).toBe(true);
  });
});
