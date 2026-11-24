/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useState, useEffect, useRef } from 'react';
import { Bug, RotateCcw, X } from 'lucide-react';
import { FRACTAL_CONFIGS } from '../constants/fractals';

type FloatKnobKey = 'interactiveEpsilon' | 'settledEpsilon';
type IntKnobKey = 'interactiveIterations' | 'settledIterations' | 'interactiveSteps' | 'settledSteps';
type IntValueKey = 'interactive' | 'settled' | 'interactiveSteps' | 'settledSteps';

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
  onResetKnobs?: () => void;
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
  onResetKnobs,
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
  const focusedFieldRef = useRef<string | null>(null);
  const skipNextBlurCommitRef = useRef<string | null>(null);
  const resetPendingSyncRef = useRef<boolean>(false);

  // Use a ref to hold the latest props so the polling interval never reads a stale closure
  const propsRef = useRef({
    currentInteractiveIterations,
    currentSettledIterations,
    performanceKnobs,
    fractalType,
  });

  const isReadOnly = Boolean(isInteracting);

  const updateValues = () => {
    resetPendingSyncRef.current = false;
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
    propsRef.current = {
      currentInteractiveIterations,
      currentSettledIterations,
      performanceKnobs,
      fractalType,
    };
    if (resetPendingSyncRef.current && expanded) {
      updateValues();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentInteractiveIterations, currentSettledIterations, performanceKnobs, fractalType, expanded]);

  useEffect(() => {
    if (!expanded) return;
    updateValues();
    const interval = setInterval(updateValues, 500);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, fractalType]);

  // Clear focused drafts immediately on fractal switch or when entering read-only interaction
  useEffect(() => {
    focusedFieldRef.current = null;
    skipNextBlurCommitRef.current = null;
    setFocusedField(null);
    setDrafts({});
    if (expanded) {
      updateValues();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fractalType]);

  useEffect(() => {
    if (isReadOnly) {
      focusedFieldRef.current = null;
      skipNextBlurCommitRef.current = null;
      setFocusedField(null);
      setDrafts({});
      if (expanded) {
        updateValues();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReadOnly]);

  if (!expanded) return null;

  const getFieldValue = (id: string, formatted: string) =>
    !isReadOnly && focusedField === id ? (drafts[id] ?? formatted) : formatted;

  const handleFieldFocus = (id: string, formatted: string) => {
    if (isReadOnly) return;
    if (skipNextBlurCommitRef.current === id) {
      skipNextBlurCommitRef.current = null;
    }
    focusedFieldRef.current = id;
    setFocusedField(id);
    setDrafts((prev) => ({ ...prev, [id]: formatted }));
  };

  const clearFieldDraft = (id: string) => {
    if (focusedFieldRef.current === id) {
      focusedFieldRef.current = null;
    }
    setFocusedField((cur) => (cur === id ? null : cur));
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commitFloatKnob = (id: string, key: FloatKnobKey, raw: string) => {
    if (isReadOnly) return;
    const trimmed = raw.trim();
    if (trimmed === '') return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(1e-6, Math.min(0.1, parsed));
    setValues((prev) => ({ ...prev, [key]: clamped }));
    onUpdateKnobs({ [key]: clamped });
    setDrafts((prev) => ({
      ...prev,
      [id]: clamped.toFixed(key === 'settledEpsilon' ? 6 : 5),
    }));
  };

  const commitIntKnob = (
    id: string,
    knobKey: IntKnobKey,
    valueKey: IntValueKey,
    raw: string,
    max: number,
  ) => {
    if (isReadOnly) return;
    const trimmed = raw.trim();
    if (trimmed === '') return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(1, Math.min(max, Math.round(parsed)));
    setValues((prev) => ({ ...prev, [valueKey]: clamped }));
    onUpdateKnobs({ [knobKey]: clamped });
    setDrafts((prev) => ({ ...prev, [id]: String(clamped) }));
  };

  const handleFloatKnobChange = (id: string, key: FloatKnobKey, raw: string) => {
    if (isReadOnly) return;
    setDrafts((prev) => ({ ...prev, [id]: raw }));
    if (focusedField !== id && focusedFieldRef.current !== id) {
      commitFloatKnob(id, key, raw);
    }
  };

  const handleIntKnobChange = (
    id: string,
    knobKey: IntKnobKey,
    valueKey: IntValueKey,
    raw: string,
    max: number,
  ) => {
    if (isReadOnly) return;
    setDrafts((prev) => ({ ...prev, [id]: raw }));
    if (focusedField !== id && focusedFieldRef.current !== id) {
      commitIntKnob(id, knobKey, valueKey, raw, max);
    }
  };

  const handleFloatBlur = (id: string, key: FloatKnobKey, raw: string) => {
    if (skipNextBlurCommitRef.current === id) {
      skipNextBlurCommitRef.current = null;
      clearFieldDraft(id);
      return;
    }
    commitFloatKnob(id, key, drafts[id] ?? raw);
    clearFieldDraft(id);
  };

  const handleIntBlur = (
    id: string,
    knobKey: IntKnobKey,
    valueKey: IntValueKey,
    raw: string,
    max: number,
  ) => {
    if (skipNextBlurCommitRef.current === id) {
      skipNextBlurCommitRef.current = null;
      clearFieldDraft(id);
      return;
    }
    commitIntKnob(id, knobKey, valueKey, drafts[id] ?? raw, max);
    clearFieldDraft(id);
  };

  const handleKeyCommit = (
    e: React.KeyboardEvent<HTMLInputElement>,
    id: string,
    onCommit: () => void,
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onCommit();
      clearFieldDraft(id);
      skipNextBlurCommitRef.current = id;
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      clearFieldDraft(id);
      skipNextBlurCommitRef.current = id;
      e.currentTarget.blur();
    }
  };

  const handleResetOverrides = () => {
    if (isReadOnly) return;
    focusedFieldRef.current = null;
    skipNextBlurCommitRef.current = null;
    setFocusedField(null);
    setDrafts({});
    const cfg = FRACTAL_CONFIGS[String(fractalType)];
    const defaults = cfg
      ? {
          interactiveIterations: cfg.defaultInteractiveIterations,
          settledIterations: cfg.defaultSettledIterations,
          interactiveSteps: cfg.interactiveSteps,
          settledSteps: cfg.settledSteps,
          interactiveEpsilon: cfg.defaultInteractiveEpsilon,
          settledEpsilon: cfg.defaultSettledEpsilon,
        }
      : null;
    if (defaults) {
      setValues((prev) => ({
        ...prev,
        interactive: defaults.interactiveIterations,
        settled: defaults.settledIterations,
        interactiveSteps: defaults.interactiveSteps,
        settledSteps: defaults.settledSteps,
        interactiveEpsilon: defaults.interactiveEpsilon,
        settledEpsilon: defaults.settledEpsilon,
      }));
    }
    if (onResetKnobs) {
      resetPendingSyncRef.current = true;
      onResetKnobs();
      return;
    }
    if (defaults) {
      onUpdateKnobs(defaults);
    }
  };

  const inputCls = (widthCls: string) =>
    `${widthCls} bg-white/10 border border-white/20 rounded px-1 text-right text-white focus:border-cyan-400 focus-visible:outline-1 focus-visible:outline-cyan-400 ${
      isReadOnly ? 'opacity-50 cursor-not-allowed' : ''
    }`;

  // Spinner characters for the frame counter
  const spinnerChars = ['|', '/', '-', '\\'];
  const spinner = spinnerChars[values.renderCount % spinnerChars.length];

  return (
    <div
      data-testid="debug-panel"
      role="region"
      aria-label="Debug telemetry"
      className="fd-debug-panel fd-panel-scroll fixed top-[136px] right-4 sm:top-36 sm:left-8 sm:right-auto w-64 max-h-[calc(100dvh-14.5rem)] sm:max-h-[calc(100dvh-10.5rem)] overflow-y-auto bg-black/85 text-white p-3.5 rounded-xl backdrop-blur-2xl z-50 shadow-[0_0_50px_rgba(0,0,0,0.5)] border border-cyan-500/30"
    >
      <div className="flex justify-between items-center mb-2">
        <h2 className="text-sm font-bold flex items-center gap-2 text-cyan-300">
          <Bug size={14} aria-hidden="true" /> Debug
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleResetOverrides}
            disabled={isReadOnly}
            aria-label="Reset performance overrides"
            title="Reset performance overrides"
            className="min-w-6 min-h-6 w-8 h-8 flex items-center justify-center rounded hover:bg-white/10 hover:text-cyan-300 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Debug Panel"
            className="min-w-6 min-h-6 w-8 h-8 flex items-center justify-center rounded hover:bg-white/10 hover:text-cyan-300 cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="text-xs font-mono space-y-1.5">
        <p className="text-cyan-300 border-b border-white/15 pb-1 mb-1.5">CORE METRICS</p>
        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">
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

        <p className="text-cyan-300 border-b border-white/15 pb-1 mt-2.5 mb-1.5">EPSILON (PRECISION)</p>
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
              onBlur={(e) => handleFloatBlur('dbg-int-eps', 'interactiveEpsilon', e.target.value)}
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-int-eps', () =>
                  commitFloatKnob('dbg-int-eps', 'interactiveEpsilon', e.currentTarget.value),
                )
              }
              onChange={(e) =>
                handleFloatKnobChange('dbg-int-eps', 'interactiveEpsilon', e.target.value)
              }
              className={inputCls('w-20')}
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
              onBlur={(e) => handleFloatBlur('dbg-set-eps', 'settledEpsilon', e.target.value)}
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-set-eps', () =>
                  commitFloatKnob('dbg-set-eps', 'settledEpsilon', e.currentTarget.value),
                )
              }
              onChange={(e) =>
                handleFloatKnobChange('dbg-set-eps', 'settledEpsilon', e.target.value)
              }
              className={inputCls('w-20')}
            />
          </div>
        </div>

        <p className="text-cyan-300 border-b border-white/15 pb-1 mt-2.5 mb-1.5">ITERATIONS</p>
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
              onBlur={(e) =>
                handleIntBlur(
                  'dbg-int-iter',
                  'interactiveIterations',
                  'interactive',
                  e.target.value,
                  250,
                )
              }
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-int-iter', () =>
                  commitIntKnob(
                    'dbg-int-iter',
                    'interactiveIterations',
                    'interactive',
                    e.currentTarget.value,
                    250,
                  ),
                )
              }
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-int-iter',
                  'interactiveIterations',
                  'interactive',
                  e.target.value,
                  250,
                )
              }
              className={inputCls('w-16')}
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
              onBlur={(e) =>
                handleIntBlur(
                  'dbg-set-iter',
                  'settledIterations',
                  'settled',
                  e.target.value,
                  250,
                )
              }
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-set-iter', () =>
                  commitIntKnob(
                    'dbg-set-iter',
                    'settledIterations',
                    'settled',
                    e.currentTarget.value,
                    250,
                  ),
                )
              }
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-set-iter',
                  'settledIterations',
                  'settled',
                  e.target.value,
                  250,
                )
              }
              className={inputCls('w-16')}
            />
          </div>
        </div>

        <p className="text-cyan-300 border-b border-white/15 pb-1 mt-2.5 mb-1.5">RAYMARCHING</p>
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
              onBlur={(e) =>
                handleIntBlur(
                  'dbg-int-steps',
                  'interactiveSteps',
                  'interactiveSteps',
                  e.target.value,
                  800,
                )
              }
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-int-steps', () =>
                  commitIntKnob(
                    'dbg-int-steps',
                    'interactiveSteps',
                    'interactiveSteps',
                    e.currentTarget.value,
                    800,
                  ),
                )
              }
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-int-steps',
                  'interactiveSteps',
                  'interactiveSteps',
                  e.target.value,
                  800,
                )
              }
              className={inputCls('w-16')}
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
              onBlur={(e) =>
                handleIntBlur(
                  'dbg-set-steps',
                  'settledSteps',
                  'settledSteps',
                  e.target.value,
                  800,
                )
              }
              onKeyDown={(e) =>
                handleKeyCommit(e, 'dbg-set-steps', () =>
                  commitIntKnob(
                    'dbg-set-steps',
                    'settledSteps',
                    'settledSteps',
                    e.currentTarget.value,
                    800,
                  ),
                )
              }
              onChange={(e) =>
                handleIntKnobChange(
                  'dbg-set-steps',
                  'settledSteps',
                  'settledSteps',
                  e.target.value,
                  800,
                )
              }
              className={inputCls('w-16')}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
