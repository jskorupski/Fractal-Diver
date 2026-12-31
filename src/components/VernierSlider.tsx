/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useRef } from 'react';

interface VernierSliderProps {
  paramKey: string;
  label: string;
  ariaLabel?: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  signed?: boolean;
  bipolar?: boolean;
  tickLeftPct?: number;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
  onChange: (value: number) => void;
  onReset?: () => void;
  headerAction?: React.ReactNode;
}

/**
 * Shared Copperplate Folio precision vernier range slider with graduated tick rail,
 * unipolar/bipolar active fill, default-value tick mark, double-click reset, and
 * ghost-on-drag isolation.
 */
export const VernierSlider: React.FC<VernierSliderProps> = ({
  paramKey,
  label,
  ariaLabel,
  value,
  defaultValue,
  min,
  max,
  step,
  decimals,
  signed = false,
  bipolar,
  tickLeftPct,
  draggingParam,
  setIsDragging,
  setDraggingParam,
  onChange,
  onReset,
  headerAction,
}) => {
  const draggingParamRef = useRef<string | null>(draggingParam);
  draggingParamRef.current = draggingParam;

  useEffect(() => {
    return () => {
      if (draggingParamRef.current === paramKey) {
        setIsDragging(false);
        setDraggingParam(null);
      }
    };
  }, [paramKey, setIsDragging, setDraggingParam]);

  const stopSliderDrag = () => {
    setIsDragging(false);
    setDraggingParam(null);
  };

  const resolvedDecimals = decimals ?? (step < 0.01 ? 3 : step >= 1 ? 0 : 2);
  const span = Math.max(1e-6, max - min);
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));
  const defPct = tickLeftPct ?? Math.max(0, Math.min(100, ((defaultValue - min) / span) * 100));
  const isBipolar = bipolar ?? (min < 0 && max > 0);
  const zeroPct = isBipolar ? ((0 - min) / span) * 100 : 0;
  const fillLeft = isBipolar ? Math.min(zeroPct, pct) : 0;
  const fillWidth = isBipolar ? Math.abs(pct - zeroPct) : pct;

  const isAnyDragging = draggingParam !== null;
  const isSiblingHidden = draggingParam !== null && draggingParam !== paramKey;
  const fixedStr = value.toFixed(resolvedDecimals);
  const displayStr = signed && value >= 0 ? `+${fixedStr}` : fixedStr;

  return (
    <div
      className={`flex flex-col gap-0.5 transition-opacity ${
        isSiblingHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className={`flex justify-between items-baseline ${isAnyDragging ? 'fd-drag-shadow' : ''}`}>
        <span className="text-xs font-medium fd-ink">{label}</span>
        <div className="flex items-center gap-2">
          {headerAction}
          <span className="text-xs font-mono font-medium fd-accent-text tabular-nums">
            {displayStr}
          </span>
        </div>
      </div>
      <div className="fd-slider-box">
        <div aria-hidden="true" className="fd-rail">
          <div className="fd-rail-fill" style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }} />
          <span className="fd-rail-tick" style={{ left: `${defPct}%` }} />
        </div>
        <input
          type="range"
          aria-label={ariaLabel ?? label}
          min={min}
          max={max}
          step={step}
          value={value}
          onDoubleClick={onReset ?? (() => onChange(defaultValue))}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            setIsDragging(true);
            setDraggingParam(paramKey);
          }}
          onMouseUp={stopSliderDrag}
          onTouchStart={() => {
            setIsDragging(true);
            setDraggingParam(paramKey);
          }}
          onTouchEnd={stopSliderDrag}
          onTouchCancel={stopSliderDrag}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="fd-range w-full h-9 sm:h-7 cursor-pointer relative z-10 focus-visible:outline-none"
        />
      </div>
    </div>
  );
};
