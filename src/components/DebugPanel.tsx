/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useEffect, useRef } from 'react';
import { Bug, X } from 'lucide-react';

/**
 * Props for the DebugPanel component.
 */
interface DebugPanelProps {
  expanded: boolean;
  onClose: () => void;
  currentInteractiveIterations: number;
  currentSettledIterations: number;
  settleTimeRef: React.MutableRefObject<number>;
  fractalType: number;
  renderCountRef: React.MutableRefObject<number>;
  fpsRef: React.MutableRefObject<number>;
  dprRef?: React.MutableRefObject<number>;
  tileCountRef?: React.MutableRefObject<number>;
  gpuTierId?: string;
  isInteracting?: boolean;
  performanceKnobs: {
    interactiveSteps: number;
    settledSteps: number;
    interactiveEpsilon: number;
    settledEpsilon: number;
  };
  onUpdateKnobs: (knobs: {
    interactiveIterations?: number;
    settledIterations?: number;
    interactiveSteps?: number;
    settledSteps?: number;
    interactiveEpsilon?: number;
    settledEpsilon?: number;
  }) => void;
}

/**
 * DebugPanel Component.
 * Displays live telemetry (FPS, frame spinner, DPR, tile subdivision, settle progress) polled
 * at 2Hz to avoid React re-render overhead during raymarching, and provides direct numeric
 * overrides for epsilon, iteration limits, and raymarching step budgets whenever not dragging.
 */
export default function DebugPanel({
  expanded,
  onClose,
  currentInteractiveIterations,
  currentSettledIterations,
  settleTimeRef,
  fractalType,
  renderCountRef,
  fpsRef,
  dprRef,
  tileCountRef,
  gpuTierId,
  isInteracting = false,
  performanceKnobs,
  onUpdateKnobs,
}: DebugPanelProps) {
  const [values, setValues] = useState({
    interactive: 0,
    settled: 0,
    interactiveEpsilon: 0,
    settledEpsilon: 0,
    interactiveSteps: 0,
    settledSteps: 0,
    settleProgress: 0,
    fps: 0,
    dpr: 1,
    tiles: 1,
    renderCount: 0,
  });

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [focusedField, setFocusedField] = useState<string | null>(null);

  // Use a ref to hold the latest props so the polling interval never reads a stale closure
  const propsRef = useRef({
    currentInteractiveIterations,
    currentSettledIterations,
    performanceKnobs,
    fractalType,
  });

  useEffect(() => {
    propsRef.current = {
      currentInteractiveIterations,
      currentSettledIterations,
      performanceKnobs,
      fractalType,
    };
  }, [currentInteractiveIterations, currentSettledIterations, performanceKnobs, fractalType]);

  const isReadOnly = Boolean(isInteracting);

  const updateValues = () => {
    const currentProps = propsRef.current;
    setValues({
      interactive: currentProps.currentInteractiveIterations,
      settled: currentProps.currentSettledIterations,
      interactiveEpsilon: currentProps.performanceKnobs.interactiveEpsilon,
      settledEpsilon: currentProps.performanceKnobs.settledEpsilon,
      interactiveSteps: currentProps.performanceKnobs.interactiveSteps,
      settledSteps: currentProps.performanceKnobs.settledSteps,
      settleProgress: settleTimeRef.current,
      fps: fpsRef.current,
      dpr: dprRef?.current ?? 1,
      tiles: tileCountRef?.current ?? 1,
      renderCount: renderCountRef.current,
    });
  };

  useEffect(() => {
    if (!expanded) return;
    updateValues();
    const interval = setInterval(updateValues, 500);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  if (!expanded) return null;

  const getFieldValue = (id: string, formatted: string) =>
    focusedField === id ? (drafts[id] ?? formatted) : formatted;

  const handleFieldFocus = (id: string, formatted: string) => {
    setFocusedField(id);
    setDrafts((prev) => ({ ...prev, [id]: formatted }));
  };

  const handleFieldBlur = (id: string) => {
    setFocusedField((cur) => (cur === id ? null : cur));
  };

  const handleFloatKnobChange = (
    id: string,
    key: 'interactiveEpsilon' | 'settledEpsilon',
    raw: string,
  ) => {
    if (isReadOnly) return;
    setDrafts((prev) => ({ ...prev, [id]: raw }));
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(1e-6, Math.min(0.1, parsed));
    setValues((prev) => ({ ...prev, [key]: clamped }));
    onUpdateKnobs({ [key]: clamped });
  };

  const handleIntKnobChange = (
    id: string,
    knobKey: 'interactiveIterations' | 'settledIterations' | 'interactiveSteps' | 'settledSteps',
    valueKey: 'interactive' | 'settled' | 'interactiveSteps' | 'settledSteps',
    raw: string,
    max: number,
  ) => {
    if (isReadOnly) return;
    setDrafts((prev) => ({ ...prev, [id]: raw }));
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(1, Math.min(max, parsed));
    setValues((prev) => ({ ...prev, [valueKey]: clamped }));
    onUpdateKnobs({ [knobKey]: clamped });
  };

  // Spinner characters for the frame counter
  const spinnerChars = ['|', '/', '-', '\\'];
  const spinner = spinnerChars[values.renderCount % spinnerChars.length];

  return (
    <div className="fixed top-16 right-4 sm:top-20 sm:right-6 w-64 max-h-[calc(100dvh-5rem)] overflow-y-auto bg-black/80 text-white p-4 rounded-xl backdrop-blur-2xl z-50 shadow-[0_0_50px_rgba(0,0,0,0.5)] border border-cyan-500/20">
      <div className="flex justify-between items-center mb-2">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <Bug size={14} aria-hidden="true" /> Debug
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Debug Panel"
          className="min-w-6 min-h-6 flex items-center justify-center hover:text-gray-300 cursor-pointer"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="text-xs font-mono space-y-2">
        <p className="text-cyan-400/80 border-b border-white/10 pb-1 mb-2">CORE METRICS</p>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1">
          <span>Fractal:</span> <span className="text-right">{fractalType}</span>
          <span>FPS:</span> <span className="text-right">{values.fps} {spinner}</span>
          <span>DPR:</span> <span className="text-right">{values.dpr.toFixed(2)}x</span>
          <span>Tiles:</span> <span className="text-right">{values.tiles}x</span>
          {gpuTierId && (
            <>
              <span>Tier:</span> <span className="text-right">{gpuTierId}</span>
            </>
          )}
          <span>Settle:</span> <span className="text-right">{(values.settleProgress * 100).toFixed(0)}%</span>
        </div>

        <p className="text-cyan-400/80 border-b border-white/10 pb-1 mt-3 mb-2">EPSILON (PRECISION)</p>
        <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-int-eps">Interactive:</label>
            <input
              id="dbg-int-eps"
              type="number"
              min="0.000001"
              max="0.1"
              step="0.0001"
              value={getFieldValue('dbg-int-eps', values.interactiveEpsilon.toFixed(5))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-int-eps', values.interactiveEpsilon.toFixed(5))
              }
              onBlur={() => handleFieldBlur('dbg-int-eps')}
              onChange={(e) =>
                handleFloatKnobChange('dbg-int-eps', 'interactiveEpsilon', e.target.value)
              }
              className={`w-20 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-set-eps">Settled:</label>
            <input
              id="dbg-set-eps"
              type="number"
              min="0.000001"
              max="0.1"
              step="0.00001"
              value={getFieldValue('dbg-set-eps', values.settledEpsilon.toFixed(6))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-set-eps', values.settledEpsilon.toFixed(6))
              }
              onBlur={() => handleFieldBlur('dbg-set-eps')}
              onChange={(e) =>
                handleFloatKnobChange('dbg-set-eps', 'settledEpsilon', e.target.value)
              }
              className={`w-20 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
        </div>

        <p className="text-cyan-400/80 border-b border-white/10 pb-1 mt-3 mb-2">ITERATIONS</p>
        <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-int-iter">Interactive:</label>
            <input
              id="dbg-int-iter"
              type="number"
              min="1"
              max="250"
              value={getFieldValue('dbg-int-iter', values.interactive.toFixed(0))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-int-iter', values.interactive.toFixed(0))
              }
              onBlur={() => handleFieldBlur('dbg-int-iter')}
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-int-iter',
                  'interactiveIterations',
                  'interactive',
                  e.target.value,
                  250,
                )
              }
              className={`w-16 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-set-iter">Settled:</label>
            <input
              id="dbg-set-iter"
              type="number"
              min="1"
              max="250"
              value={getFieldValue('dbg-set-iter', values.settled.toFixed(0))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-set-iter', values.settled.toFixed(0))
              }
              onBlur={() => handleFieldBlur('dbg-set-iter')}
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-set-iter',
                  'settledIterations',
                  'settled',
                  e.target.value,
                  250,
                )
              }
              className={`w-16 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
        </div>

        <p className="text-cyan-400/80 border-b border-white/10 pb-1 mt-3 mb-2">RAYMARCHING</p>
        <div className="space-y-1">
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-int-steps">Int. Steps:</label>
            <input
              id="dbg-int-steps"
              type="number"
              min="1"
              max="800"
              value={getFieldValue('dbg-int-steps', String(values.interactiveSteps))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-int-steps', String(values.interactiveSteps))
              }
              onBlur={() => handleFieldBlur('dbg-int-steps')}
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-int-steps',
                  'interactiveSteps',
                  'interactiveSteps',
                  e.target.value,
                  800,
                )
              }
              className={`w-16 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
          <div className="flex justify-between items-center">
            <label htmlFor="dbg-set-steps">Set. Steps:</label>
            <input
              id="dbg-set-steps"
              type="number"
              min="1"
              max="800"
              value={getFieldValue('dbg-set-steps', String(values.settledSteps))}
              readOnly={isReadOnly}
              onFocus={() =>
                handleFieldFocus('dbg-set-steps', String(values.settledSteps))
              }
              onBlur={() => handleFieldBlur('dbg-set-steps')}
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-set-steps',
                  'settledSteps',
                  'settledSteps',
                  e.target.value,
                  800,
                )
              }
              className={`w-16 bg-white/5 border border-white/10 rounded px-1 text-right outline-none focus:border-cyan-500/50 ${
                isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
