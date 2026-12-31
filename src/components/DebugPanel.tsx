/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { memo, useState, useEffect, useRef } from 'react';
import { getTierSettledDefaults } from '../engine/performanceController';
import { getFractalDefinition, isValidFractalId } from '../fractals/catalog';
import type { Df64KernelMode, GpuTierId } from '../utils/gpuTier';
import { STOP_HUD_PROPS } from '../utils/theme';
import { Icon } from './Icons';

type KnobKey =
  | 'interactiveEpsilon'
  | 'settledEpsilon'
  | 'interactiveIterations'
  | 'settledIterations'
  | 'interactiveSteps'
  | 'settledSteps';

type ValueKey =
  | 'interactive'
  | 'settled'
  | 'interactiveEpsilon'
  | 'settledEpsilon'
  | 'interactiveSteps'
  | 'settledSteps';

type FieldTuple = readonly [
  id: string,
  label: string,
  knobKey: KnobKey,
  valueKey: ValueKey,
  min: number,
  max: number,
  step?: string,
  decimals?: number,
];

const MATRIX_ROWS: readonly (readonly [string, FieldTuple, FieldTuple])[] = [
  [
    'Epsilon',
    ['dbg-int-eps', 'Interactive Epsilon', 'interactiveEpsilon', 'interactiveEpsilon', 1e-6, 0.1, '0.0001', 5],
    ['dbg-set-eps', 'Settled Epsilon', 'settledEpsilon', 'settledEpsilon', 1e-6, 0.1, '0.00001', 6],
  ],
  [
    'Iterations',
    ['dbg-int-iter', 'Interactive Iterations', 'interactiveIterations', 'interactive', 1, 250],
    ['dbg-set-iter', 'Settled Iterations', 'settledIterations', 'settled', 1, 250],
  ],
  [
    'Steps',
    ['dbg-int-steps', 'Int. Steps:', 'interactiveSteps', 'interactiveSteps', 1, 800],
    ['dbg-set-steps', 'Set. Steps:', 'settledSteps', 'settledSteps', 1, 800],
  ],
];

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
  activeDf64?: boolean;
  df64Kernel?: Df64KernelMode;
  viewportSize?: { width: number; height: number };
  isInteracting?: boolean;
  isSettledQualityLocked?: boolean;
  performanceKnobs: {
    interactiveSteps: number;
    settledSteps: number;
    interactiveEpsilon: number;
    settledEpsilon: number;
  };
  onUpdateKnobs: (knobs: Partial<Record<KnobKey, number>>) => void;
  onResetKnobs?: () => void;
}

const DebugPanel = memo(function DebugPanel({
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
  activeDf64 = false,
  df64Kernel,
  viewportSize,
  isInteracting = false,
  isSettledQualityLocked = false,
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

  const propsRef = useRef({
    currentInteractiveIterations,
    currentSettledIterations,
    performanceKnobs,
    fractalType,
  });
  const isReadOnly = Boolean(isInteracting);

  const updateValues = () => {
    resetPendingSyncRef.current = false;
    const p = propsRef.current;
    const next = {
      interactive: p.currentInteractiveIterations,
      settled: p.currentSettledIterations,
      interactiveEpsilon: p.performanceKnobs.interactiveEpsilon,
      settledEpsilon: p.performanceKnobs.settledEpsilon,
      interactiveSteps: p.performanceKnobs.interactiveSteps,
      settledSteps: p.performanceKnobs.settledSteps,
      settleProgress: settleTimeRef.current,
      fps: fpsRef.current,
      dpr: dprRef?.current ?? 1,
      tiles: tileCountRef?.current ?? 1,
      renderCount: renderCountRef.current,
    };
    setValues((prev) =>
      prev.interactive === next.interactive &&
      prev.settled === next.settled &&
      prev.interactiveEpsilon === next.interactiveEpsilon &&
      prev.settledEpsilon === next.settledEpsilon &&
      prev.interactiveSteps === next.interactiveSteps &&
      prev.settledSteps === next.settledSteps &&
      prev.settleProgress === next.settleProgress &&
      prev.fps === next.fps &&
      prev.dpr === next.dpr &&
      prev.tiles === next.tiles &&
      prev.renderCount === next.renderCount
        ? prev
        : next,
    );
  };

  useEffect(() => {
    propsRef.current = {
      currentInteractiveIterations,
      currentSettledIterations,
      performanceKnobs,
      fractalType,
    };
    if (resetPendingSyncRef.current && expanded) updateValues();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentInteractiveIterations, currentSettledIterations, performanceKnobs, fractalType, expanded]);

  useEffect(() => {
    if (!expanded) return;
    updateValues();
    if (isSettledQualityLocked && !isInteracting) return;
    const id = setInterval(updateValues, 500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, fractalType, isSettledQualityLocked, isInteracting]);

  useEffect(() => {
    focusedFieldRef.current = null;
    skipNextBlurCommitRef.current = null;
    setFocusedField(null);
    setDrafts({});
    if (expanded) updateValues();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fractalType, isReadOnly]);

  if (!expanded) return null;

  const formatField = (f: FieldTuple) =>
    f[7] ? values[f[3]].toFixed(f[7]) : String(Math.round(values[f[3]]));

  const clearDraft = (id: string) => {
    if (focusedFieldRef.current === id) focusedFieldRef.current = null;
    setFocusedField((cur) => (cur === id ? null : cur));
    setDrafts((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commitField = (f: FieldTuple, raw: string) => {
    if (isReadOnly) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(f[4], Math.min(f[5], f[7] ? parsed : Math.round(parsed)));
    setValues((prev) => ({ ...prev, [f[3]]: clamped }));
    onUpdateKnobs({ [f[2]]: clamped });
    setDrafts((prev) => ({ ...prev, [f[0]]: f[7] ? clamped.toFixed(f[7]) : String(clamped) }));
  };

  const def = getFractalDefinition(fractalType);
  const validWorld = isValidFractalId(fractalType);
  const q = def.perfProfile.quality;
  const defaultMap: Record<ValueKey, number> | null = validWorld
    ? {
        interactive: q.defaultInteractiveIterations,
        settled: q.defaultSettledIterations,
        interactiveSteps: q.interactiveSteps,
        settledSteps: q.settledSteps,
        interactiveEpsilon: q.defaultInteractiveEpsilon,
        settledEpsilon: q.defaultSettledEpsilon,
      }
    : null;
  const tierSettled =
    validWorld && gpuTierId ? getTierSettledDefaults(q, gpuTierId as GpuTierId) : null;
  const modifiedBaseline: Record<ValueKey, number> | null = defaultMap
    ? {
        ...defaultMap,
        ...(tierSettled
          ? {
              settled: tierSettled.settledIterations,
              settledEpsilon: tierSettled.settledEpsilon,
            }
          : {}),
      }
    : null;

  const handleResetOverrides = () => {
    if (isReadOnly) return;
    focusedFieldRef.current = null;
    skipNextBlurCommitRef.current = null;
    setFocusedField(null);
    setDrafts({});
    if (defaultMap) setValues((prev) => ({ ...prev, ...defaultMap }));
    if (onResetKnobs) {
      resetPendingSyncRef.current = true;
      onResetKnobs();
      return;
    }
    if (defaultMap) {
      onUpdateKnobs({
        interactiveIterations: defaultMap.interactive,
        settledIterations: defaultMap.settled,
        interactiveSteps: defaultMap.interactiveSteps,
        settledSteps: defaultMap.settledSteps,
        interactiveEpsilon: defaultMap.interactiveEpsilon,
        settledEpsilon: defaultMap.settledEpsilon,
      });
    }
  };

  const fractalName = validWorld ? def.name : `World ${fractalType}`;
  const regime = activeDf64 ? def.capabilities.deepZoomRegime : 'F32';
  const fpsDot =
    values.fps >= 55 || values.fps === 0
      ? 'bg-emerald-400'
      : values.fps >= 30
        ? 'bg-amber-400'
        : 'bg-rose-400';
  const frameMs = values.fps > 0 ? (1000 / values.fps).toFixed(1) : '—';
  const settlePct = Math.round(Math.max(0, Math.min(1, values.settleProgress)) * 100);
  const physW = viewportSize ? Math.max(1, Math.floor(viewportSize.width * values.dpr)) : null;
  const physH = viewportSize ? Math.max(1, Math.floor(viewportSize.height * values.dpr)) : null;
  const dprLabel =
    Math.abs(values.dpr * 100 - Math.round(values.dpr * 100)) > 1e-4
      ? values.dpr.toFixed(3)
      : values.dpr.toFixed(2);
  const spinner = ['|', '/', '-', '\\'][values.renderCount % 4];

  const renderInput = (f: FieldTuple) => {
    const [id, label, , valueKey, min, max, step, decimals] = f;
    const formatted = formatField(f);
    const val = !isReadOnly && focusedField === id ? (drafts[id] ?? formatted) : formatted;
    const defVal = modifiedBaseline?.[valueKey];
    const modified = defVal !== undefined && Math.abs(values[valueKey] - defVal) > (decimals ? 1e-7 : 0.5);

    return (
      <div key={id}>
        <label htmlFor={id} className="sr-only">{label}</label>
        <input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={val}
          readOnly={isReadOnly}
          data-modified={modified ? 'true' : undefined}
          onFocus={() => {
            if (isReadOnly) return;
            if (skipNextBlurCommitRef.current === id) skipNextBlurCommitRef.current = null;
            focusedFieldRef.current = id;
            setFocusedField(id);
            setDrafts((prev) => ({ ...prev, [id]: formatted }));
          }}
          onBlur={(e) => {
            if (skipNextBlurCommitRef.current === id) {
              skipNextBlurCommitRef.current = null;
              clearDraft(id);
              return;
            }
            commitField(f, drafts[id] ?? e.target.value);
            clearDraft(id);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              if (e.key === 'Enter') commitField(f, e.currentTarget.value);
              clearDraft(id);
              skipNextBlurCommitRef.current = id;
              e.currentTarget.blur();
            }
          }}
          onChange={(e) => {
            if (isReadOnly) return;
            setDrafts((prev) => ({ ...prev, [id]: e.target.value }));
            if (focusedField !== id && focusedFieldRef.current !== id) {
              commitField(f, e.target.value);
            }
          }}
          className="fd-focus fd-dbg-input"
        />
      </div>
    );
  };

  return (
    <div
      data-testid="debug-panel"
      role="region"
      aria-label="Debug telemetry"
      {...STOP_HUD_PROPS}
      className="fd-debug-panel fd-panel-shell fd-surface-panel fd-panel-scroll fixed bottom-0 inset-x-0 sm:inset-x-auto sm:bottom-auto sm:top-20 sm:right-6 sm:w-80 fd-ink z-50"
    >
      <div aria-hidden="true" className="fd-drag-handle sm:hidden" />

      <div className="fd-panel-head mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="activity" size={14} className="fd-accent-text" />
          <h2 className="font-serif text-base font-normal fd-ink truncate">Engine Telemetry</h2>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleResetOverrides}
            disabled={isReadOnly}
            aria-label="Reset performance overrides"
            title="Reset Auto"
            className="fd-focus fd-close-btn min-h-11 sm:min-h-8 px-3 sm:px-2.5 gap-1 text-[11px] font-medium disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Icon name="reset" size={11} />
            <span>Auto</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Debug Panel"
            className="fd-focus fd-close-btn min-w-6 min-h-6 w-11 h-11 sm:w-8 sm:h-8"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-baseline gap-2">
          <span aria-hidden="true" className={`w-2 h-2 rounded-full ${fpsDot} self-center`} />
          <span className="font-mono text-2xl font-semibold tabular-nums leading-none">
            {values.fps}
          </span>
          <span className="font-mono text-[11px] uppercase fd-muted">
            FPS · {frameMs}ms {spinner}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {df64Kernel && (
            <span
              data-testid="df64-kernel-badge"
              title={
                df64Kernel === 'fma'
                  ? 'Hardware single-rounded FMA active for DF64 deep zoom'
                  : 'Portable bitwise-split fallback for DF64 deep zoom'
              }
              className="px-2 py-0.5 rounded-xs border text-[10px] font-mono uppercase tracking-wider fd-subtle"
            >
              {df64Kernel}
            </span>
          )}
          <span className="px-2 py-0.5 rounded-xs border text-[10px] font-mono font-semibold fd-accent-pill">
            {regime}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5 mb-3 font-mono text-[11px]">
        <div className="fd-metric col-span-2"><span className="fd-subtle">World</span><span>{fractalName}</span></div>
        <div className="fd-metric"><span className="fd-subtle">DPR</span><span className="tabular-nums">{dprLabel}×</span></div>
        <div className="fd-metric"><span className="fd-subtle">Tiles</span><span className="tabular-nums">{values.tiles}×</span></div>
        <div className="fd-metric col-span-2">
          <span className="fd-subtle">{gpuTierId ? 'Tier' : 'Buffer'}</span>
          <span className="tabular-nums">{gpuTierId ?? (physW && physH ? `${physW}×${physH}` : '—')}</span>
        </div>
      </div>

      {gpuTierId && physW && physH && (
        <div className="flex justify-between text-[11px] font-mono fd-subtle mb-2">
          <span>Buffer</span>
          <span className="tabular-nums fd-muted">{physW} × {physH} px</span>
        </div>
      )}

      <div className="mb-3.5">
        <div className="flex justify-between text-[11px] font-mono mb-1">
          <span className="fd-muted uppercase tracking-wider">Settle</span>
          <span className="fd-accent-text tabular-nums">{settlePct}%</span>
        </div>
        <div className="h-1 bg-white/12 overflow-hidden">
          <div className="h-full fd-accent-bg transition-all" style={{ width: `${settlePct}%` }} />
        </div>
      </div>

      <div className="pt-3 border-t">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] font-semibold uppercase tracking-widest fd-muted">
            Quality Overrides
          </span>
          {isReadOnly && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xs bg-amber-400/15 border border-amber-400/35 text-[10px] font-medium text-amber-300">
              <Icon name="lock" size={10} /> Locked
            </span>
          )}
        </div>

        <div className="grid grid-cols-[72px_1fr_1fr] gap-2 items-center text-[11px]">
          <span />
          <span className="text-[10px] font-medium uppercase tracking-wider fd-subtle text-right">Interactive</span>
          <span className="text-[10px] font-medium uppercase tracking-wider fd-subtle text-right">Settled</span>
          {MATRIX_ROWS.map(([rowLabel, interactive, settled]) => (
            <div key={rowLabel} className="contents">
              <span className="fd-muted font-medium">{rowLabel}</span>
              {renderInput(interactive)}
              {renderInput(settled)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

export default DebugPanel;
