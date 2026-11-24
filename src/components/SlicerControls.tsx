/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';

interface SlicerToggleProps {
  enabled: boolean;
  onToggle: () => void;
}

/**
 * SlicerToggle Component.
 * Accessible switch rendered in the main toolbar.
 */
export const SlicerToggle: React.FC<SlicerToggleProps> = ({ enabled, onToggle }) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label="Slicer"
      data-testid="slicer-toggle"
      onClick={onToggle}
      className="flex-none flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-3 px-1.5 sm:px-3 border-l border-cyan-500/20 h-11 shrink-0 cursor-pointer hover:bg-cyan-500/15 transition-colors focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
    >
      <span
        aria-hidden="true"
        className={`w-7 sm:w-10 h-3.5 sm:h-5 rounded-full relative transition-colors duration-300 ${
          enabled ? 'bg-cyan-500' : 'bg-gray-700'
        }`}
      >
        <span
          className={`block absolute top-0.5 left-0.5 w-2.5 sm:w-4 h-2.5 sm:h-4 rounded-full bg-white transition-transform motion-reduce:transition-none duration-300 ${
            enabled ? 'translate-x-3.5 sm:translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
      <span
        className={`text-[10px] sm:text-[11px] font-mono leading-none uppercase tracking-tight ${
          enabled ? 'text-cyan-300' : 'text-gray-200'
        }`}
      >
        Slicer
      </span>
    </button>
  );
};

interface SlicerPanelProps {
  enabled: boolean;
  offset: number;
  axis: number;
  expanded: boolean;
  onExpandToggle: () => void;
  onUpdate: (updates: { offset?: number; axis?: number }) => void;
  isDragging: boolean;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

/**
 * SlicerPanel Component.
 * The detailed parameter panel for the slicer.
 */
export const SlicerPanel: React.FC<SlicerPanelProps> = ({
  enabled,
  offset,
  axis,
  expanded,
  onExpandToggle,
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

  const isSlicerSliderDragging = draggingParam === 'slicer';
  const dragShadowCls = isSlicerSliderDragging ? '[text-shadow:0_1px_5px_rgba(0,0,0,0.95)]' : '';

  return (
    <div
      data-testid="slicer-panel"
      className={`fd-slicer-panel fd-panel-scroll w-full border rounded-xl animate-in fade-in slide-in-from-bottom-4 duration-500 overflow-hidden transition-opacity max-h-[34dvh] sm:max-h-[36dvh] overflow-y-auto ${
        isSlicerSliderDragging
          ? 'bg-transparent border-transparent'
          : 'bg-black/80 backdrop-blur-3xl border-cyan-500/40 shadow-[0_0_40px_rgba(6,182,212,0.25)]'
      } ${isDragging && !isSlicerSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <button
        type="button"
        onClick={onExpandToggle}
        aria-expanded={expanded}
        className={`fd-slicer-header w-full flex items-center justify-between px-4 py-2.5 border-b border-cyan-500/15 cursor-pointer hover:bg-cyan-500/10 transition-all text-left duration-300 focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
          isSlicerSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <span className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full bg-cyan-400 ${
              enabled ? 'animate-pulse motion-reduce:animate-none' : ''
            }`}
          />
          <span className="text-[10px] font-mono uppercase text-cyan-300 tracking-[0.2em]">
            Slicer Controls
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="w-4 h-4 text-cyan-400" aria-hidden="true" />
        ) : (
          <ChevronRight className="w-4 h-4 text-cyan-400" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="fd-slicer-body p-4 flex flex-col gap-3.5">
          {/* Axis Selection */}
          <div
            className={`fd-slicer-axis flex flex-col gap-1.5 transition-opacity duration-300 ${
              isSlicerSliderDragging ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            <span className="text-[10px] font-mono uppercase text-cyan-300 tracking-[0.2em]">
              Axis
            </span>
            <div role="group" aria-label="Slicer axis" className="flex gap-1.5">
              {[
                { id: 0, label: 'X' },
                { id: 1, label: 'Y' },
                { id: 2, label: 'Z' },
              ].map((a) => (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={axis === a.id}
                  onClick={() => onUpdate({ axis: a.id })}
                  className={`flex-1 py-1.5 min-h-9 rounded-lg font-mono text-[10px] sm:text-[11px] uppercase transition-all duration-300 border cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
                    axis === a.id
                      ? 'bg-cyan-500/30 border-cyan-400 text-cyan-200 shadow-[0_0_15px_rgba(6,182,212,0.4)]'
                      : 'bg-transparent border-cyan-500/20 text-gray-200 hover:border-cyan-400/50'
                  }`}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>

          {/* Offset Slider */}
          <div className="fd-slicer-offset flex flex-col gap-1.5">
            <div className={`flex justify-between items-center ${dragShadowCls}`}>
              <span className="text-[10px] font-mono uppercase text-cyan-300 tracking-[0.2em]">
                Offset
              </span>
              <span className="text-[11px] font-mono text-cyan-200 tabular-nums">
                {offset.toFixed(2)}
              </span>
            </div>
            <div className="relative h-7 flex items-center">
              <div className="absolute w-full h-[2px] bg-cyan-500/30" />
              <input
                type="range"
                aria-label="Slicer Offset"
                min="-2"
                max="2"
                step="0.01"
                value={offset}
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  setIsDragging(true);
                  setDraggingParam('slicer');
                }}
                onMouseUp={stopSliderDrag}
                onTouchStart={() => {
                  setIsDragging(true);
                  setDraggingParam('slicer');
                }}
                onTouchEnd={stopSliderDrag}
                onTouchCancel={stopSliderDrag}
                onChange={(e) => onUpdate({ offset: parseFloat(e.target.value) })}
                className="fd-range w-full h-7 bg-transparent appearance-none cursor-pointer accent-cyan-400 relative z-10 focus-visible:outline-none"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
