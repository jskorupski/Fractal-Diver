/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import {
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useRef,
} from 'react';
import * as THREE from 'three';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import {
  GESTURE_THROTTLE_MS,
  type GestureEffect,
  type GestureMachineState,
  type Point2D,
  createInitialGestureState,
  resetGestureOnContextChange,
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
} from '../interaction/gestureMachine';
import {
  type InteractionDeDeps,
  type StickyOrbitRecord,
  type ViewportBounds,
  canReuseStickyOrbitSession,
  createStaticLookSession,
  createStickyOrbitRecord,
  projectScreenToRay,
  resolveDiveWithInterior,
  stepContextAwareOrbit,
  stepDepthLockedPan,
  stepPowersOfTenZoom,
} from '../interaction/kinematics';
import {
  type OrbitSessionResult,
  getCameraFocalLength,
  probeRay64,
  resolveOrbitSession,
  withSlicerInvert,
} from '../utils/cpuFractalDE';
import { getCameraUpY, readCameraState, writeSyncedCamera } from '../camera/state';

export interface InteractionProps {
  fractalType: number;
  isInteracting: boolean;
  isInside?: boolean;
  navMode?: 'inspect' | 'fly';
  setIsInteracting: (interacting: boolean) => void;
  setInteractionType: (type: number) => void;
  updateCurrentView: (updates: any) => void;
  setFractalViews: React.Dispatch<React.SetStateAction<any>>;
  settleTimeRef: React.MutableRefObject<number>;
  setIsSettledQualityLocked: (locked: boolean) => void;
  containerRef?: React.RefObject<HTMLElement | null>;
  adaptiveIterations?: number;
  currentView?: any;
  cameraJumpId?: number;
  keyboardDragResetNonce?: number;
  onGestureWaypoint?: (snapshotView: any) => void;
  onBeforeDive?: (snapshotView: any) => void;
  onStartTransition?: () => void;
  onReticleCue?: (x: number, y: number, kind: 'dive' | 'phase' | 'surface') => void;
  onSurfaceOneLevel?: (screenX: number, screenY: number) => void;
  onInteriorChange?: (isInside: boolean) => void;
}

const DE_DEPS: InteractionDeDeps = {
  get probeRay64() {
    return probeRay64;
  },
  get resolveOrbitSession() {
    return resolveOrbitSession;
  },
};

function attachWindowGuards(
  cleanupRef: React.MutableRefObject<(() => void) | null>,
  onEnd: (ev?: Event) => void,
  includeMouseGuards: boolean,
): void {
  if (cleanupRef.current && !includeMouseGuards) return;
  cleanupRef.current?.();
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const onBlur = () => onEnd();
  const onVisibility = () => {
    if (document.hidden) onEnd();
  };
  const onPointerCancel = () => onEnd();
  const onContextMenu = (ev: Event) => {
    if (!ev.defaultPrevented) onEnd();
  };
  if (includeMouseGuards) {
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('contextmenu', onContextMenu);
  }
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  cleanupRef.current = () => {
    if (includeMouseGuards) {
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('contextmenu', onContextMenu);
    }
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/**
 * Thin React/DOM adapter wiring StrictMode-safe view tracking, `ResizeObserver` viewport
 * bounds caching, wheel timers, and window/document guards onto the pure gesture machine
 * and camera kinematics modules.
 */
export function useFractalInteraction({
  fractalType,
  isInteracting,
  isInside,
  navMode = 'inspect',
  setIsInteracting,
  setInteractionType,
  updateCurrentView: _updateCurrentView,
  setFractalViews,
  settleTimeRef,
  setIsSettledQualityLocked,
  containerRef,
  adaptiveIterations,
  currentView,
  cameraJumpId,
  keyboardDragResetNonce,
  onGestureWaypoint,
  onBeforeDive,
  onStartTransition,
  onReticleCue,
  onSurfaceOneLevel,
  onInteriorChange,
}: InteractionProps) {
  const machineRef = useRef<GestureMachineState | null>(null);
  if (!machineRef.current) machineRef.current = createInitialGestureState();

  const lastActualMoveTimeRef = useRef<number>(-Infinity);
  const wheelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cleanupMouseGuardsRef = useRef<(() => void) | null>(null);
  const cleanupTouchGuardsRef = useRef<(() => void) | null>(null);
  const panDepthRef = useRef<number | null>(null);
  const orbitSessionRef = useRef<OrbitSessionResult | null>(null);
  const stickyOrbitRef = useRef<StickyOrbitRecord | null>(null);
  const isInsidePropRef = useRef<boolean | undefined>(isInside);
  isInsidePropRef.current = isInside;
  const wasInsideRef = useRef<boolean | null>(typeof isInside === 'boolean' ? isInside : null);
  const pendingDiveFxRef = useRef<{
    preSnap: any;
    x: number;
    y: number;
    kind: 'dive' | 'phase';
    isInside: boolean;
  } | null>(null);
  const cachedViewportBoundsRef = useRef<{ key: EventTarget | null; bounds: ViewportBounds } | null>(null);
  const isInteractingRef = useRef<boolean>(isInteracting);
  isInteractingRef.current = isInteracting;
  const sessionUpSignRef = useRef<1 | -1>(1);
  const adaptiveIterationsRef = useRef<number | undefined>(adaptiveIterations);
  adaptiveIterationsRef.current = adaptiveIterations;
  const navModeRef = useRef<'inspect' | 'fly'>(navMode);
  navModeRef.current = navMode;
  const isMountedRef = useRef<boolean>(true);

  const ownViewsRef = useRef<WeakSet<object>>(new WeakSet());
  const hasCurrentViewPropRef = useRef<boolean>(currentView !== undefined);
  hasCurrentViewPropRef.current = currentView !== undefined;
  const currentViewRef = useRef<any>(currentView);
  const prevPropViewRef = useRef<any>(currentView);
  if (currentView !== prevPropViewRef.current) {
    const prevProp = prevPropViewRef.current;
    const isExternal = Boolean(currentView && typeof currentView === 'object') && !ownViewsRef.current.has(currentView);
    prevPropViewRef.current = currentView;
    if (isExternal || prevProp === currentViewRef.current) currentViewRef.current = currentView;
    if (isExternal) {
      orbitSessionRef.current = null;
      stickyOrbitRef.current = null;
      panDepthRef.current = null;
    }
  }

  const onGestureWaypointRef = useRef(onGestureWaypoint);
  onGestureWaypointRef.current = onGestureWaypoint;
  const onBeforeDiveRef = useRef(onBeforeDive);
  onBeforeDiveRef.current = onBeforeDive;
  const onStartTransitionRef = useRef(onStartTransition);
  onStartTransitionRef.current = onStartTransition;
  const onReticleCueRef = useRef(onReticleCue);
  onReticleCueRef.current = onReticleCue;
  const onSurfaceOneLevelRef = useRef(onSurfaceOneLevel);
  onSurfaceOneLevelRef.current = onSurfaceOneLevel;
  const onInteriorChangeRef = useRef(onInteriorChange);
  onInteriorChangeRef.current = onInteriorChange;

  useEffect(() => {
    if (typeof isInside === 'boolean') wasInsideRef.current = isInside;
  }, [isInside]);

  const emitInteriorState = useCallback((nextInside: boolean) => {
    if (wasInsideRef.current !== nextInside) {
      wasInsideRef.current = nextInside;
      onInteriorChangeRef.current?.(nextInside);
    }
  }, []);

  const commitComputedView = useCallback(
    (current: any, next: any) => {
      if (!next || next === current) return false;
      if (typeof next === 'object') ownViewsRef.current.add(next);
      const curPos = current?.position;
      const nextPos = next.position;
      if (
        !curPos || !nextPos ||
        nextPos[0] !== curPos[0] || nextPos[1] !== curPos[1] || nextPos[2] !== curPos[2] ||
        next.focusDist !== current?.focusDist
      ) {
        machineRef.current!.gestureChangedPosOrFocus = true;
      }
      currentViewRef.current = next;
      setFractalViews((prev: any) => {
        const existing = prev[fractalType];
        if (existing === next) return prev;
        if (existing && existing !== current) {
          return {
            ...prev,
            [fractalType]: writeSyncedCamera(existing, readCameraState(next)),
          };
        }
        return { ...prev, [fractalType]: next };
      });
      return true;
    },
    [fractalType, setFractalViews],
  );

  const applyFractalViewUpdate = useCallback(
    (
      updaterFn: (cur: any) => any,
      onCommitted?: (current: any, next: any) => void,
    ) => {
      const snap = hasCurrentViewPropRef.current ? currentViewRef.current : null;
      if (snap) {
        const next = updaterFn(snap);
        if (!next || next === snap) {
          onCommitted?.(snap, snap);
          return;
        }
        onCommitted?.(snap, next);
        commitComputedView(snap, next);
        return;
      }

      // Fallback when caller mounts without passing currentView prop: guard updater against
      // StrictMode double-invoke side effects by committing ref updates on the first call only.
      let computed = false;
      let capturedCur: any;
      let capturedNext: any;
      setFractalViews((prev: any) => {
        const current = prev[fractalType];
        if (computed) {
          if (!capturedNext || capturedNext === current) return prev;
          return { ...prev, [fractalType]: capturedNext };
        }
        computed = true;
        capturedCur = current;
        const next = updaterFn(current);
        capturedNext = next;
        if (!next || next === current) return prev;
        if (typeof next === 'object') ownViewsRef.current.add(next);
        const curPos = current?.position;
        const nextPos = next.position;
        if (
          !curPos || !nextPos ||
          nextPos[0] !== curPos[0] || nextPos[1] !== curPos[1] || nextPos[2] !== curPos[2] ||
          next.focusDist !== current?.focusDist
        ) {
          machineRef.current!.gestureChangedPosOrFocus = true;
        }
        currentViewRef.current = next;
        return { ...prev, [fractalType]: next };
      });
      if (computed && capturedCur) {
        onCommitted?.(capturedCur, capturedNext ?? capturedCur);
      }
    },
    [commitComputedView, fractalType, setFractalViews],
  );

  const getViewportBounds = useCallback(
    (fallbackTarget?: EventTarget | null): ViewportBounds => {
      const containerEl = containerRef?.current ?? null;
      const cacheKey: EventTarget | null = containerEl ?? fallbackTarget ?? null;
      const cached = cachedViewportBoundsRef.current;
      if (cached && cached.key === cacheKey) return cached.bounds;

      const cRect = containerEl?.getBoundingClientRect?.();
      const targetR = cRect && cRect.width > 0 && cRect.height > 0
        ? cRect
        : (fallbackTarget as HTMLElement | null)?.getBoundingClientRect?.();
      const bounds: ViewportBounds = targetR && targetR.width > 0 && targetR.height > 0
        ? { left: targetR.left, top: targetR.top, width: targetR.width, height: targetR.height, hasRealRect: true }
        : {
            left: 0,
            top: 0,
            width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280,
            height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720,
            hasRealRect: false,
          };

      const st = machineRef.current!;
      if (st.isMouseDragging || st.lastTouch !== null || st.isWheelActive) {
        cachedViewportBoundsRef.current = { key: cacheKey, bounds };
      }
      return bounds;
    },
    [containerRef],
  );

  const getFocalAndViewport = useCallback(
    (fallbackTarget?: EventTarget | null) => {
      const viewport = getViewportBounds(fallbackTarget);
      return { viewport, focal: getCameraFocalLength(navModeRef.current, viewport.width, viewport.height) };
    },
    [getViewportBounds],
  );

  const screenToRay = useCallback(
    (clientX: number | undefined, clientY: number | undefined, rotation: THREE.Quaternion, isSyntheticEvent = false, fallbackTarget?: EventTarget | null): THREE.Vector3 => {
      const { viewport, focal } = getFocalAndViewport(fallbackTarget);
      return projectScreenToRay(clientX, clientY, viewport, rotation, focal, machineRef.current?.lastPointerPos ?? null, isSyntheticEvent);
    },
    [getFocalAndViewport],
  );

  const refreshInteriorFromView = useCallback(
    (viewObj: any) => {
      if (!viewObj) return;
      const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
      const { focal } = getFocalAndViewport();
      const session = DE_DEPS.resolveOrbitSession!(
        fractalType,
        readCameraState(viewObj),
        viewObj?.parameters ?? def.defaults.parameters,
        adaptiveIterationsRef.current ?? def.perfProfile.quality.defaultSettledIterations,
        withSlicerInvert(viewObj?.slicer ?? def.defaults.slicer, viewObj?.renderConfig),
        focal,
        stickyOrbitRef.current ? undefined : { isInsideOnly: true },
      );
      if (session.isInside) {
        stickyOrbitRef.current = null;
      } else if (stickyOrbitRef.current) {
        stickyOrbitRef.current = {
          ...stickyOrbitRef.current,
          session: {
            ...stickyOrbitRef.current.session,
            eyeClearance: session.eyeClearance,
          },
        };
      }
      emitInteriorState(session.isInside);
    },
    [emitInteriorState, fractalType, getFocalAndViewport],
  );

  const resolveDragOrbitSession = useCallback(
    (isAltOrbit: boolean, fallbackTarget?: EventTarget | null): OrbitSessionResult | null => {
      let preSession = orbitSessionRef.current;
      if (preSession || !currentViewRef.current) return preSession;
      const cur = currentViewRef.current;
      const cam = readCameraState(cur);
      if (navModeRef.current === 'fly' || isAltOrbit) {
        stickyOrbitRef.current = null;
      }
      if (navModeRef.current === 'fly' || (isAltOrbit && wasInsideRef.current === true)) {
        preSession = createStaticLookSession(cam, Boolean(wasInsideRef.current));
        orbitSessionRef.current = preSession;
        return preSession;
      }
      const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
      const params = cur?.parameters ?? def.defaults.parameters;
      const rawSlicer = withSlicerInvert(cur?.slicer ?? def.defaults.slicer, cur?.renderConfig);
      if (!isAltOrbit && canReuseStickyOrbitSession(stickyOrbitRef.current, cam, params, rawSlicer)) {
        preSession = stickyOrbitRef.current.session;
        orbitSessionRef.current = preSession;
        emitInteriorState(false);
        return preSession;
      }
      const { focal } = getFocalAndViewport(fallbackTarget);
      preSession = DE_DEPS.resolveOrbitSession!(
        fractalType,
        cam,
        params,
        adaptiveIterationsRef.current ?? def.perfProfile.quality.defaultSettledIterations,
        rawSlicer,
        focal,
      );
      orbitSessionRef.current = preSession;
      emitInteriorState(preSession.isInside);
      return preSession;
    },
    [emitInteriorState, fractalType, getFocalAndViewport],
  );

  const executeDiveAt = useCallback(
    (clientX: number, clientY: number, targetEl?: EventTarget | null) => {
      const { viewport, focal } = getFocalAndViewport(targetEl);
      const commitFx = (preSnap: any, kind: 'dive' | 'phase', nextInside: boolean) => {
        onBeforeDiveRef.current?.(preSnap);
        onStartTransitionRef.current?.();
        onReticleCueRef.current?.(clientX, clientY, kind);
        emitInteriorState(nextInside);
        orbitSessionRef.current = null;
        stickyOrbitRef.current = null;
        panDepthRef.current = null;
        const now = performance.now();
        machineRef.current!.lastActualMoveTime = now;
        lastActualMoveTimeRef.current = now;
      };
      const runDive = (viewObj: any) =>
        resolveDiveWithInterior({
          viewObj, fractalType, clientX, clientY, viewport, focalLength: focal,
          lastPointerPos: machineRef.current?.lastPointerPos ?? null,
          navMode: navModeRef.current, adaptiveIterations: adaptiveIterationsRef.current, deps: DE_DEPS,
        });

      const curSnap = currentViewRef.current;
      if (curSnap) {
        const computed = runDive(curSnap);
        if (!computed) return;
        commitFx(curSnap, computed.dive.kind, computed.isInside);
        setFractalViews((prev: any) => {
          const next = writeSyncedCamera(prev[fractalType], computed.dive.cam);
          if (next && typeof next === 'object') ownViewsRef.current.add(next);
          currentViewRef.current = next;
          return { ...prev, [fractalType]: next };
        });
        return;
      }

      let handled = false;
      setFractalViews((prev: any) => {
        const viewObj = prev[fractalType];
        const computed = runDive(viewObj);
        if (!computed) return prev;
        if (!handled) {
          handled = true;
          pendingDiveFxRef.current = { preSnap: viewObj, x: clientX, y: clientY, kind: computed.dive.kind, isInside: computed.isInside };
        }
        const next = writeSyncedCamera(viewObj, computed.dive.cam);
        if (next && typeof next === 'object') ownViewsRef.current.add(next);
        currentViewRef.current = next;
        return { ...prev, [fractalType]: next };
      });
      const flushFx = () => {
        if (!isMountedRef.current) {
          pendingDiveFxRef.current = null;
          return true;
        }
        const fx = pendingDiveFxRef.current;
        if (!fx) return false;
        pendingDiveFxRef.current = null;
        commitFx(fx.preSnap, fx.kind, fx.isInside);
        return true;
      };
      if (!flushFx()) queueMicrotask(flushFx);
    },
    [emitInteriorState, fractalType, getFocalAndViewport, setFractalViews],
  );

  const runEffectsRef = useRef<(effects: GestureEffect[], targetEl?: EventTarget | null) => void>(() => {});
  const handleTouchCancelRef = useRef<() => void>(() => {});
  const handleMouseUpRef = useRef<(e?: ReactMouseEvent | MouseEvent) => void>(() => {});

  const runEffects = useCallback(
    (effects: GestureEffect[], targetEl?: EventTarget | null) => {
      const state = machineRef.current!;
      for (const eff of effects) {
        switch (eff.type) {
          case 'attachTouchGuards':
            attachWindowGuards(cleanupTouchGuardsRef, () => handleTouchCancelRef.current(), false);
            break;
          case 'cleanupTouchGuards':
            cleanupTouchGuardsRef.current?.();
            cleanupTouchGuardsRef.current = null;
            break;
          case 'attachMouseGuards':
            attachWindowGuards(
              cleanupMouseGuardsRef,
              (ev) => handleMouseUpRef.current(ev && ev.type === 'mouseup' ? (ev as MouseEvent) : undefined),
              true,
            );
            break;
          case 'cleanupMouseGuards':
            cleanupMouseGuardsRef.current?.();
            cleanupMouseGuardsRef.current = null;
            break;
          case 'clearWheelTimers':
            if (wheelTimeoutRef.current) { clearTimeout(wheelTimeoutRef.current); wheelTimeoutRef.current = null; }
            if (wheelFlushTimerRef.current) { clearTimeout(wheelFlushTimerRef.current); wheelFlushTimerRef.current = null; }
            break;
          case 'clearWheelFlushTimer':
            if (wheelFlushTimerRef.current) { clearTimeout(wheelFlushTimerRef.current); wheelFlushTimerRef.current = null; }
            break;
          case 'scheduleWheelSettle':
            if (wheelTimeoutRef.current) clearTimeout(wheelTimeoutRef.current);
            wheelTimeoutRef.current = setTimeout(() => {
              wheelTimeoutRef.current = null;
              runEffectsRef.current(transitionWheelSettle(machineRef.current!, performance.now()), targetEl);
            }, eff.delayMs);
            break;
          case 'scheduleWheelFlush':
            wheelFlushTimerRef.current = setTimeout(() => {
              wheelFlushTimerRef.current = null;
              runEffectsRef.current(transitionWheelFlush(machineRef.current!, performance.now()), targetEl);
            }, eff.delayMs);
            break;
          case 'startInteraction':
            setIsInteracting(true);
            setInteractionType(eff.interactionType);
            settleTimeRef.current = 0;
            setIsSettledQualityLocked(false);
            break;
          case 'setInteractionType': setInteractionType(eff.interactionType); break;
          case 'endInteraction': setIsInteracting(false); setInteractionType(0); break;
          case 'clearSessionAnchors': panDepthRef.current = null; orbitSessionRef.current = null; break;
          case 'clearPanDepth': panDepthRef.current = null; break;
          case 'clearOrbitSession': orbitSessionRef.current = null; break;
          case 'invalidateViewportCache': cachedViewportBoundsRef.current = null; break;
          case 'primeViewportCache': getViewportBounds(targetEl); break;
          case 'initSessionUpSign': {
            const cur = currentViewRef.current;
            const rot = cur?.rotation;
            sessionUpSignRef.current = rot
              ? (getCameraUpY(rot) < 0 ? -1 : 1)
              : 1;
            break;
          }
          case 'commitGestureWaypoint':
            if (currentViewRef.current) onGestureWaypointRef.current?.(currentViewRef.current);
            break;
          case 'orbit': {
            const preSession = resolveDragOrbitSession(eff.forceStationaryLook, targetEl);
            const { viewport, focal } = getFocalAndViewport(targetEl);
            const isStationary = eff.forceStationaryLook || navModeRef.current === 'fly';
            if (isStationary) {
              stickyOrbitRef.current = null;
            }
            let lastOrbitRes: ReturnType<typeof stepContextAwareOrbit> | null = null;
            applyFractalViewUpdate(
              (current) => {
                const res = stepContextAwareOrbit({
                  current, fractalType, dx: eff.dx, dy: eff.dy, inputKind: eff.inputKind,
                  viewport, focalLength: focal, preResolvedSession: preSession,
                  orbitSession: orbitSessionRef.current,
                  stickyOrbit: isStationary ? null : stickyOrbitRef.current,
                  navMode: navModeRef.current,
                  wasInside: wasInsideRef.current, forceStationaryLook: eff.forceStationaryLook,
                  sessionUpSign: sessionUpSignRef.current, adaptiveIterations: adaptiveIterationsRef.current, deps: DE_DEPS,
                });
                lastOrbitRes = res;
                return res.view;
              },
              () => {
                if (!lastOrbitRes) return;
                orbitSessionRef.current = lastOrbitRes.session;
                const def = getFractalDefinition(isValidFractalId(fractalType) ? fractalType : 0);
                stickyOrbitRef.current =
                  isStationary || !lastOrbitRes.session
                    ? null
                    : createStickyOrbitRecord(
                        lastOrbitRes.session,
                        lastOrbitRes.view &&
                        Array.isArray(lastOrbitRes.view.position) &&
                        typeof lastOrbitRes.view.focusDist === 'number'
                          ? lastOrbitRes.view
                          : readCameraState(lastOrbitRes.view),
                        lastOrbitRes.view?.parameters,
                        withSlicerInvert(
                          lastOrbitRes.view?.slicer ?? def.defaults.slicer,
                          lastOrbitRes.view?.renderConfig,
                        ),
                      );
              },
            );
            break;
          }
          case 'pan': {
            stickyOrbitRef.current = null;
            const { viewport, focal } = getFocalAndViewport(targetEl);
            let nextPanDepth = panDepthRef.current;
            applyFractalViewUpdate(
              (current) => {
                const res = stepDepthLockedPan({
                  current, fractalType, dx: eff.dx, dy: eff.dy,
                  pointerX: eff.pointerX, pointerY: eff.pointerY, viewport, focalLength: focal,
                  panDepth: panDepthRef.current, lastPointerPos: state.lastPointerPos,
                  adaptiveIterations: adaptiveIterationsRef.current, deps: DE_DEPS,
                });
                nextPanDepth = res.panDepth;
                return res.view;
              },
              () => {
                panDepthRef.current = nextPanDepth;
              },
            );
            break;
          }
          case 'pinchZoom':
          case 'wheelZoom': {
            stickyOrbitRef.current = null;
            const { viewport, focal } = getFocalAndViewport(targetEl);
            const px = eff.type === 'pinchZoom' ? eff.pointerX : eff.clientX;
            const py = eff.type === 'pinchZoom' ? eff.pointerY : eff.clientY;
            const synth = eff.type === 'wheelZoom' ? eff.isSynthetic : false;
            applyFractalViewUpdate((current) =>
              stepPowersOfTenZoom({
                current, fractalType, rawDelta: eff.rawDelta, pointerX: px, pointerY: py,
                isSyntheticEvent: synth, viewport, focalLength: focal,
                lastPointerPos: state.lastPointerPos, adaptiveIterations: adaptiveIterationsRef.current, deps: DE_DEPS,
              }),
            );
            break;
          }
          case 'refreshInterior':
            if (currentViewRef.current) refreshInteriorFromView(currentViewRef.current);
            break;
          case 'surfaceOneLevel':
            stickyOrbitRef.current = null;
            onSurfaceOneLevelRef.current?.(eff.clientX, eff.clientY);
            break;
          case 'dive':
            executeDiveAt(eff.clientX, eff.clientY, targetEl);
            break;
        }
      }
      if (state.lastActualMoveTime > lastActualMoveTimeRef.current) {
        lastActualMoveTimeRef.current = state.lastActualMoveTime;
      }
    },
    [
      applyFractalViewUpdate, executeDiveAt, fractalType, getFocalAndViewport, getViewportBounds,
      refreshInteriorFromView, resolveDragOrbitSession, setInteractionType, setIsInteracting,
      setIsSettledQualityLocked, settleTimeRef,
    ],
  );
  runEffectsRef.current = runEffects;

  useEffect(() => {
    wasInsideRef.current = typeof isInsidePropRef.current === 'boolean' ? isInsidePropRef.current : null;
    stickyOrbitRef.current = null;
    const effs: GestureEffect[] = [];
    resetGestureOnContextChange(machineRef.current!, effs);
    runEffectsRef.current(effs);
  }, [fractalType, cameraJumpId, navMode]);

  useEffect(() => {
    if (!keyboardDragResetNonce) return;
    stickyOrbitRef.current = null;
    runEffectsRef.current([{ type: 'clearSessionAnchors' }, { type: 'initSessionUpSign' }]);
  }, [keyboardDragResetNonce]);

  useEffect(() => {
    const invalidate = () => { cachedViewportBoundsRef.current = null; };
    if (typeof window !== 'undefined') window.addEventListener('resize', invalidate);
    const el = containerRef?.current;
    const ro = typeof ResizeObserver !== 'undefined' && typeof Element !== 'undefined' && el instanceof Element
      ? new ResizeObserver(invalidate)
      : null;
    ro?.observe(el!);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('resize', invalidate);
      ro?.disconnect();
    };
  }, [containerRef]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (wheelTimeoutRef.current) clearTimeout(wheelTimeoutRef.current);
      if (wheelFlushTimerRef.current) clearTimeout(wheelFlushTimerRef.current);
      cleanupMouseGuardsRef.current?.();
      cleanupTouchGuardsRef.current?.();
    };
  }, []);

  const touchOneScratchRef = useRef<[Point2D]>([{ x: 0, y: 0 }]);
  const touchTwoScratchRef = useRef<[Point2D, Point2D]>([{ x: 0, y: 0 }, { x: 0, y: 0 }]);

  const handleTouchStart = useCallback((e: ReactTouchEvent) => {
    const touches = e.touches;
    const n = touches.length;
    if (n === 1) {
      const buf = touchOneScratchRef.current;
      buf[0].x = touches[0].clientX;
      buf[0].y = touches[0].clientY;
      runEffects(transitionTouchSessionStart(machineRef.current!, buf, performance.now(), false), e.currentTarget);
      return;
    }
    if (n === 2) {
      const buf = touchTwoScratchRef.current;
      buf[0].x = touches[0].clientX;
      buf[0].y = touches[0].clientY;
      buf[1].x = touches[1].clientX;
      buf[1].y = touches[1].clientY;
      runEffects(transitionTouchSessionStart(machineRef.current!, buf, performance.now(), false), e.currentTarget);
      return;
    }
    runEffects(transitionTouchSessionStart(machineRef.current!, Array.from(touches, (t) => ({ x: t.clientX, y: t.clientY })), performance.now(), false), e.currentTarget);
  }, [runEffects]);

  const handleTouchMove = useCallback((e: ReactTouchEvent) => {
    const st = machineRef.current!;
    const touches = e.touches;
    const n = touches.length;
    const now = performance.now();
    if (n !== 1 && n !== 2) {
      st.lastTouchEventTime = now;
      return;
    }
    if (
      now - st.lastViewUpdate < GESTURE_THROTTLE_MS &&
      (!st.twoFingerTap || st.twoFingerTap.moved)
    ) {
      st.lastTouchEventTime = now;
      return;
    }
    if (n === 1) {
      const t0 = touches[0];
      const buf = touchOneScratchRef.current;
      buf[0].x = t0.clientX;
      buf[0].y = t0.clientY;
      runEffects(transitionTouchMove(st, buf, now), e.currentTarget);
      return;
    }
    const t0 = touches[0];
    const t1 = touches[1];
    const buf = touchTwoScratchRef.current;
    buf[0].x = t0.clientX;
    buf[0].y = t0.clientY;
    buf[1].x = t1.clientX;
    buf[1].y = t1.clientY;
    runEffects(transitionTouchMove(st, buf, now), e.currentTarget);
  }, [runEffects]);

  const handleTouchEnd = useCallback((e: ReactTouchEvent) => {
    const ct = e.changedTouches?.[0];
    const changedPt = ct ? { x: ct.clientX, y: ct.clientY } : undefined;
    const touches = e.touches;
    const n = touches.length;
    if (n === 0) {
      runEffects(transitionTouchEnd(machineRef.current!, [], changedPt, performance.now()), e.currentTarget);
      return;
    }
    if (n === 1) {
      const buf = touchOneScratchRef.current;
      buf[0].x = touches[0].clientX;
      buf[0].y = touches[0].clientY;
      runEffects(transitionTouchEnd(machineRef.current!, buf, changedPt, performance.now()), e.currentTarget);
      return;
    }
    if (n === 2) {
      const buf = touchTwoScratchRef.current;
      buf[0].x = touches[0].clientX;
      buf[0].y = touches[0].clientY;
      buf[1].x = touches[1].clientX;
      buf[1].y = touches[1].clientY;
      runEffects(transitionTouchEnd(machineRef.current!, buf, changedPt, performance.now()), e.currentTarget);
      return;
    }
    runEffects(transitionTouchEnd(machineRef.current!, Array.from(touches, (t) => ({ x: t.clientX, y: t.clientY })), changedPt, performance.now()), e.currentTarget);
  }, [runEffects]);

  const handleTouchCancel = useCallback(() => runEffects(transitionTouchCancel(machineRef.current!)), [runEffects]);
  handleTouchCancelRef.current = handleTouchCancel;

  const handleMouseUp = useCallback((e?: ReactMouseEvent | MouseEvent) => {
    const button = e && typeof e.button === 'number' ? e.button : undefined;
    runEffects(transitionMouseUp(machineRef.current!, button));
  }, [runEffects]);
  handleMouseUpRef.current = handleMouseUp;

  const handleMouseDown = useCallback((e: ReactMouseEvent) => {
    runEffects(transitionMouseDown(machineRef.current!, { button: e.button, clientX: e.clientX, clientY: e.clientY, shiftKey: Boolean(e.shiftKey), altKey: Boolean(e.altKey) }), e.currentTarget);
  }, [runEffects]);

  const handleMouseMove = useCallback((e: ReactMouseEvent) => {
    if ('touches' in e) return;
    runEffects(transitionMouseMove(machineRef.current!, { isInteracting: isInteractingRef.current, isTrusted: Boolean(e.isTrusted), buttons: e.buttons, clientX: e.clientX, clientY: e.clientY, shiftKey: Boolean(e.shiftKey), altKey: Boolean(e.altKey) }, performance.now()), e.currentTarget);
  }, [runEffects]);

  const handleWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    const evt = e as unknown as { clientX?: number; clientY?: number };
    const viewportHeight = e.deltaMode === 2 ? getViewportBounds(e.currentTarget).height : 0;
    runEffects(transitionWheelEvent(machineRef.current!, { deltaY: e.deltaY, deltaMode: e.deltaMode, viewportHeight, ctrlKey: Boolean(e.ctrlKey), clientX: evt.clientX, clientY: evt.clientY, isTrusted: e.isTrusted }, performance.now()), e.currentTarget);
  }, [getViewportBounds, runEffects]);

  const handleDoubleClick = useCallback((e: ReactMouseEvent) => {
    runEffects(transitionDoubleClick(machineRef.current!, { button: e.button, clientX: e.clientX, clientY: e.clientY, altKey: Boolean(e.altKey), shiftKey: Boolean(e.shiftKey), ctrlKey: Boolean(e.ctrlKey), metaKey: Boolean(e.metaKey) }, performance.now()), e.currentTarget);
  }, [runEffects]);

  return {
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleWheel,
    handleDoubleClick,
    screenToRay,
    lastActualMoveTimeRef,
  };
}
