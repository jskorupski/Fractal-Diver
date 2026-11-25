/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useEffect, useId, useRef } from 'react';
import { FRACTAL_CONFIGS, FRACTAL_NAMES } from '../constants/fractals';
import { FRACTAL_VISUAL_META, STOP_HUD_PROPS } from '../utils/theme';
import { FractalSpecimen } from './FractalSpecimen';
import { Icon } from './Icons';

const FRACTAL_IDS = Object.keys(FRACTAL_NAMES).sort((a, b) => Number(a) - Number(b));

export type WorldPaletteMap = Record<number, readonly [string | undefined, string | undefined]>;

interface FractalSelectorProps {
  fractalType: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFractalChange: (type: number) => void;
  slicerStates?: Record<number, boolean>;
  paletteStates?: WorldPaletteMap;
}

export const FractalSelectorTrigger: React.FC<{
  fractalType: number;
  open: boolean;
  listboxId: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  baseColor?: string;
  accentColor?: string;
  onToggle: () => void;
  onOpenWithFocus: (index?: number, viaSpace?: boolean) => void;
}> = React.memo(({ fractalType, open, listboxId, triggerRef, baseColor, accentColor, onToggle, onOpenWithFocus }) => {
  const key = String(fractalType);
  const name = FRACTAL_NAMES[key] ?? 'Mandelbulb';

  return (
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-label="Select fractal"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listboxId : undefined}
      data-testid="fractal-picker-trigger"
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          onToggle();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter') {
          e.preventDefault();
          if (!open) onOpenWithFocus(fractalType, false);
        } else if (e.key === ' ') {
          e.preventDefault();
          if (!open) onOpenWithFocus(fractalType, true);
          else onToggle();
        }
      }}
      className={`fd-focus flex items-center gap-1.5 sm:gap-2 flex-1 sm:flex-none min-w-0 min-h-11 sm:min-h-9 pl-1.5 pr-2 sm:pl-2 sm:pr-3 py-1 transition-colors cursor-pointer ${
        open ? 'fd-accent-soft' : 'hover:bg-white/5'
      }`}
    >
      <FractalSpecimen
        fractalType={fractalType}
        baseColor={baseColor}
        accentColor={accentColor}
        variant="thumb"
        className="w-7 h-7 rounded-xs border shrink-0 overflow-hidden"
      />
      <span className="flex flex-col items-start min-w-0 text-left">
        <span className="font-serif text-[13px] sm:text-[15px] fd-ink leading-tight truncate max-w-28 sm:max-w-36">
          {name}
        </span>
        <span className="sm:hidden text-[9px] tracking-wider uppercase fd-muted leading-tight">
          Worlds
        </span>
      </span>
      <Icon
        name="chevronDown"
        size={12}
        className={`ml-auto sm:ml-0.5 fd-muted transition-transform ${open ? 'rotate-180 fd-accent-text' : ''}`}
      />
    </button>
  );
});

export const FractalWorldGallery: React.FC<{
  fractalType: number;
  open: boolean;
  listboxId: string;
  onClose: (restoreFocus?: boolean) => void;
  onFractalChange: (type: number) => void;
  slicerStates?: Record<number, boolean>;
  paletteStates?: WorldPaletteMap;
  initialFocusIndexRef: React.MutableRefObject<number | null>;
  openedViaSpaceRef: React.MutableRefObject<boolean>;
}> = ({
  fractalType,
  open,
  listboxId,
  onClose,
  onFractalChange,
  slicerStates,
  paletteStates,
  initialFocusIndexRef,
  openedViaSpaceRef,
}) => {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const spaceKeyDownInsideRef = useRef<boolean>(false);

  useEffect(() => {
    if (!open) {
      spaceKeyDownInsideRef.current = false;
      return;
    }
    const targetIdx = initialFocusIndexRef.current ?? fractalType;
    initialFocusIndexRef.current = null;
    (optionRefs.current[targetIdx] ?? optionRefs.current[0])?.focus();
  }, [open, fractalType, initialFocusIndexRef]);

  if (!open) return null;

  const focusOption = (idx: number) => {
    optionRefs.current[(idx + FRACTAL_IDS.length) % FRACTAL_IDS.length]?.focus();
  };

  const commitOption = (idNum: number) => {
    onFractalChange(idNum);
    onClose(true);
  };

  const handleListboxKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const activeIdx = optionRefs.current.findIndex((el) => el === document.activeElement);
    const cur = activeIdx >= 0 ? activeIdx : fractalType;
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      focusOption(cur + 1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      focusOption(cur - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusOption(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusOption(FRACTAL_IDS.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commitOption(cur);
    } else if (e.key === ' ') {
      e.preventDefault();
      spaceKeyDownInsideRef.current = true;
    }
  };

  const handleListboxKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== ' ') return;
    if (openedViaSpaceRef.current && !spaceKeyDownInsideRef.current) {
      openedViaSpaceRef.current = false;
      return;
    }
    if (spaceKeyDownInsideRef.current) {
      spaceKeyDownInsideRef.current = false;
      openedViaSpaceRef.current = false;
      e.preventDefault();
      const activeIdx = optionRefs.current.findIndex((el) => el === document.activeElement);
      commitOption(activeIdx >= 0 ? activeIdx : fractalType);
    }
  };

  return (
    <div
      data-testid="world-gallery-panel"
      {...STOP_HUD_PROPS}
      className="fd-dock-panel-host fd-panel-shell fd-surface-panel fd-panel-scroll animate-in fade-in slide-in-from-bottom-4 sm:w-[440px]"
    >
      <div aria-hidden="true" className="fd-drag-handle sm:hidden" />

      <div className="flex items-center justify-between mb-3">
        <div className="flex items-baseline gap-2">
          <span className="font-serif text-lg fd-ink">Select World</span>
          <span className="text-[11px] fd-subtle">6 forms</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] fd-subtle">
            <kbd className="fd-kbd">1</kbd>–<kbd className="fd-kbd">6</kbd>
          </span>
          <button
            type="button"
            onClick={() => onClose(true)}
            aria-label="Close world gallery"
            className="fd-focus fd-close-btn fd-close-sq"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>

      <div
        id={listboxId}
        role="listbox"
        aria-label="Fractal worlds"
        tabIndex={-1}
        onKeyDown={handleListboxKeyDown}
        onKeyUp={handleListboxKeyUp}
        className="grid grid-cols-3 gap-2 sm:gap-2.5"
      >
        {FRACTAL_IDS.map((idStr, idx) => {
          const idNum = Number(idStr);
          const name = FRACTAL_NAMES[idStr]!;
          const cfg = FRACTAL_CONFIGS[idStr]!;
          const meta = FRACTAL_VISUAL_META[idStr] ?? FRACTAL_VISUAL_META['0'];
          const isSelected = fractalType === idNum;
          const isSliced = slicerStates ? Boolean(slicerStates[idNum]) : cfg.slicer.enabled;
          const [cardBase, cardAccent] = paletteStates?.[idNum] ?? [
            cfg.parameters.baseColor,
            cfg.parameters.accentColor,
          ];

          return (
            <button
              key={idStr}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={isSelected}
              aria-label={name}
              onClick={() => commitOption(idNum)}
              className="fd-focus fd-world-card group"
            >
              <div className="relative w-full aspect-[4/3] sm:aspect-square bg-[#0b0a0c] overflow-hidden">
                <FractalSpecimen
                  fractalType={idNum}
                  baseColor={cardBase}
                  accentColor={cardAccent}
                  variant="plate"
                  className="w-full h-full transition-transform duration-300 group-hover:scale-105 motion-reduce:transform-none"
                />
                {isSelected ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-1.5 left-1.5 w-5 h-5 rounded-xs flex items-center justify-center fd-accent-bg text-[#14100d] shadow"
                  >
                    <Icon name="check" size={11} />
                  </span>
                ) : isSliced ? (
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-xs bg-black/80 border text-[9px] font-medium uppercase tracking-wider fd-accent-text">
                    Sliced
                  </span>
                ) : null}
                <span
                  aria-hidden="true"
                  className="hidden sm:inline-flex absolute bottom-1.5 right-1.5 w-5 h-5 items-center justify-center rounded-xs bg-black/75 border font-mono text-[10px] fd-ink"
                >
                  {idx + 1}
                </span>
              </div>
              <div className="px-2 py-1.5 sm:px-2.5 sm:py-2 flex flex-col gap-0.5 min-w-0">
                <span className="font-serif text-xs sm:text-sm fd-ink leading-tight truncate">
                  {name}
                </span>
                <span className="text-[10px] fd-muted truncate">{meta.tag}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const FractalSelector: React.FC<
  Omit<FractalSelectorProps, 'open' | 'onOpenChange'> & {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  }
> = ({ fractalType, onFractalChange, slicerStates, paletteStates, open: controlledOpen, onOpenChange }) => {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setUncontrolledOpen(next));

  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const initialFocusIndexRef = useRef<number | null>(null);
  const openedViaSpaceRef = useRef<boolean>(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const activePalette = paletteStates?.[fractalType];

  return (
    <div ref={rootRef} className="relative inline-flex items-center">
      <FractalSelectorTrigger
        fractalType={fractalType}
        open={open}
        listboxId={listboxId}
        triggerRef={triggerRef}
        baseColor={activePalette?.[0]}
        accentColor={activePalette?.[1]}
        onToggle={() => setOpen(!open)}
        onOpenWithFocus={(idx, viaSpace) => {
          initialFocusIndexRef.current = idx ?? fractalType;
          openedViaSpaceRef.current = Boolean(viaSpace);
          setOpen(true);
        }}
      />
      {open && (
        <div className="absolute bottom-full left-0 mb-3 z-40">
          <FractalWorldGallery
            fractalType={fractalType}
            open={open}
            listboxId={listboxId}
            slicerStates={slicerStates}
            paletteStates={paletteStates}
            initialFocusIndexRef={initialFocusIndexRef}
            openedViaSpaceRef={openedViaSpaceRef}
            onFractalChange={onFractalChange}
            onClose={(restoreFocus) => {
              setOpen(false);
              if (restoreFocus) triggerRef.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
};
