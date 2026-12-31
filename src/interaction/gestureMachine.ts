/**
 * @license
 * SPDX-License-Identifier: MIT
 */

/**
 * Pure, framework-free interaction gesture state machine returning explicit effect actions
 * for touch gestures, mouse dragging, wheel burst/settle coalescing, and double-click dives.
 */

export const PINCH_THRESHOLD = 15;
export const PAN_THRESHOLD = 10;
export const TWO_FINGER_TAP_WINDOW_MS = 320;
export const GESTURE_THROTTLE_MS = 16;
export const WHEEL_SETTLE_MS = 200;
export const GESTURE_WAYPOINT_GAP_MS = 600;

export interface Point2D {
  x: number;
  y: number;
}

export interface TwoFingerTapState {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  midX: number;
  midY: number;
  dist: number;
  time: number;
  moved: boolean;
}

export interface GestureMachineState {
  lastTouch: Point2D | null;
  lastPinchDist: number | null;
  gestureMode: number; // 0: none, 1: zoom, 2: pan
  isRightClickPan: boolean;
  pinchStartDist: number;
  panStartMidpoint: Point2D | null;
  lastViewUpdate: number;
  lastActualMoveTime: number;
  isMouseDragging: boolean;
  activeMouseButton: number | null;
  mouseDownPos: Point2D | null;
  mouseDragTravel: number;
  lastPointerPos: Point2D | null;
  gestureWaypointCommitted: boolean;
  gestureHadMotion: boolean;
  maxTouchesInGesture: number;
  tapStart: { x: number; y: number; time: number } | null;
  twoFingerTap: TwoFingerTapState | null;
  lastTap: { x: number; y: number; time: number } | null;
  lastTouchEventTime: number;
  wasPanning: boolean;
  wasAltOrbit: boolean;
  wasOrbiting: boolean;
  gestureChangedPosOrFocus: boolean;
  isWheelActive: boolean;
  pendingWheelDelta: number;
  pendingWheelMeta: { clientX?: number; clientY?: number; isSynthetic: boolean } | null;
  hasWheelFlushTimer: boolean;
}

export type GestureEffect =
  | { type: 'attachTouchGuards' }
  | { type: 'cleanupTouchGuards' }
  | { type: 'attachMouseGuards' }
  | { type: 'cleanupMouseGuards' }
  | { type: 'clearWheelTimers' }
  | { type: 'clearWheelFlushTimer' }
  | { type: 'scheduleWheelSettle'; delayMs: number }
  | { type: 'scheduleWheelFlush'; delayMs: number }
  | { type: 'startInteraction'; interactionType: number; resetThrottle: boolean }
  | { type: 'setInteractionType'; interactionType: number }
  | { type: 'endInteraction' }
  | { type: 'clearSessionAnchors' }
  | { type: 'clearPanDepth' }
  | { type: 'clearOrbitSession' }
  | { type: 'invalidateViewportCache' }
  | { type: 'primeViewportCache' }
  | { type: 'initSessionUpSign' }
  | { type: 'commitGestureWaypoint' }
  | { type: 'orbit'; dx: number; dy: number; inputKind: 'mouse' | 'touch'; forceStationaryLook: boolean }
  | { type: 'pan'; dx: number; dy: number; pointerX: number; pointerY: number }
  | { type: 'pinchZoom'; rawDelta: number; pointerX: number; pointerY: number }
  | { type: 'wheelZoom'; rawDelta: number; clientX?: number; clientY?: number; isSynthetic: boolean }
  | { type: 'refreshInterior' }
  | { type: 'surfaceOneLevel'; clientX: number; clientY: number }
  | { type: 'dive'; clientX: number; clientY: number };

export function createInitialGestureState(): GestureMachineState {
  return {
    lastTouch: null,
    lastPinchDist: null,
    gestureMode: 0,
    isRightClickPan: false,
    pinchStartDist: 0,
    panStartMidpoint: null,
    lastViewUpdate: -Infinity,
    lastActualMoveTime: -Infinity,
    isMouseDragging: false,
    activeMouseButton: null,
    mouseDownPos: null,
    mouseDragTravel: 0,
    lastPointerPos: null,
    gestureWaypointCommitted: false,
    gestureHadMotion: false,
    maxTouchesInGesture: 0,
    tapStart: null,
    twoFingerTap: null,
    lastTap: null,
    lastTouchEventTime: -Infinity,
    wasPanning: false,
    wasAltOrbit: false,
    wasOrbiting: false,
    gestureChangedPosOrFocus: false,
    isWheelActive: false,
    pendingWheelDelta: 0,
    pendingWheelMeta: null,
    hasWheelFlushTimer: false,
  };
}

function maybeCommitWaypoint(state: GestureMachineState, prevMoveTime: number, now: number, effects: GestureEffect[]): void {
  if (!state.gestureWaypointCommitted && now - prevMoveTime > GESTURE_WAYPOINT_GAP_MS) {
    state.gestureWaypointCommitted = true;
    effects.push({ type: 'commitGestureWaypoint' });
  }
}

function resetGestureEndFields(state: GestureMachineState, effects: GestureEffect[]): void {
  effects.push({ type: 'clearWheelTimers' });
  state.pendingWheelDelta = 0;
  state.pendingWheelMeta = null;
  state.hasWheelFlushTimer = false;
  effects.push({ type: 'endInteraction' });
  state.lastTouch = null;
  state.lastPinchDist = null;
  effects.push({ type: 'clearSessionAnchors' });
  state.wasPanning = false;
  state.wasAltOrbit = false;
  state.wasOrbiting = false;
  state.gestureChangedPosOrFocus = false;
  state.isWheelActive = false;
  effects.push({ type: 'invalidateViewportCache' });
  state.gestureWaypointCommitted = false;
}

export function resetGestureOnContextChange(state: GestureMachineState, effects: GestureEffect[]): void {
  const hadWheelOnly =
    state.isWheelActive && !state.isMouseDragging && state.maxTouchesInGesture === 0;
  const hadWheelDuringDrag =
    state.isWheelActive && (state.isMouseDragging || state.maxTouchesInGesture > 0);
  effects.push({ type: 'clearSessionAnchors' });
  effects.push({ type: 'clearWheelTimers' });
  state.wasOrbiting = false;
  state.wasPanning = false;
  state.wasAltOrbit = false;
  state.gestureChangedPosOrFocus = false;
  state.gestureWaypointCommitted = false;
  state.gestureHadMotion = false;
  state.tapStart = null;
  state.twoFingerTap = null;
  state.lastTap = null;
  state.isWheelActive = false;
  state.pendingWheelDelta = 0;
  state.pendingWheelMeta = null;
  state.hasWheelFlushTimer = false;
  if (hadWheelOnly) {
    state.lastViewUpdate = -Infinity;
    effects.push({ type: 'invalidateViewportCache' });
    effects.push({ type: 'endInteraction' });
  } else if (hadWheelDuringDrag) {
    effects.push({
      type: 'setInteractionType',
      interactionType: state.maxTouchesInGesture >= 2 ? 2 : 1,
    });
  }
}

export function transitionTouchSessionStart(
  state: GestureMachineState,
  touches: readonly Point2D[],
  now: number,
  isFromTouchEnd: boolean,
): GestureEffect[] {
  if (state.isMouseDragging) return [];
  const effects: GestureEffect[] = [];
  const prevGestureMode = state.gestureMode;
  const isFreshGesture =
    !isFromTouchEnd && state.lastTouch === null && state.maxTouchesInGesture === 0;
  if (isFreshGesture) {
    state.gestureHadMotion = false;
    state.gestureChangedPosOrFocus = false;
    effects.push({ type: 'invalidateViewportCache' });
  }
  state.lastTouchEventTime = now;
  effects.push({ type: 'clearSessionAnchors' });
  state.wasPanning = false;
  state.wasOrbiting = false;

  if (touches.length >= 1) {
    effects.push({ type: 'attachTouchGuards' });
  }

  if (touches.length === 1) {
    effects.push({ type: 'initSessionUpSign' });
    if (!isFromTouchEnd) {
      state.gestureWaypointCommitted = false;
      state.maxTouchesInGesture = 1;
      state.twoFingerTap = null;
      state.tapStart = { x: touches[0].x, y: touches[0].y, time: now };
    } else {
      state.maxTouchesInGesture = Math.max(state.maxTouchesInGesture, 2);
      state.tapStart = null;
      if (prevGestureMode !== 0 || state.gestureHadMotion) {
        state.twoFingerTap = null;
      }
    }
    const pos = { x: touches[0].x, y: touches[0].y };
    state.lastTouch = pos;
    state.lastPointerPos = pos;
    effects.push({ type: 'primeViewportCache' });
    state.gestureMode = 0;
    state.lastViewUpdate = -Infinity;
    effects.push({ type: 'startInteraction', interactionType: 1, resetThrottle: true });
  } else if (touches.length === 2) {
    if (!isFromTouchEnd) {
      state.gestureWaypointCommitted = false;
    }
    state.maxTouchesInGesture = Math.max(state.maxTouchesInGesture, 2);
    state.tapStart = null;
    state.lastTap = null;
    const dx = touches[0].x - touches[1].x;
    const dy = touches[0].y - touches[1].y;
    const dist = Math.hypot(dx, dy);
    state.lastPinchDist = Math.max(1e-3, dist);
    state.pinchStartDist = dist;

    const avgX = (touches[0].x + touches[1].x) / 2;
    const avgY = (touches[0].y + touches[1].y) / 2;
    const mid = { x: avgX, y: avgY };
    state.lastTouch = mid;
    state.panStartMidpoint = mid;
    state.lastPointerPos = mid;
    effects.push({ type: 'primeViewportCache' });
    state.gestureMode = 0;
    state.lastViewUpdate = -Infinity;
    effects.push({ type: 'startInteraction', interactionType: 2, resetThrottle: true });
    if (!isFromTouchEnd && !state.gestureHadMotion && state.maxTouchesInGesture === 2) {
      state.twoFingerTap = {
        x0: touches[0].x,
        y0: touches[0].y,
        x1: touches[1].x,
        y1: touches[1].y,
        midX: avgX,
        midY: avgY,
        dist: Math.max(1, dist),
        time: now,
        moved: false,
      };
    } else {
      state.twoFingerTap = null;
    }
  } else if (touches.length > 2) {
    state.maxTouchesInGesture = touches.length;
    state.gestureHadMotion = true;
    state.tapStart = null;
    state.twoFingerTap = null;
  }

  return effects;
}

export function transitionTouchMove(
  state: GestureMachineState,
  touches: readonly Point2D[],
  now: number,
): GestureEffect[] {
  if (state.isMouseDragging) return [];
  const effects: GestureEffect[] = [];
  state.lastTouchEventTime = now;

  if (touches.length === 1 && state.lastTouch) {
    if (state.twoFingerTap && !state.twoFingerTap.moved) {
      const t = state.twoFingerTap;
      const minShift = Math.min(
        Math.hypot(touches[0].x - t.x0, touches[0].y - t.y0),
        Math.hypot(touches[0].x - t.x1, touches[0].y - t.y1),
      );
      if (minShift > 14) {
        t.moved = true;
        state.gestureHadMotion = true;
      } else if (now - t.time <= TWO_FINGER_TAP_WINDOW_MS) {
        return effects;
      }
    }
    if (now - state.lastViewUpdate < GESTURE_THROTTLE_MS) return effects;
    state.lastViewUpdate = now;

    const touch = touches[0];
    const dx = touch.x - state.lastTouch.x;
    const dy = touch.y - state.lastTouch.y;
    state.lastPointerPos = { x: touch.x, y: touch.y };

    if (dx !== 0 || dy !== 0) {
      if (
        !state.tapStart ||
        Math.hypot(touch.x - state.tapStart.x, touch.y - state.tapStart.y) > 8
      ) {
        state.gestureHadMotion = true;
      }
      const prevMoveTime = state.lastActualMoveTime;
      state.lastActualMoveTime = now;
      maybeCommitWaypoint(state, prevMoveTime, now, effects);
    }

    state.wasOrbiting = true;
    effects.push({
      type: 'orbit',
      dx,
      dy,
      inputKind: 'touch',
      forceStationaryLook: false,
    });
    state.lastTouch = { x: touch.x, y: touch.y };
  } else if (touches.length === 2 && state.lastPinchDist !== null && state.lastTouch) {
    if (state.twoFingerTap && !state.twoFingerTap.moved) {
      const t = state.twoFingerTap;
      const d0 = Math.hypot(touches[0].x - t.x0, touches[0].y - t.y0);
      const d1 = Math.hypot(touches[1].x - t.x1, touches[1].y - t.y1);
      const curDist = Math.hypot(touches[0].x - touches[1].x, touches[0].y - touches[1].y);
      if (d0 > 14 || d1 > 14 || Math.abs(curDist - t.dist) / t.dist > 0.06) {
        t.moved = true;
        state.gestureHadMotion = true;
      }
    }
    if (now - state.lastViewUpdate < GESTURE_THROTTLE_MS) return effects;
    state.lastViewUpdate = now;

    const dx = touches[0].x - touches[1].x;
    const dy = touches[0].y - touches[1].y;
    const dist = Math.hypot(dx, dy);

    const avgX = (touches[0].x + touches[1].x) / 2;
    const avgY = (touches[0].y + touches[1].y) / 2;
    state.lastPointerPos = { x: avgX, y: avgY };

    const deltaZoom = Math.max(1e-3, dist) / Math.max(1e-3, state.lastPinchDist);
    const deltaX = avgX - state.lastTouch.x;
    const deltaY = avgY - state.lastTouch.y;

    if (state.gestureMode === 0) {
      const pinchDelta = Math.abs(dist - state.pinchStartDist);
      const panDeltaX = avgX - (state.panStartMidpoint?.x ?? avgX);
      const panDeltaY = avgY - (state.panStartMidpoint?.y ?? avgY);
      const panDist = Math.hypot(panDeltaX, panDeltaY);

      if (pinchDelta > PINCH_THRESHOLD && pinchDelta > panDist) {
        state.gestureMode = 1;
        state.gestureHadMotion = true;
        state.twoFingerTap = null;
        // Re-baseline pinch distance on threshold lock so the deadzone does not lurch zoom
        state.lastPinchDist = Math.max(1e-3, dist);
        state.lastTouch = { x: avgX, y: avgY };
        return effects;
      } else if (panDist > PAN_THRESHOLD && panDist > pinchDelta) {
        state.gestureMode = 2;
        state.gestureHadMotion = true;
        state.twoFingerTap = null;
        effects.push({ type: 'clearPanDepth' });
        // Re-baseline midpoint & pinch distance on threshold lock so the deadzone does not lurch pan
        state.lastPinchDist = Math.max(1e-3, dist);
        state.lastTouch = { x: avgX, y: avgY };
        return effects;
      }
    }

    if (state.gestureMode === 1) {
      const prevMoveTime = state.lastActualMoveTime;
      state.lastActualMoveTime = now;
      maybeCommitWaypoint(state, prevMoveTime, now, effects);
      const rawDelta = Math.max(-0.45, Math.min(0.45, Math.log(Math.max(0.01, deltaZoom))));
      effects.push({ type: 'pinchZoom', rawDelta, pointerX: avgX, pointerY: avgY });
    } else if (state.gestureMode === 2) {
      const prevMoveTime = state.lastActualMoveTime;
      state.lastActualMoveTime = now;
      maybeCommitWaypoint(state, prevMoveTime, now, effects);
      effects.push({ type: 'pan', dx: deltaX, dy: deltaY, pointerX: avgX, pointerY: avgY });
    }

    if (state.gestureMode !== 0) {
      state.lastPinchDist = Math.max(1e-3, dist);
      state.lastTouch = { x: avgX, y: avgY };
    }
  }

  return effects;
}

export function transitionTouchEnd(
  state: GestureMachineState,
  remainingTouches: readonly Point2D[],
  changedTouch: Point2D | undefined,
  now: number,
): GestureEffect[] {
  if (state.isMouseDragging) return [];
  const effects: GestureEffect[] = [];
  state.lastTouchEventTime = now;

  if (remainingTouches.length === 0) {
    effects.push({ type: 'cleanupTouchGuards' });
    const tapStart = state.tapStart;
    const twoTap = state.twoFingerTap;
    const wasSingleTouch = state.maxTouchesInGesture === 1;
    const wasPureTwoTouch = state.maxTouchesInGesture === 2;
    const gestureMode = state.gestureMode;
    const wasMultiTouch = state.maxTouchesInGesture >= 2 || gestureMode !== 0;
    const shouldRefreshInterior =
      state.gestureChangedPosOrFocus &&
      (wasMultiTouch || state.wasOrbiting || state.wasPanning);
    resetGestureEndFields(state, effects);
    state.gestureMode = 0;
    state.gestureHadMotion = false;
    state.tapStart = null;
    state.twoFingerTap = null;
    state.maxTouchesInGesture = 0;

    if (
      wasPureTwoTouch &&
      gestureMode === 0 &&
      twoTap &&
      !twoTap.moved &&
      now - twoTap.time <= TWO_FINGER_TAP_WINDOW_MS
    ) {
      state.lastTap = null;
      effects.push({ type: 'surfaceOneLevel', clientX: twoTap.midX, clientY: twoTap.midY });
      return effects;
    }

    if (shouldRefreshInterior) {
      effects.push({ type: 'refreshInterior' });
    }

    if (wasSingleTouch && tapStart && now - tapStart.time < 220) {
      const endX = changedTouch?.x ?? state.lastPointerPos?.x ?? tapStart.x;
      const endY = changedTouch?.y ?? state.lastPointerPos?.y ?? tapStart.y;
      const travel = Math.hypot(endX - tapStart.x, endY - tapStart.y);
      if (travel < 8) {
        const prevTap = state.lastTap;
        if (
          prevTap &&
          now - prevTap.time < 300 &&
          Math.hypot(endX - prevTap.x, endY - prevTap.y) < 24
        ) {
          state.lastTap = null;
          effects.push({ type: 'dive', clientX: endX, clientY: endY });
        } else {
          state.lastTap = { x: endX, y: endY, time: now };
        }
        return effects;
      }
    }
    state.lastTap = null;
    return effects;
  }

  return transitionTouchSessionStart(state, remainingTouches, now, true);
}

export function transitionTouchCancel(state: GestureMachineState): GestureEffect[] {
  if (state.isMouseDragging) return [];
  const effects: GestureEffect[] = [{ type: 'cleanupTouchGuards' }];
  resetGestureEndFields(state, effects);
  state.gestureMode = 0;
  state.gestureHadMotion = false;
  state.tapStart = null;
  state.twoFingerTap = null;
  state.lastTap = null;
  state.maxTouchesInGesture = 0;
  return effects;
}

export function transitionMouseDown(
  state: GestureMachineState,
  input: {
    button: number | undefined;
    clientX: number;
    clientY: number;
    shiftKey: boolean;
    altKey: boolean;
  },
): GestureEffect[] {
  if (input.button !== undefined && input.button !== 0 && input.button !== 2) {
    return [];
  }
  if (state.maxTouchesInGesture > 0 || state.isMouseDragging) {
    return [];
  }
  const effects: GestureEffect[] = [];
  const isRightPan = input.button === 2;
  state.isRightClickPan = isRightPan;
  state.isMouseDragging = true;
  state.activeMouseButton = input.button ?? 0;
  effects.push({ type: 'clearSessionAnchors' });
  state.gestureWaypointCommitted = false;
  state.wasPanning = isRightPan || Boolean(input.shiftKey);
  state.wasAltOrbit = Boolean(input.altKey) && !isRightPan && !input.shiftKey;
  state.wasOrbiting = false;
  state.gestureChangedPosOrFocus = false;
  effects.push({ type: 'invalidateViewportCache' });
  effects.push({ type: 'initSessionUpSign' });

  const pos = { x: input.clientX, y: input.clientY };
  state.mouseDownPos = pos;
  state.mouseDragTravel = 0;
  state.lastTouch = pos;
  state.lastPointerPos = pos;
  effects.push({ type: 'primeViewportCache' });
  state.gestureMode = 0;
  state.lastViewUpdate = -Infinity;
  effects.push({ type: 'startInteraction', interactionType: 1, resetThrottle: true });
  effects.push({ type: 'attachMouseGuards' });
  return effects;
}

export function transitionMouseUp(state: GestureMachineState, button?: number): GestureEffect[] {
  if (state.maxTouchesInGesture > 0) {
    return [];
  }
  if (
    button !== undefined &&
    state.activeMouseButton !== null &&
    button !== state.activeMouseButton
  ) {
    return [];
  }
  const effects: GestureEffect[] = [{ type: 'cleanupMouseGuards' }];
  const shouldRefreshInterior =
    state.gestureChangedPosOrFocus &&
    (state.wasPanning || state.wasAltOrbit || state.wasOrbiting);
  state.isMouseDragging = false;
  state.activeMouseButton = null;
  state.mouseDownPos = null;
  state.isRightClickPan = false;
  resetGestureEndFields(state, effects);
  if (shouldRefreshInterior) {
    effects.push({ type: 'refreshInterior' });
  }
  return effects;
}

export function transitionMouseMove(
  state: GestureMachineState,
  input: {
    isInteracting: boolean;
    isTrusted: boolean;
    buttons: number | undefined;
    clientX: number;
    clientY: number;
    shiftKey: boolean;
    altKey: boolean;
  },
  now: number,
): GestureEffect[] {
  if (state.maxTouchesInGesture > 0) {
    return [];
  }
  if (!(input.isInteracting || state.isMouseDragging) || !state.lastTouch) {
    return [];
  }
  if (input.isTrusted && typeof input.buttons === 'number' && input.buttons === 0) {
    return transitionMouseUp(state);
  }
  if (state.mouseDownPos) {
    state.mouseDragTravel = Math.max(
      state.mouseDragTravel,
      Math.hypot(input.clientX - state.mouseDownPos.x, input.clientY - state.mouseDownPos.y),
    );
  }

  if (now - state.lastViewUpdate < GESTURE_THROTTLE_MS) return [];
  state.lastViewUpdate = now;

  const effects: GestureEffect[] = [];
  const dx = input.clientX - state.lastTouch.x;
  const dy = input.clientY - state.lastTouch.y;
  const startPos = state.lastTouch;
  state.lastPointerPos = { x: input.clientX, y: input.clientY };

  const isPanning =
    Boolean(input.shiftKey) ||
    state.isRightClickPan ||
    (input.buttons !== undefined && (input.buttons & 2) !== 0);
  const isAltOrbit = Boolean(input.altKey) && !isPanning;

  if (isPanning !== state.wasPanning) {
    effects.push({ type: 'clearSessionAnchors' });
    state.wasPanning = isPanning;
  }
  if (isAltOrbit !== state.wasAltOrbit) {
    effects.push({ type: 'clearOrbitSession' });
    state.wasAltOrbit = isAltOrbit;
  }

  if (dx !== 0 || dy !== 0) {
    const prevMoveTime = state.lastActualMoveTime;
    state.lastActualMoveTime = now;
    maybeCommitWaypoint(state, prevMoveTime, now, effects);
  }

  if (isPanning) {
    effects.push({ type: 'pan', dx, dy, pointerX: startPos.x, pointerY: startPos.y });
  } else {
    state.wasOrbiting = true;
    effects.push({
      type: 'orbit',
      dx,
      dy,
      inputKind: 'mouse',
      forceStationaryLook: isAltOrbit,
    });
  }

  state.lastTouch = { x: input.clientX, y: input.clientY };
  return effects;
}

export function transitionWheelFlush(state: GestureMachineState, now: number): GestureEffect[] {
  const rawPending = state.pendingWheelDelta;
  const meta = state.pendingWheelMeta;
  state.pendingWheelDelta = 0;
  state.pendingWheelMeta = null;
  state.hasWheelFlushTimer = false;
  if (!meta || !Number.isFinite(rawPending) || Math.abs(rawPending) < 1e-12) {
    return [];
  }
  const effects: GestureEffect[] = [];
  const rawDelta = Math.max(-0.45, Math.min(0.45, rawPending));
  state.lastViewUpdate = now;
  const prevMoveTime = state.lastActualMoveTime;
  state.lastActualMoveTime = now;
  maybeCommitWaypoint(state, prevMoveTime, now, effects);
  effects.push({
    type: 'wheelZoom',
    rawDelta,
    clientX: meta.clientX,
    clientY: meta.clientY,
    isSynthetic: meta.isSynthetic,
  });
  return effects;
}

export function transitionWheelEvent(
  state: GestureMachineState,
  input: {
    deltaY: number;
    deltaMode: number;
    viewportHeight: number;
    ctrlKey?: boolean;
    clientX?: number;
    clientY?: number;
    isTrusted?: boolean;
  },
  now: number,
): GestureEffect[] {
  let deltaPx = Number.isFinite(input.deltaY) ? input.deltaY : 0;
  if (input.deltaMode === 1) {
    deltaPx *= 32;
  } else if (input.deltaMode === 2) {
    deltaPx *= input.viewportHeight || 800;
  }
  if (!Number.isFinite(deltaPx) || Math.abs(deltaPx) < 1e-9) {
    return [];
  }

  const effects: GestureEffect[] = [];
  state.isWheelActive = true;
  effects.push({ type: 'primeViewportCache' });
  effects.push({ type: 'startInteraction', interactionType: 2, resetThrottle: false });

  // Trackpad pinch gestures dispatch small deltaY values with ctrlKey=true;
  // Firefox line-mode (deltaMode=1) already scales deltaY by 32px so keep 0.001 gain.
  const wheelGain = input.ctrlKey && input.deltaMode !== 1 ? 0.004 : 0.001;
  const rawIncrement = -deltaPx * wheelGain;
  if (Number.isFinite(rawIncrement)) {
    state.pendingWheelDelta += rawIncrement;
  }

  const isSynthetic = input.isTrusted === false;
  const hasExplicitPointer =
    typeof input.clientX === 'number' &&
    typeof input.clientY === 'number' &&
    Number.isFinite(input.clientX) &&
    Number.isFinite(input.clientY) &&
    !(input.clientX === 0 && input.clientY === 0 && isSynthetic);

  if (hasExplicitPointer) {
    state.lastPointerPos = { x: input.clientX!, y: input.clientY! };
  }

  state.pendingWheelMeta = {
    clientX: input.clientX,
    clientY: input.clientY,
    isSynthetic,
  };

  effects.push({ type: 'scheduleWheelSettle', delayMs: WHEEL_SETTLE_MS });
  effects.push({ type: 'clearSessionAnchors' });

  if (now - state.lastViewUpdate < GESTURE_THROTTLE_MS) {
    if (!state.hasWheelFlushTimer && Math.abs(state.pendingWheelDelta) >= 1e-12) {
      state.hasWheelFlushTimer = true;
      effects.push({ type: 'scheduleWheelFlush', delayMs: GESTURE_THROTTLE_MS });
    }
    return effects;
  }

  effects.push({ type: 'clearWheelFlushTimer' });
  return [...effects, ...transitionWheelFlush(state, now)];
}

export function transitionWheelSettle(state: GestureMachineState, now: number): GestureEffect[] {
  const effects: GestureEffect[] = [{ type: 'clearWheelFlushTimer' }];
  effects.push(...transitionWheelFlush(state, now));
  state.lastViewUpdate = -Infinity;
  state.gestureWaypointCommitted = false;
  effects.push({ type: 'refreshInterior' });
  if (!state.lastTouch) {
    state.isWheelActive = false;
    effects.push({ type: 'invalidateViewportCache' });
    effects.push({ type: 'endInteraction' });
  } else {
    state.isWheelActive = false;
    effects.push({ type: 'setInteractionType', interactionType: 1 });
  }
  return effects;
}

export function transitionDoubleClick(
  state: GestureMachineState,
  input: {
    button: number | undefined;
    clientX: number;
    clientY: number;
    altKey: boolean;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
  },
  now: number,
): GestureEffect[] {
  if (now - state.lastTouchEventTime < 500) {
    return [];
  }
  if (input.button !== undefined && input.button !== 0) return [];
  if (state.mouseDragTravel >= 6) return [];
  if (input.altKey && !input.ctrlKey && !input.metaKey && !input.shiftKey) {
    state.lastPointerPos = { x: input.clientX, y: input.clientY };
    return [{ type: 'surfaceOneLevel', clientX: input.clientX, clientY: input.clientY }];
  }
  if (input.shiftKey || input.ctrlKey || input.metaKey || input.altKey) return [];
  state.lastPointerPos = { x: input.clientX, y: input.clientY };
  return [{ type: 'dive', clientX: input.clientX, clientY: input.clientY }];
}
