/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import {
  hexToHsv,
  hsvHueToHex,
  hsvToHex,
  isLightHex,
  normalizeHexInput,
  safeHexColor,
  type HsvColor,
} from '../utils/color';
import { Icon } from './Icons';

export type ColorPaletteKind = 'surface' | 'atmosphere';

interface SwatchOption {
  label: string;
  hex: string;
}

const SURFACE_SWATCHES: readonly SwatchOption[] = [
  { label: 'Copper', hex: '#d4a373' },
  { label: 'Limestone', hex: '#e8dfd5' },
  { label: 'Verdigris', hex: '#5aa6a0' },
  { label: 'Cobalt', hex: '#6699ff' },
  { label: 'Amethyst', hex: '#b07cc6' },
  { label: 'Terracotta', hex: '#c85a53' },
  { label: 'Moss', hex: '#5c6f52' },
];

const ATMOSPHERE_SWATCHES: readonly SwatchOption[] = [
  { label: 'Obsidian', hex: '#000000' },
  { label: 'Midnight', hex: '#0b1020' },
  { label: 'Charcoal', hex: '#141218' },
  { label: 'Abyssal', hex: '#0d1c1e' },
  { label: 'Umber', hex: '#1d140e' },
  { label: 'Slate', hex: '#2a3342' },
  { label: 'Parchment', hex: '#dcd5c9' },
];

export interface FolioColorPickerProps {
  id: string;
  label: string;
  paramKey: string;
  value: string;
  defaultValue: string;
  palette?: ColorPaletteKind;
  draggingParam: string | null;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
  onChange: (hex: string) => void;
  onClose?: () => void;
}

/**
 * Compact, zero-dependency inline Copperplate Folio color picker featuring a 2D S×V gradient plane,
 * native 1D Hue range input, curated default-aware swatches, `#RRGGBB` input, and ghost-on-drag preview.
 */
export const FolioColorPicker: React.FC<FolioColorPickerProps> = ({
  id,
  label,
  paramKey,
  value,
  defaultValue,
  palette = 'surface',
  draggingParam,
  setIsDragging,
  setDraggingParam,
  onChange,
  onClose,
}) => {
  const safeVal = safeHexColor(value, defaultValue);
  const safeDefault = safeHexColor(defaultValue, '#000000');
  const hexInputId = useId();

  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(safeVal, 0));
  const [hexDraft, setHexDraft] = useState<string>(() => safeVal.toUpperCase());
  const [dragPart, setDragPart] = useState<'sv' | 'hue' | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const svRef = useRef<HTMLDivElement | null>(null);
  const svRectRef = useRef<DOMRect | null>(null);
  const lastEmittedHexRef = useRef<string | null>(safeVal);
  const isEditingHexRef = useRef<boolean>(false);
  const activePointerIdRef = useRef<number | null>(null);
  const draggingParamRef = useRef<string | null>(draggingParam);
  const prevDraggingParamRef = useRef<string | null>(draggingParam);
  draggingParamRef.current = draggingParam;

  useEffect(() => {
    if (safeVal !== lastEmittedHexRef.current) {
      lastEmittedHexRef.current = safeVal;
      setHsv((prev) => hexToHsv(safeVal, prev.h));
    }
    if (!isEditingHexRef.current) {
      setHexDraft(safeVal.toUpperCase());
    }
  }, [safeVal]);

  useEffect(() => {
    const prev = prevDraggingParamRef.current;
    prevDraggingParamRef.current = draggingParam;
    if (prev === paramKey && draggingParam !== paramKey) {
      setDragPart(null);
      activePointerIdRef.current = null;
      svRectRef.current = null;
    }
  }, [draggingParam, paramKey]);

  useEffect(() => {
    containerRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [id, paramKey]);

  useEffect(() => {
    if (dragPart !== 'sv') return;
    const invalidateRect = () => {
      svRectRef.current = null;
    };
    const scrollParent = svRef.current?.closest?.('.fd-panel-scroll') ?? null;
    window.addEventListener('resize', invalidateRect);
    scrollParent?.addEventListener('scroll', invalidateRect, { passive: true });
    return () => {
      window.removeEventListener('resize', invalidateRect);
      scrollParent?.removeEventListener('scroll', invalidateRect);
    };
  }, [dragPart]);

  useEffect(() => {
    return () => {
      if (draggingParamRef.current === paramKey) {
        setIsDragging(false);
        setDraggingParam(null);
      }
    };
  }, [paramKey, setIsDragging, setDraggingParam]);

  const emitHsv = (nextHsv: HsvColor) => {
    setHsv(nextHsv);
    const nextHex = hsvToHex(nextHsv.h, nextHsv.s, nextHsv.v);
    const prevHex = lastEmittedHexRef.current;
    lastEmittedHexRef.current = nextHex;
    setHexDraft(nextHex.toUpperCase());
    if (nextHex !== safeVal || nextHex !== prevHex) {
      onChange(nextHex);
    }
  };

  const emitHex = (nextHex: string) => {
    const prevHex = lastEmittedHexRef.current;
    lastEmittedHexRef.current = nextHex;
    setHsv((prev) => hexToHsv(nextHex, prev.h));
    setHexDraft(nextHex.toUpperCase());
    if (nextHex !== safeVal || nextHex !== prevHex) {
      onChange(nextHex);
    }
  };

  const updateSvFromClient = (clientX: number, clientY: number, cachedRect?: DOMRect | null) => {
    const rect = cachedRect ?? svRectRef.current ?? svRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    emitHsv({ h: hsv.h, s, v });
  };

  const handleSvPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    svRef.current?.focus({ preventScroll: true });
    activePointerIdRef.current = e.pointerId;
    const rect = svRef.current?.getBoundingClientRect() ?? null;
    svRectRef.current = rect;
    try {
      svRef.current?.setPointerCapture?.(e.pointerId);
    } catch {
      // Synthetic events without registered pointerId ignore pointer capture
    }
    setDragPart('sv');
    setIsDragging(true);
    setDraggingParam(paramKey);
    updateSvFromClient(e.clientX, e.clientY, rect);
  };

  const handleSvPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPart !== 'sv') return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    updateSvFromClient(e.clientX, e.clientY, svRectRef.current);
  };

  const endSvDrag = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (dragPart !== 'sv' && activePointerIdRef.current === null) return;
    if (e) {
      try {
        svRef.current?.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore uncaptured synthetic pointers
      }
    }
    activePointerIdRef.current = null;
    svRectRef.current = null;
    setDragPart(null);
    setIsDragging(false);
    setDraggingParam(null);
  };

  const handleSvKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    let nextS = hsv.s;
    let nextV = hsv.v;
    let handled = true;

    if (e.key === 'ArrowLeft') nextS = Math.max(0, hsv.s - step);
    else if (e.key === 'ArrowRight') nextS = Math.min(1, hsv.s + step);
    else if (e.key === 'ArrowDown') nextV = Math.max(0, hsv.v - step);
    else if (e.key === 'ArrowUp') nextV = Math.min(1, hsv.v + step);
    else if (e.key === 'Home') {
      if (e.shiftKey) nextV = 0;
      else nextS = 0;
    } else if (e.key === 'End') {
      if (e.shiftKey) nextV = 1;
      else nextS = 1;
    } else {
      handled = false;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      emitHsv({ h: hsv.h, s: nextS, v: nextV });
    }
  };

  const startHueDrag = (button?: number) => {
    if (typeof button === 'number' && button !== 0) return;
    setDragPart('hue');
    setIsDragging(true);
    setDraggingParam(paramKey);
  };

  const endHueDrag = () => {
    if (dragPart === 'hue') {
      setDragPart(null);
    }
    setIsDragging(false);
    setDraggingParam(null);
  };

  const handleHexChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setHexDraft(next);
    const valid = normalizeHexInput(next, false);
    if (valid) {
      lastEmittedHexRef.current = valid;
      setHsv((prev) => hexToHsv(valid, prev.h));
      if (valid !== safeVal) onChange(valid);
    }
  };

  const commitHexDraft = () => {
    isEditingHexRef.current = false;
    const valid = normalizeHexInput(hexDraft, true);
    if (valid) {
      emitHex(valid);
    } else {
      setHexDraft(safeVal.toUpperCase());
    }
  };

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      if (isEditingHexRef.current) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation?.();
        isEditingHexRef.current = false;
        setHexDraft(safeVal.toUpperCase());
        (e.target as HTMLElement | null)?.blur?.();
        onClose?.();
      } else if (onClose) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopPropagation?.();
        onClose();
      }
    }
  };

  const baseSwatches = palette === 'atmosphere' ? ATMOSPHERE_SWATCHES : SURFACE_SWATCHES;
  const defaultMatch = baseSwatches.find((s) => s.hex === safeDefault);
  const defaultLabel = defaultMatch
    ? `Default ${defaultMatch.label}`
    : `Default ${safeDefault.toUpperCase()}`;
  const swatches = [
    { label: defaultLabel, hex: safeDefault, isDefault: true },
    ...baseSwatches
      .filter((s) => s.hex !== safeDefault)
      .map((s) => ({ ...s, isDefault: false })),
  ].slice(0, 7);

  const isOwnDrag = draggingParam === paramKey;
  const isOtherDrag = draggingParam !== null && !isOwnDrag;
  const satPct = Math.round(hsv.s * 100);
  const valPct = Math.round(hsv.v * 100);
  const hueDeg = Math.round(hsv.h) % 360;
  const reticleLeft = `${(hsv.s * 100).toFixed(2)}%`;
  const reticleTop = `${((1 - hsv.v) * 100).toFixed(2)}%`;

  const fadeAllInOwnDrag = isOwnDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';
  const svOpacityClass = isOwnDrag && dragPart === 'hue' ? 'opacity-0 pointer-events-none' : 'opacity-100';
  const hueOpacityClass = isOwnDrag && dragPart === 'sv' ? 'opacity-0 pointer-events-none' : 'opacity-100';

  return (
    <div
      id={id}
      ref={containerRef}
      data-testid={`color-picker-${paramKey}`}
      role="group"
      aria-label={`${label} picker`}
      onKeyDown={handleRootKeyDown}
      className={`fd-color-drawer p-2.5 flex flex-col gap-2 transition-opacity ${
        isOwnDrag ? 'fd-ghost-bg border-transparent' : ''
      } ${isOtherDrag ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className="fd-color-chip w-4 h-4 rounded-xs shrink-0"
            style={{ backgroundColor: safeVal }}
          />
          <span
            className={`text-[11px] font-medium uppercase tracking-wider truncate ${
              isOwnDrag ? 'fd-ink fd-drag-shadow' : 'fd-muted'
            }`}
          >
            {label}
          </span>
          {isOwnDrag && (
            <span className="text-[11px] font-mono uppercase fd-ink fd-drag-shadow tabular-nums">
              {safeVal.toUpperCase()}
            </span>
          )}
        </div>

        <div className={`flex items-center gap-1.5 shrink-0 transition-opacity ${fadeAllInOwnDrag}`}>
          <label htmlFor={hexInputId} className="sr-only">
            {label} hex color
          </label>
          <input
            id={hexInputId}
            type="text"
            value={hexDraft}
            maxLength={7}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onFocus={() => {
              isEditingHexRef.current = true;
            }}
            onChange={handleHexChange}
            onBlur={commitHexDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitHexDraft();
              }
            }}
            className="fd-dbg-input fd-focus fd-color-hex"
          />
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${label} picker`}
              className="fd-focus fd-close-btn fd-close-sq"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      </div>

      <div
        ref={svRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label} saturation and brightness`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={satPct}
        aria-valuetext={`Saturation ${satPct}%, Brightness ${valPct}%, ${safeVal.toUpperCase()}`}
        onPointerDown={handleSvPointerDown}
        onPointerMove={handleSvPointerMove}
        onPointerUp={endSvDrag}
        onPointerCancel={endSvDrag}
        onLostPointerCapture={endSvDrag}
        onKeyDown={handleSvKeyDown}
        className={`fd-color-sv fd-focus w-full transition-opacity ${svOpacityClass}`}
        style={{
          backgroundColor: hsvHueToHex(hsv.h),
          backgroundImage:
            'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)',
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute w-4 h-4 rounded-full"
          style={{
            left: reticleLeft,
            top: reticleTop,
            transform: 'translate(-50%, -50%)',
            border: '2px solid #fff',
            backgroundColor: safeVal,
            boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.85), 0 2px 6px rgba(0, 0, 0, 0.75)',
          }}
        />
      </div>

      <div className={`flex items-center gap-2 transition-opacity ${hueOpacityClass}`}>
        <input
          type="range"
          min={0}
          max={360}
          step={1}
          value={hueDeg}
          aria-label={`${label} hue`}
          aria-valuetext={`${hueDeg} degrees`}
          onChange={(e) => {
            const nextHue = Number(e.target.value) % 360;
            emitHsv({ h: nextHue, s: hsv.s, v: hsv.v });
          }}
          onPointerDown={(e) => startHueDrag(e.pointerType === 'mouse' ? e.button : 0)}
          onPointerUp={endHueDrag}
          onPointerCancel={endHueDrag}
          onMouseDown={(e) => startHueDrag(e.button)}
          onMouseUp={endHueDrag}
          onTouchStart={() => startHueDrag()}
          onTouchEnd={endHueDrag}
          onTouchCancel={endHueDrag}
          className="fd-color-hue w-full cursor-pointer"
        />
      </div>

      <div
        role="group"
        aria-label={`${label} presets`}
        className={`fd-color-swatches transition-opacity ${fadeAllInOwnDrag}`}
      >
        {swatches.map((swatch) => {
          const isSelected = safeVal === swatch.hex;
          const light = isLightHex(swatch.hex);
          return (
            <button
              key={swatch.hex}
              type="button"
              aria-label={swatch.label}
              aria-pressed={isSelected}
              title={swatch.isDefault ? `${swatch.label} (world default)` : swatch.label}
              onClick={() => emitHex(swatch.hex)}
              className="fd-focus fd-color-swatch relative flex items-center justify-center cursor-pointer"
              style={{ backgroundColor: swatch.hex }}
            >
              {isSelected ? (
                <Icon
                  name="check"
                  size={12}
                  style={{ color: light ? '#0b0a0c' : '#f6f1e8' }}
                />
              ) : swatch.isDefault ? (
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: light ? '#0b0a0c' : '#f6f1e8', opacity: 0.78 }}
                />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
};
