/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { Settings2 } from 'lucide-react';
import { FRACTAL_PARAM_SPECS } from '../constants/fractals';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function safeHexColor(val: string | undefined, fallback: string): string {
  return typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fallback;
}

interface ParameterToggleProps {
  enabled: boolean;
  onToggle: () => void;
}

/**
 * ParameterToggle Component.
 * The settings button rendered in the main toolbar.
 */
export const ParameterToggle: React.FC<ParameterToggleProps> = ({ enabled, onToggle }) => {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label="Settings"
      aria-expanded={enabled}
      className={`w-9 min-[380px]:w-10 sm:w-11 h-11 p-0 flex items-center justify-center border-l border-cyan-500/20 rounded-none transition-colors shrink-0 cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
        enabled
          ? 'text-cyan-200 bg-cyan-500/25'
          : 'text-cyan-300 hover:text-cyan-200 hover:bg-cyan-500/15'
      }`}
    >
      <Settings2 className="w-4 h-4" aria-hidden="true" />
    </button>
  );
};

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
  isDragging: boolean;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

/**
 * ParameterPanel Component.
 * Data-driven sliders driven by `FRACTAL_PARAM_SPECS` plus primary/accent color pickers.
 */
export const ParameterPanel: React.FC<ParameterPanelProps> = ({
  fractalType,
  parameters,
  enabled,
  onUpdate,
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

  const specs = FRACTAL_PARAM_SPECS[String(fractalType)] ?? FRACTAL_PARAM_SPECS['0'];
  const isParamSliderDragging = draggingParam !== null && draggingParam !== 'slicer';
  const safeBaseColor = safeHexColor(parameters.baseColor, '#6699ff');
  const safeAccentColor = safeHexColor(parameters.accentColor, '#3366cc');
  const dragShadowCls = isParamSliderDragging ? '[text-shadow:0_1px_5px_rgba(0,0,0,0.95)]' : '';

  return (
    <div
      data-testid="parameters-panel"
      className={`fd-params-panel fd-panel-scroll w-full p-3.5 sm:p-4 border rounded-xl animate-in fade-in slide-in-from-bottom-4 duration-500 transition-opacity max-h-[45dvh] sm:max-h-[42dvh] overflow-y-auto ${
        isParamSliderDragging
          ? 'bg-transparent border-transparent'
          : 'bg-black/80 backdrop-blur-3xl border-cyan-500/40 shadow-[0_0_40px_rgba(6,182,212,0.25)]'
      } ${isDragging && !isParamSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div className="fd-params-body flex flex-col gap-3 sm:gap-3.5">
        <div
          className={`fd-params-header flex items-center gap-2 border-b border-cyan-500/20 pb-2.5 transition-opacity duration-300 ${
            isParamSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          <Settings2 className="w-3 h-3 text-cyan-400" aria-hidden="true" />
          <span className="text-[10px] font-mono uppercase text-cyan-300 tracking-[0.2em]">
            Fractal Parameters
          </span>
        </div>

        {specs.map((spec) => {
          const val = parameters[spec.key];
          const decimals = spec.step < 0.01 ? 3 : 2;
          return (
            <div
              key={spec.key}
              className={`flex flex-col gap-0.5 transition-opacity duration-300 ${
                draggingParam && draggingParam !== spec.key
                  ? 'opacity-0 pointer-events-none'
                  : 'opacity-100'
              }`}
            >
              <div className={`flex justify-between items-center ${dragShadowCls}`}>
                <span className="text-[10px] font-mono uppercase text-cyan-300">
                  {spec.label}
                </span>
                <span className="text-[10px] font-mono text-cyan-200 tabular-nums">
                  {val.toFixed(decimals)}
                </span>
              </div>
              <div className="relative h-7 flex items-center">
                <div className="absolute w-full h-[2px] bg-cyan-500/30" />
                <input
                  type="range"
                  aria-label={spec.label}
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={val}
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
                  className="fd-range w-full h-7 bg-transparent appearance-none cursor-pointer accent-cyan-400 relative z-10 focus-visible:outline-none"
                />
              </div>
            </div>
          );
        })}

        <div
          className={`fd-params-colors flex flex-row gap-4 sm:gap-6 mt-0.5 transition-opacity duration-300 ${
            isParamSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          <div className="flex flex-col gap-1.5 flex-1">
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-mono uppercase text-cyan-300">Primary Tone</span>
            </div>
            <div className="flex items-center gap-2.5">
              <input
                type="color"
                aria-label="Primary Tone"
                value={safeBaseColor}
                onChange={(e) => onUpdate({ baseColor: e.target.value })}
                className="w-8 h-8 rounded cursor-pointer bg-transparent border border-cyan-500/30 p-0 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
              />
              <span className="text-[10px] font-mono text-cyan-200">
                {safeBaseColor}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 flex-1">
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-mono uppercase text-cyan-300">Accent Tone</span>
            </div>
            <div className="flex items-center gap-2.5">
              <input
                type="color"
                aria-label="Accent Tone"
                value={safeAccentColor}
                onChange={(e) => onUpdate({ accentColor: e.target.value })}
                className="w-8 h-8 rounded cursor-pointer bg-transparent border border-cyan-500/30 p-0 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-cyan-400"
              />
              <span className="text-[10px] font-mono text-cyan-200">
                {safeAccentColor}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
