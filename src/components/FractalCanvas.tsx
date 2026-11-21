/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useMemo, useRef, useEffect, useState, useCallback, TouchEvent as ReactTouchEvent } from 'react';
import * as THREE from 'three';

import {
  WebGPURenderer,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import {
  uniform,
  uv,
  int,
} from 'three/tsl';

import { renderFractal } from '../shaders/fractalEngine';
import {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  LARGE_VIEWPORT_PIXEL_THRESHOLD,
  MIN_LARGE_VIEWPORT_INTERACTIVE_DPR,
  getDprBounds,
  calculateTargetDpr,
} from '../utils/dpr';

export {
  INTERACTIVE_PIXEL_BUDGET,
  SETTLED_PIXEL_BUDGET,
  MAX_INTERACTIVE_DPR,
  MAX_SETTLED_DPR,
  LARGE_VIEWPORT_PIXEL_THRESHOLD,
  MIN_LARGE_VIEWPORT_INTERACTIVE_DPR,
  getDprBounds,
  calculateTargetDpr,
};

/**
 * Props for the FractalCanvas component.
 */
interface FractalCanvasProps {
  fractalType: number;
  zoom: number;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
  parameters: {
    qualityOffset: number;
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  isInteracting: boolean;
  interactionType: number;
  adaptiveIterations: number;        // Max iterations during interaction (targets 30fps)
  adaptiveSettledIterations: number; // Max iterations when settled (targets 5fps progressive refinement)
  interactiveSteps: number;
  settledSteps: number;
  interactiveEpsilon: number;
  settledEpsilon: number;
  interactiveResolutionScale?: number;
  settledResolutionScale?: number;
  onDprChange?: (dpr: number) => void;
  isSettledQualityLocked?: boolean;
  onFrameTime?: (delta: number, isMoving: boolean) => void;
  settleTimeRef: React.MutableRefObject<number>;
  isVisible: boolean;
  slicerEnabled: boolean;
  slicerOffset: number;
  slicerAxis: number;
  onTouchStart: (e: ReactTouchEvent) => void;
  onTouchMove: (e: ReactTouchEvent) => void;
  onTouchEnd: (e: ReactTouchEvent) => void;
  onMouseDown: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onMouseUp: () => void;
  onMouseLeave: () => void;
}

const tempMat4 = new THREE.Matrix4();

/**
 * FractalCanvas Component.
 * Manages the Three.js `WebGPURenderer` fullscreen quad scene (`OrthographicCamera` + `PlaneGeometry(2, 2)`)
 * directly via a demand-scheduled `requestAnimationFrame` loop. Applies frame-rate independent
 * exponential camera damping (`1 - exp(-12 * delta)`), 4-tier adaptive DPR scaling, `ResizeObserver`
 * sizing on `containerRef`, and `device.lost` recovery while stopping Three.js's internal animation
 * timer so settled idle frames consume zero main-thread RAF ticks and zero GPU work.
 */
export default function FractalCanvas(props: FractalCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WebGPURenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const [isReady, setIsReady] = useState(false);
  const isReadyRef = useRef(false);
  const [retryCount, setRetryCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState('INITIALIZING WEBGPU...');
  const [isDprSettled, setIsDprSettled] = useState(() => !props.isInteracting);
  const isDprSettledRef = useRef(isDprSettled);
  isDprSettledRef.current = isDprSettled;
  const [appliedDpr, setAppliedDpr] = useState(1);
  const lastConfiguredRef = useRef<{ width: number; height: number; dpr: number } | null>(null);

  const activeResolutionScale = isDprSettled
    ? (props.settledResolutionScale ?? 1)
    : (props.interactiveResolutionScale ?? 1);
  const resolutionScaleRef = useRef(activeResolutionScale);
  resolutionScaleRef.current = activeResolutionScale;

  const propsRef = useRef(props);
  propsRef.current = props;

  const onDprChangeRef = useRef(props.onDprChange);
  onDprChangeRef.current = props.onDprChange;

  const smoothedZoom = useRef(props.zoom);
  const smoothedOffset = useRef(props.offset.clone());
  const smoothedRotation = useRef(props.rotation.clone());
  const targetRotationRef = useRef(props.rotation.clone());
  targetRotationRef.current.copy(props.rotation);

  const rafIdRef = useRef<number | null>(null);
  const lastFrameTimeRef = useRef<number | null>(null);
  const initChainRef = useRef<Promise<void> | null>(null);

  const uniforms = useMemo(
    () => ({
      uniformResolution: uniform(
        new THREE.Vector2(
          (typeof window !== 'undefined' ? window.innerWidth : 1) || 1,
          (typeof window !== 'undefined' ? window.innerHeight : 1) || 1,
        ),
      ),
      uniformType: uniform(Math.floor(propsRef.current.fractalType)),
      uniformZoom: uniform(propsRef.current.zoom),
      uniformOffset: uniform(propsRef.current.offset.clone()),
      uniformRotation: uniform(
        new THREE.Matrix3().setFromMatrix4(
          new THREE.Matrix4().makeRotationFromQuaternion(smoothedRotation.current),
        ),
      ),
      uniformInteracting: uniform(propsRef.current.isInteracting ? 1.0 : 0.0),
      uniformInteractionType: uniform(Math.floor(propsRef.current.interactionType)),
      uniformAdaptiveIterations: uniform(propsRef.current.adaptiveIterations),
      uniformAdaptiveSettledIterations: uniform(propsRef.current.adaptiveSettledIterations),
      uniformSettleTime: uniform(propsRef.current.settleTimeRef.current),
      uniformInteractiveSteps: uniform(propsRef.current.interactiveSteps),
      uniformSettledSteps: uniform(propsRef.current.settledSteps),
      uniformInteractiveEpsilon: uniform(propsRef.current.interactiveEpsilon),
      uniformSettledEpsilon: uniform(propsRef.current.settledEpsilon),
      uniformSlicerEnabled: uniform(propsRef.current.slicerEnabled ? 1.0 : 0.0),
      uniformSlicerOffset: uniform(propsRef.current.slicerOffset),
      uniformSlicerAxis: uniform(Math.floor(propsRef.current.slicerAxis)),
      uniformParameters: uniform(
        new THREE.Vector4(
          propsRef.current.parameters.qualityOffset,
          propsRef.current.parameters.param1,
          propsRef.current.parameters.param2,
          propsRef.current.parameters.param3,
        ),
      ),
      uniformBaseColor: uniform(new THREE.Color(propsRef.current.parameters.baseColor || '#ffffff')),
      uniformAccentColor: uniform(
        new THREE.Color(propsRef.current.parameters.accentColor || '#ffffff'),
      ),
    }),
    [],
  );

  const material = useMemo(() => {
    const mat = new MeshBasicNodeMaterial();
    const colorNode = renderFractal({
      vUv: uv(),
      uniformResolution: uniforms.uniformResolution,
      uniformType: int(uniforms.uniformType),
      uniformZoom: uniforms.uniformZoom,
      uniformOffset: uniforms.uniformOffset,
      uniformRotation: uniforms.uniformRotation,
      uniformInteracting: uniforms.uniformInteracting,
      uniformInteractionType: int(uniforms.uniformInteractionType),
      uniformAdaptiveIterations: uniforms.uniformAdaptiveIterations,
      uniformAdaptiveSettledIterations: uniforms.uniformAdaptiveSettledIterations,
      uniformSettleTime: uniforms.uniformSettleTime,
      uniformInteractiveSteps: uniforms.uniformInteractiveSteps,
      uniformSettledSteps: uniforms.uniformSettledSteps,
      uniformInteractiveEpsilon: uniforms.uniformInteractiveEpsilon,
      uniformSettledEpsilon: uniforms.uniformSettledEpsilon,
      uniformSlicerEnabled: uniforms.uniformSlicerEnabled,
      uniformSlicerOffset: uniforms.uniformSlicerOffset,
      uniformSlicerAxis: int(uniforms.uniformSlicerAxis),
      uniformParameters: uniforms.uniformParameters,
      uniformBaseColor: uniforms.uniformBaseColor,
      uniformAccentColor: uniforms.uniformAccentColor,
    });
    mat.colorNode = colorNode as any;
    return mat;
  }, [uniforms, renderFractal]);

  const materialRef = useRef<MeshBasicNodeMaterial>(material);
  const prevMaterialRef = useRef<MeshBasicNodeMaterial>(material);

  const scheduleFrame = useCallback(() => {
    if (!isReadyRef.current || !propsRef.current.isVisible || rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = window.requestAnimationFrame((timestamp) => {
      rafIdRef.current = null;
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const camera = cameraRef.current;
      const p = propsRef.current;

      if (!isReadyRef.current || !renderer || !scene || !camera || !p.isVisible) {
        lastFrameTimeRef.current = null;
        return;
      }

      const now =
        typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : performance.now();
      const rawDelta =
        lastFrameTimeRef.current === null
          ? 1 / 60
          : Math.max(0, (now - lastFrameTimeRef.current) / 1000);
      lastFrameTimeRef.current = now;

      const safeSmoothedZoom = Math.max(1e-6, smoothedZoom.current);
      const safeTargetZoom = Math.max(1e-6, p.zoom);
      const logZoomDiff = Math.abs(Math.log(safeSmoothedZoom / safeTargetZoom));

      const isStillSmoothing =
        logZoomDiff > 0.0005 ||
        smoothedOffset.current.distanceTo(p.offset) > 0.0005 ||
        smoothedRotation.current.angleTo(targetRotationRef.current) > 0.0005;

      // Always report frame time (clamping long GPU stalls / gaps to 1.0s) so slow frames
      // still drive adaptive load shedding and allow settleTime to reach 1.0 and lock.
      p.onFrameTime?.(Math.min(rawDelta, 1.0), isStillSmoothing);

      const lerpFactor = 1.0 - Math.exp(-12 * rawDelta);

      if (logZoomDiff < 0.0005) {
        smoothedZoom.current = p.zoom;
      } else {
        smoothedZoom.current = Math.exp(
          THREE.MathUtils.lerp(Math.log(safeSmoothedZoom), Math.log(safeTargetZoom), lerpFactor),
        );
      }

      if (smoothedOffset.current.distanceTo(p.offset) < 0.0005) {
        smoothedOffset.current.copy(p.offset);
      } else {
        smoothedOffset.current.lerp(p.offset, lerpFactor);
      }

      if (smoothedRotation.current.angleTo(targetRotationRef.current) < 0.0005) {
        smoothedRotation.current.copy(targetRotationRef.current);
      } else {
        smoothedRotation.current.slerp(targetRotationRef.current, lerpFactor);
      }

      const isActivelyMoving = p.isInteracting || isStillSmoothing;
      uniforms.uniformType.value = Math.floor(p.fractalType);
      uniforms.uniformInteracting.value = isActivelyMoving ? 1.0 : 0.0;
      uniforms.uniformInteractionType.value = Math.floor(p.interactionType);
      uniforms.uniformAdaptiveIterations.value = p.adaptiveIterations;
      uniforms.uniformAdaptiveSettledIterations.value = p.adaptiveSettledIterations;
      uniforms.uniformSettleTime.value = isActivelyMoving ? 0.0 : p.settleTimeRef.current;
      uniforms.uniformInteractiveSteps.value = p.interactiveSteps;
      uniforms.uniformSettledSteps.value = p.settledSteps;
      uniforms.uniformInteractiveEpsilon.value = p.interactiveEpsilon;
      uniforms.uniformSettledEpsilon.value = p.settledEpsilon;
      uniforms.uniformZoom.value = smoothedZoom.current;
      uniforms.uniformOffset.value.copy(smoothedOffset.current);
      uniforms.uniformRotation.value.setFromMatrix4(
        tempMat4.makeRotationFromQuaternion(smoothedRotation.current),
      );

      uniforms.uniformSlicerEnabled.value = p.slicerEnabled ? 1.0 : 0.0;
      uniforms.uniformSlicerOffset.value = p.slicerOffset;
      uniforms.uniformSlicerAxis.value = Math.floor(p.slicerAxis);
      uniforms.uniformParameters.value.set(
        p.parameters.qualityOffset,
        p.parameters.param1,
        p.parameters.param2,
        p.parameters.param3,
      );
      uniforms.uniformBaseColor.value.set(p.parameters.baseColor || '#ffffff');
      uniforms.uniformAccentColor.value.set(p.parameters.accentColor || '#ffffff');

      const rendererAny = renderer as any;
      if (rendererAny.info?.autoReset) {
        rendererAny.info.reset();
      }
      rendererAny._nodes?.nodeFrame?.update?.();
      renderer.render(scene, camera);

      const latest = propsRef.current;
      if (isStillSmoothing || latest.isInteracting || !latest.isSettledQualityLocked) {
        scheduleFrame();
      } else {
        lastFrameTimeRef.current = null;
      }
    });
  }, [uniforms]);

  // Swap shader material cleanly on Vite HMR edits without disposing across device.lost retries
  useEffect(() => {
    materialRef.current = material;
    if (meshRef.current && meshRef.current.material !== material) {
      meshRef.current.material = material;
    }
    const prev = prevMaterialRef.current;
    if (prev !== material) {
      prev.dispose?.();
      prevMaterialRef.current = material;
    }
    if (isReadyRef.current) {
      scheduleFrame();
    }
  }, [material, scheduleFrame]);

  useEffect(() => {
    return () => {
      materialRef.current.dispose?.();
    };
  }, []);

  // Drop to interactive DPR immediately on input; step up to settled DPR 150ms after input ends
  // so momentum camera damping finishes at high FPS without swapchain thrashing.
  useEffect(() => {
    if (props.isInteracting) {
      setIsDprSettled(false);
      return;
    }
    const timer = setTimeout(() => {
      setIsDprSettled(true);
    }, 150);
    return () => clearTimeout(timer);
  }, [props.isInteracting]);

  // Initialize WebGPURenderer, fullscreen quad scene, StrictMode remount serialization & device.lost retry
  useEffect(() => {
    if (!canvasRef.current) return;

    lastConfiguredRef.current = null;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let localRenderer: WebGPURenderer | null = null;
    let geometry: THREE.PlaneGeometry | null = null;

    const startRenderer = () => {
      if (!active) return;

      const initialWidth = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
      const initialHeight = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
      const initialDpr = calculateTargetDpr(
        initialWidth,
        initialHeight,
        window.devicePixelRatio,
        isDprSettledRef.current,
        resolutionScaleRef.current,
      );

      const r = new WebGPURenderer({ canvas, antialias: false });
      // Match ACES filmic tone mapping & sRGB output parity with wallpaper screenshot export
      r.outputColorSpace = THREE.SRGBColorSpace;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.setPixelRatio(initialDpr);
      r.setSize(initialWidth, initialHeight, false);

      localRenderer = r;
      rendererRef.current = r;

      const initTask = r.init();
      const chainPromise = initTask
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          if (initChainRef.current === chainPromise) {
            initChainRef.current = null;
          }
        });
      initChainRef.current = chainPromise;

      initTask
        .then(() => {
          const rAny = r as any;
          if (!active) {
            rAny._animation?.stop?.();
            r.dispose?.();
            return;
          }

          // Stop Three.js WebGPURenderer's automatic 60Hz internal animation RAF loop
          // so settled idle frames consume zero CPU timer wakeups and zero GPU work.
          rAny._animation?.stop?.();

          const device = rAny.backend?.device;
          if (device?.lost) {
            device.lost.then((info: any) => {
              if (!active || info?.reason === 'destroyed') return;
              console.warn(
                `WebGPU Device Lost: ${info?.message}. Reason: ${info?.reason}. Restarting renderer...`,
              );
              isReadyRef.current = false;
              setIsReady(false);
              setStatusMessage('WEBGPU DEVICE LOST. RESTARTING...');
              retryTimer = setTimeout(() => {
                if (active) setRetryCount((c) => c + 1);
              }, 1000);
            });
          }

          geometry = new THREE.PlaneGeometry(2, 2);
          const mesh = new THREE.Mesh(geometry, materialRef.current);
          const scene = new THREE.Scene();
          scene.add(mesh);
          const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -5, 5);

          meshRef.current = mesh;
          sceneRef.current = scene;
          cameraRef.current = camera;

          const width = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
          const height = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
          const dpr = calculateTargetDpr(
            width,
            height,
            window.devicePixelRatio,
            isDprSettledRef.current,
            resolutionScaleRef.current,
          );
          r.setPixelRatio(dpr);
          r.setSize(width, height, false);
          uniforms.uniformResolution.value.set(width * dpr, height * dpr);

          lastConfiguredRef.current = { width, height, dpr };
          setAppliedDpr(dpr);
          onDprChangeRef.current?.(dpr);

          isReadyRef.current = true;
          lastFrameTimeRef.current = null;
          setIsReady(true);
          scheduleFrame();
        })
        .catch((err) => {
          if (!active) return;
          console.error('WebGPU Initialization Failed:', err);
          setStatusMessage('WEBGPU INITIALIZATION FAILED. RETRYING...');
          retryTimer = setTimeout(() => {
            if (active) setRetryCount((c) => c + 1);
          }, 3000);
        });
    };

    if (initChainRef.current !== null) {
      initChainRef.current.then(() => {
        if (active) startRenderer();
      });
    } else {
      startRenderer();
    }

    return () => {
      active = false;
      isReadyRef.current = false;
      lastFrameTimeRef.current = null;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      geometry?.dispose();
      meshRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      if (localRenderer && (localRenderer as any).initialized !== false) {
        localRenderer.dispose();
      }
      if (rendererRef.current === localRenderer) {
        rendererRef.current = null;
      }
      setIsReady(false);
    };
  }, [retryCount, scheduleFrame, uniforms]);

  // Handle container resize and progressive interactive <-> settled DPR switching.
  useEffect(() => {
    if (!isReady || !canvasRef.current) return;

    const canvas = canvasRef.current;
    const container = containerRef.current;
    const syncSizeAndDpr = () => {
      const width = container?.clientWidth || window.innerWidth || canvas.clientWidth || 1;
      const height = container?.clientHeight || window.innerHeight || canvas.clientHeight || 1;
      const nextDpr = calculateTargetDpr(
        width,
        height,
        window.devicePixelRatio,
        isDprSettled,
        activeResolutionScale,
      );

      const prev = lastConfiguredRef.current;
      if (prev && prev.width === width && prev.height === height && prev.dpr === nextDpr) {
        return;
      }
      lastConfiguredRef.current = { width, height, dpr: nextDpr };

      if (rendererRef.current) {
        rendererRef.current.setPixelRatio(nextDpr);
        rendererRef.current.setSize(width, height, false);
      }

      uniforms.uniformResolution.value.set(width * nextDpr, height * nextDpr);
      setAppliedDpr(nextDpr);
      onDprChangeRef.current?.(nextDpr);

      // setSize clears the WebGPU swapchain buffer; always paint a demand frame afterward.
      scheduleFrame();
    };

    syncSizeAndDpr();
    window.addEventListener('resize', syncSizeAndDpr);
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      resizeObserver = new ResizeObserver(syncSizeAndDpr);
      resizeObserver.observe(container);
    }

    return () => {
      window.removeEventListener('resize', syncSizeAndDpr);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [isReady, isDprSettled, activeResolutionScale, scheduleFrame, uniforms]);

  // Schedule on-demand frame whenever render-affecting uniforms or visibility change.
  useEffect(() => {
    if (props.isVisible) {
      scheduleFrame();
    } else {
      lastFrameTimeRef.current = null;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    }
  }, [
    isReady,
    props.fractalType,
    props.zoom,
    props.offset,
    props.rotation,
    props.isInteracting,
    props.interactionType,
    props.adaptiveIterations,
    props.adaptiveSettledIterations,
    props.interactiveSteps,
    props.settledSteps,
    props.interactiveEpsilon,
    props.settledEpsilon,
    props.slicerEnabled,
    props.slicerOffset,
    props.slicerAxis,
    props.isVisible,
    appliedDpr,
    props.parameters.qualityOffset,
    props.parameters.param1,
    props.parameters.param2,
    props.parameters.param3,
    props.parameters.baseColor,
    props.parameters.accentColor,
    scheduleFrame,
  ]);

  // Wake the loop cleanly when settled quality lock is lifted without re-triggering when it locks.
  useEffect(() => {
    if (!props.isSettledQualityLocked && props.isVisible && isReadyRef.current) {
      scheduleFrame();
    }
  }, [props.isSettledQualityLocked, props.isVisible, scheduleFrame]);

  return (
    <div ref={containerRef} className="w-full h-full bg-black relative">
      <canvas
        ref={canvasRef}
        className="w-full h-full block"
        onContextMenu={(e) => e.preventDefault()}
        onTouchStart={props.onTouchStart}
        onTouchMove={props.onTouchMove}
        onTouchEnd={props.onTouchEnd}
        onMouseDown={props.onMouseDown}
        onMouseMove={props.onMouseMove}
        onMouseUp={props.onMouseUp}
        onMouseLeave={props.onMouseLeave}
      />
      {!isReady && (
        <div className="absolute inset-0 flex items-center justify-center text-white/50 text-sm font-mono tracking-widest animate-pulse text-center px-4">
          {statusMessage}
        </div>
      )}
    </div>
  );
}
