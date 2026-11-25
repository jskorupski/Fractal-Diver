/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { FRACTAL_CONFIGS, FRACTAL_NAMES, FRACTAL_PARAM_SPECS } from '../constants/fractals';
import { STOP_HUD_PROPS } from '../utils/theme';
import { Icon } from './Icons';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const safeHexColor = (val: string | undefined, fallback: string) =>
  typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fallback;

interface ParameterToggleProps {
  enabled: boolean;
  onToggle: () => void;
}

export const ParameterToggle: React.FC<ParameterToggleProps> = React.memo(({ enabled, onToggle }) => (
  <button
    type="button"
    data-testid="sculpt-toggle"
    onClick={onToggle}
    aria-label="Sculpt parameters"
    aria-expanded={enabled}
    title="Sculpt Parameters (P)"
    className={`fd-focus fd-pill-btn fd-dock-pill ${enabled ? 'fd-accent-pill' : ''}`}
  >
    <Icon name="sculpt" size={15} />
    <span className="fd-dock-label leading-none">Sculpt</span>
  </button>
));

interface ParameterPanelProps {
  fractalType: number;
  parameters: {
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  enabled: boolean;
  onUpdate: (updates: {
    param1?: number;
    param2?: number;
    param3?: number;
    baseColor?: string;
    accentColor?: string;
  }) => void;
  onResetParams?: () => void;
  onClose?: () => void;
  isDragging: boolean;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

export const ParameterPanel: React.FC<ParameterPanelProps> = ({
  fractalType,
  parameters,
  enabled,
  onUpdate,
  onResetParams,
  onClose,
  isDragging,
  draggingParam,
  setIsDragging,
  setDraggingParam,
}) => {
  if (!enabled) return null;

  const stopSliderDrag = () => {
    setIsDragging(false);
    setDraggingParam(null);
  };

  const key = String(fractalType);
  const specs = FRACTAL_PARAM_SPECS[key] ?? FRACTAL_PARAM_SPECS['0'];
  const cfg = FRACTAL_CONFIGS[key] ?? FRACTAL_CONFIGS['0'];
  const fractalName = FRACTAL_NAMES[key] ?? 'Mandelbulb';
  const isParamDrag = draggingParam !== null && draggingParam !== 'slicer';
  const safeBase = safeHexColor(parameters.baseColor, '#6699ff');
  const safeAccent = safeHexColor(parameters.accentColor, '#3366cc');
  const fadeOthers = isParamDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';

  const handleReset = () => {
    if (onResetParams) onResetParams();
    else {
      onUpdate({
        param1: cfg.parameters.param1,
        param2: cfg.parameters.param2,
        param3: cfg.parameters.param3,
        baseColor: cfg.parameters.baseColor,
        accentColor: cfg.parameters.accentColor,
      });
    }
  };

  return (
    <div
      data-testid="parameters-panel"
      {...STOP_HUD_PROPS}
      className={`fd-dock-panel-host fd-panel-shell fd-panel-scroll sm:w-[368px] animate-in fade-in slide-in-from-bottom-4 ${
        isParamDrag ? 'bg-transparent border-transparent fd-ghost-bg' : 'fd-surface-panel'
      } ${isDragging && !isParamDrag ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div aria-hidden="true" className={`fd-drag-handle sm:hidden ${fadeOthers}`} />

      <div className="flex flex-col gap-3">
        <div className={`fd-panel-head transition-opacity ${fadeOthers}`}>
          <div className="flex flex-col min-w-0">
            <span className="fd-kicker truncate">{fractalName}</span>
            <span className="font-serif text-lg fd-ink leading-tight">Sculpt</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset fractal parameters"
              title="Reset parameters to defaults (keeps camera)"
              className="fd-focus fd-close-btn min-h-11 sm:min-h-8 px-3 sm:px-2.5 gap-1.5 text-[11px] font-medium"
            >
              <Icon name="reset" size={12} />
              <span>Reset</span>
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close sculpt panel"
                className="fd-focus fd-close-btn fd-close-sq"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        </div>

        {specs.map((spec) => {
          const val = parameters[spec.key];
          const defVal = cfg.parameters[spec.key];
          const decimals = spec.step < 0.01 ? 3 : 2;
          const span = Math.max(1e-6, spec.max - spec.min);
          const pct = Math.max(0, Math.min(100, ((val - spec.min) / span) * 100));
          const defPct = Math.max(0, Math.min(100, ((defVal - spec.min) / span) * 100));
          const isBipolar = spec.min < 0 && spec.max > 0;
          const zeroPct = isBipolar ? ((0 - spec.min) / span) * 100 : 0;
          const fillLeft = isBipolar ? Math.min(zeroPct, pct) : 0;
          const fillWidth = isBipolar ? Math.abs(pct - zeroPct) : pct;

          return (
            <div
              key={spec.key}
              className={`flex flex-col gap-0.5 transition-opacity ${
                draggingParam && draggingParam !== spec.key ? 'opacity-0 pointer-events-none' : 'opacity-100'
              }`}
            >
              <div className={`flex justify-between items-baseline ${isParamDrag ? 'fd-drag-shadow' : ''}`}>
                <span className="text-xs font-medium fd-ink">{spec.label}</span>
                <span className="text-xs font-mono font-medium fd-accent-text tabular-nums">
                  {val.toFixed(decimals)}
                </span>
              </div>
              <div className="fd-slider-box">
                <div aria-hidden="true" className="fd-rail">
                  <div className="fd-rail-fill" style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }} />
                  <span className="fd-rail-tick" style={{ left: `${defPct}%` }} />
                </div>
                <input
                  type="range"
                  aria-label={spec.label}
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={val}
                  onDoubleClick={() => onUpdate({ [spec.key]: defVal })}
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    setIsDragging(true);
                    setDraggingParam(spec.key);
                  }}
                  onMouseUp={stopSliderDrag}
                  onTouchStart={() => {
                    setIsDragging(true);
                    setDraggingParam(spec.key);
                  }}
                  onTouchEnd={stopSliderDrag}
                  onTouchCancel={stopSliderDrag}
                  onChange={(e) => onUpdate({ [spec.key]: parseFloat(e.target.value) })}
                  className="fd-range w-full h-9 sm:h-7 cursor-pointer relative z-10 focus-visible:outline-none"
                />
              </div>
            </div>
          );
        })}

        <div className={`flex items-center gap-2 pt-2.5 border-t transition-opacity ${fadeOthers}`}>
          <label className="fd-color-well">
            <input
              type="color"
              aria-label="Primary Tone"
              value={safeBase}
              onChange={(e) => onUpdate({ baseColor: e.target.value })}
              className="fd-color-input fd-focus-out w-7 h-7 rounded-xs cursor-pointer shrink-0"
            />
            <span className="flex flex-col min-w-0">
              <span className="text-[10px] fd-muted leading-tight">Primary</span>
              <span className="text-[11px] font-mono uppercase fd-ink tabular-nums truncate">{safeBase}</span>
            </span>
          </label>

          <button
            type="button"
            onClick={() => onUpdate({ baseColor: safeAccent, accentColor: safeBase })}
            aria-label="Swap primary and accent colors"
            title="Swap Primary & Accent colors"
            className="fd-focus fd-close-btn min-w-11 min-h-11 sm:min-w-9 sm:min-h-9 fd-muted"
          >
            <Icon name="swap" size={14} />
          </button>

          <label className="fd-color-well">
            <input
              type="color"
              aria-label="Accent Tone"
              value={safeAccent}
              onChange={(e) => onUpdate({ accentColor: e.target.value })}
              className="fd-color-input fd-focus-out w-7 h-7 rounded-xs cursor-pointer shrink-0"
            />
            <span className="flex flex-col min-w-0">
              <span className="text-[10px] fd-muted leading-tight">Accent</span>
              <span className="text-[11px] font-mono uppercase fd-ink tabular-nums truncate">{safeAccent}</span>
            </span>
          </label>
        </div>
      </div>
    </div>
  );
};
