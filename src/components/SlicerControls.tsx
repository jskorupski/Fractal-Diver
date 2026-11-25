/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { STOP_HUD_PROPS } from '../utils/theme';
import { Icon } from './Icons';

interface SlicerToggleProps {
  enabled: boolean;
  panelOpen?: boolean;
  onToggle: () => void;
}

export const SlicerToggle: React.FC<SlicerToggleProps> = React.memo(({
  enabled,
  panelOpen = false,
  onToggle,
}) => (
  <button
    type="button"
    data-testid="slicer-toggle"
    onClick={onToggle}
    aria-label={enabled ? 'Cross-Section Slicer (active)' : 'Cross-Section Slicer'}
    aria-expanded={panelOpen}
    title="Cross-Section Slicer (X)"
    className={`fd-focus fd-pill-btn fd-dock-pill relative ${
      panelOpen ? 'fd-accent-pill' : enabled ? 'fd-accent-soft' : ''
    }`}
  >
    <Icon name="slice" size={15} className={enabled ? 'fd-accent-text' : undefined} />
    <span className="fd-dock-label leading-none">Slice</span>
    {enabled && (
      <span
        aria-hidden="true"
        className="w-1.5 h-1.5 rotate-45 fd-accent-bg sm:static absolute top-1.5 right-1.5"
      />
    )}
  </button>
));

interface SlicerPanelProps {
  open: boolean;
  enabled: boolean;
  offset: number;
  axis: number;
  onToggleEnabled: () => void;
  onClose?: () => void;
  onUpdate: (updates: { offset?: number; axis?: number }) => void;
  isDragging: boolean;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

export const SlicerPanel: React.FC<SlicerPanelProps> = ({
  open,
  enabled,
  offset,
  axis,
  onToggleEnabled,
  onClose,
  onUpdate,
  isDragging,
  draggingParam,
  setIsDragging,
  setDraggingParam,
}) => {
  if (!open) return null;

  const stopSliderDrag = () => {
    setIsDragging(false);
    setDraggingParam(null);
  };

  const isViewPeel = axis === 3;
  const isSlicerDrag = draggingParam === 'slicer';
  const fadeOthers = isSlicerDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';
  const pct = Math.max(0, Math.min(100, ((offset + 2) / 4) * 100));
  const fillLeft = isViewPeel ? 0 : Math.min(50, pct);
  const fillWidth = isViewPeel ? pct : Math.abs(pct - 50);

  return (
    <div
      data-testid="slicer-panel"
      {...STOP_HUD_PROPS}
      className={`fd-dock-panel-host fd-panel-shell fd-panel-scroll sm:w-[352px] animate-in fade-in slide-in-from-bottom-4 ${
        isSlicerDrag ? 'bg-transparent border-transparent fd-ghost-bg' : 'fd-surface-panel'
      } ${isDragging && !isSlicerDrag ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div aria-hidden="true" className={`fd-drag-handle sm:hidden ${fadeOthers}`} />

      <div className="flex flex-col gap-3.5">
        <div className={`fd-panel-head transition-opacity ${fadeOthers}`}>
          <div className="flex flex-col">
            <span className="fd-kicker">Section Plane</span>
            <span className="font-serif text-lg fd-ink leading-tight">Cross-Section</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Enable cross-section slicer"
              data-testid="slicer-power-switch"
              onClick={onToggleEnabled}
              className={`fd-focus min-h-11 sm:min-h-8 px-3 rounded-xs border text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                enabled ? 'fd-accent-pill' : 'bg-white/5 fd-subtle hover:text-white'
              }`}
            >
              {enabled ? 'On' : 'Off'}
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close slicer panel"
                className="fd-focus fd-close-btn fd-close-sq"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        </div>

        <div className={`flex items-center justify-between gap-3 transition-opacity ${fadeOthers}`}>
          <span className="text-xs font-medium fd-muted">Cut Plane</span>
          <div role="group" aria-label="Slicer axis" className="fd-seg grid grid-cols-4 w-52">
            {(['X', 'Y', 'Z', 'View'] as const).map((label, id) => (
              <button
                key={label}
                type="button"
                aria-pressed={axis === id}
                title={id === 3 ? 'Camera-aligned front depth peel' : `World ${label}-axis plane`}
                onClick={() => onUpdate({ axis: id })}
                className={`fd-focus min-h-9 sm:min-h-7 text-[11px] font-medium transition-colors cursor-pointer ${
                  axis === id ? 'fd-accent-pill font-semibold' : 'fd-muted hover:text-white hover:bg-white/5'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <div className={`flex justify-between items-center ${isSlicerDrag ? 'fd-drag-shadow' : ''}`}>
            <span className="text-xs font-medium fd-ink">{isViewPeel ? 'Peel Depth' : 'Offset'}</span>
            <div className="flex items-center gap-2">
              {Math.abs(offset) > 1e-4 && !isSlicerDrag && (
                <button
                  type="button"
                  onClick={() => onUpdate({ offset: 0 })}
                  className="fd-focus fd-close-btn text-[11px] font-medium px-2.5 py-0.5 fd-muted"
                >
                  Center
                </button>
              )}
              <span className="text-xs font-mono font-medium fd-accent-text tabular-nums">
                {offset >= 0 ? `+${offset.toFixed(2)}` : offset.toFixed(2)}
              </span>
            </div>
          </div>
          <div className="fd-slider-box">
            <div aria-hidden="true" className="fd-rail">
              <div className="fd-rail-fill" style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }} />
              <span className="fd-rail-tick left-1/2" />
            </div>
            <input
              type="range"
              aria-label={isViewPeel ? 'Peel Depth' : 'Slicer Offset'}
              min="-2"
              max="2"
              step="0.01"
              value={offset}
              onDoubleClick={() => onUpdate({ offset: 0 })}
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
              className="fd-range w-full h-9 sm:h-7 cursor-pointer relative z-10 focus-visible:outline-none"
            />
          </div>
          {isViewPeel && (
            <p className={`text-[11px] fd-subtle leading-snug mt-0.5 transition-opacity ${fadeOthers}`}>
              Peels open front layers along your view at any magnification.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
