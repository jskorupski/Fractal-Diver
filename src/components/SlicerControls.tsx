/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { DockPanelShell } from './DockPanelShell';
import { Icon } from './Icons';
import { VernierSlider } from './VernierSlider';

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
  slicerInvert?: boolean;
  onToggleEnabled: () => void;
  onToggleInvert?: () => void;
  onClose?: () => void;
  onUpdate: (updates: { offset?: number; axis?: number }) => void;
  isDragging: boolean;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

export const SlicerPanel: React.FC<SlicerPanelProps> = React.memo(({
  open,
  enabled,
  offset,
  axis,
  slicerInvert = false,
  onToggleEnabled,
  onToggleInvert,
  onClose,
  onUpdate,
  isDragging,
  draggingParam,
  setIsDragging,
  setDraggingParam,
}) => {
  if (!open) return null;

  const isViewPeel = axis === 3;
  const isSlicerDrag = draggingParam === 'slicer';
  const fadeOthers = isSlicerDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';

  return (
    <DockPanelShell
      testId="slicer-panel"
      kicker="Section Plane"
      title="Cross-Section"
      widthClass="sm:w-[352px]"
      isOwnDrag={isSlicerDrag}
      isHiddenByOtherDrag={isDragging && !isSlicerDrag}
      fadeChrome={isSlicerDrag}
      onClose={onClose}
      closeLabel="Close slicer panel"
      headerActions={
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Enable cross-section slicer"
          data-testid="slicer-power-switch"
          onClick={onToggleEnabled}
          className={`fd-focus min-h-11 sm:min-h-8 px-3 rounded-xs border text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
            enabled ? 'fd-accent-pill' : 'fd-switch-off fd-subtle hover:text-white'
          }`}
        >
          {enabled ? 'On' : 'Off'}
        </button>
      }
    >
      <div className="flex flex-col gap-3.5">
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
                  axis === id ? 'fd-accent-pill font-semibold' : 'fd-muted hover:text-white fd-hover-wash'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <VernierSlider
            paramKey="slicer"
            label={isViewPeel ? 'Peel Depth' : 'Offset'}
            ariaLabel={isViewPeel ? 'Peel Depth' : 'Slicer Offset'}
            value={offset}
            defaultValue={0}
            min={-2}
            max={2}
            step={0.01}
            decimals={2}
            signed
            bipolar={!isViewPeel}
            tickLeftPct={50}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdate({ offset: v })}
            onReset={() => onUpdate({ offset: 0 })}
            headerAction={
              Math.abs(offset) > 1e-4 && !isSlicerDrag ? (
                <button
                  type="button"
                  onClick={() => onUpdate({ offset: 0 })}
                  className="fd-focus fd-close-btn text-[11px] font-medium px-2.5 py-0.5 fd-muted"
                >
                  Center
                </button>
              ) : null
            }
          />
          {isViewPeel && (
            <p className={`text-[11px] fd-subtle leading-snug mt-0.5 transition-opacity ${fadeOthers}`}>
              Peels open front layers along your view at any magnification.
            </p>
          )}
        </div>

        {onToggleInvert && (
          <div className={`flex items-center justify-between gap-2 pt-2 border-t transition-opacity ${fadeOthers}`}>
            <span className="text-xs font-medium fd-muted">Invert Cut Side</span>
            <button
              type="button"
              role="switch"
              aria-checked={slicerInvert}
              aria-label="Invert slicer cut"
              data-testid="slicer-invert-switch"
              onClick={onToggleInvert}
              className={`fd-focus min-h-9 sm:min-h-7 px-3 rounded-xs border text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                slicerInvert ? 'fd-accent-pill' : 'fd-switch-off fd-subtle hover:text-white'
              }`}
            >
              {slicerInvert ? 'Inverted' : 'Normal'}
            </button>
          </div>
        )}
      </div>
    </DockPanelShell>
  );
});
