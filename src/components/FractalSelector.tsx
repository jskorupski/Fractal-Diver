/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import { RotateCcw, Undo2 } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { FRACTAL_NAMES } from '../constants/fractals';

interface FractalSelectorProps {
  fractalType: number;
  onFractalChange: (type: number) => void;
  onResetView: () => void;
  canStepBack?: boolean;
  onStepBack?: () => void;
}

/**
 * FractalSelector Component.
 * Provides a dropdown for selecting the fractal type, a history step-back button, and a reset button.
 */
export const FractalSelector: React.FC<FractalSelectorProps> = ({
  fractalType,
  onFractalChange,
  onResetView,
  canStepBack = false,
  onStepBack,
}) => {
  return (
    <>
      {/* Fractal Selection Menu */}
      <Select
        value={fractalType.toString()}
        onValueChange={(value) => {
          if (value !== null) {
            onFractalChange(parseInt(value, 10));
          }
        }}
      >
        <SelectTrigger
          aria-label="Select fractal"
          className="flex-1 min-w-0 sm:flex-none w-auto sm:w-[148px] bg-transparent text-cyan-300 border-none focus:ring-0 font-mono uppercase tracking-wider text-[10px] sm:text-[11px] h-11 hover:text-cyan-200 transition-colors px-2 sm:px-3.5"
        >
          <SelectValue>{FRACTAL_NAMES[fractalType.toString()]}</SelectValue>
        </SelectTrigger>
        <SelectContent className="bg-black/95 backdrop-blur-3xl border border-cyan-500/40 text-cyan-300 font-mono uppercase text-[11px]">
          {Object.entries(FRACTAL_NAMES).map(([val, name]) => (
            <SelectItem
              key={val}
              value={val}
              className="focus:bg-cyan-400 focus:text-black cursor-pointer py-3"
            >
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {/* Step Back History Button (optional standalone backward-compatible) */}
      {onStepBack && (
        <button
          type="button"
          onClick={() => {
            if (!canStepBack) return;
            onStepBack();
          }}
          aria-label="Step back to previous view"
          aria-disabled={!canStepBack}
          title="Step back (Backspace)"
          className={`w-9 min-[380px]:w-10 sm:w-10 flex items-center justify-center flex-none border-l border-cyan-500/20 rounded-none h-11 p-0 shrink-0 transition-colors focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400 ${
            canStepBack
              ? 'text-cyan-300 hover:text-cyan-200 hover:bg-cyan-500/15 cursor-pointer'
              : 'text-cyan-300 opacity-35 cursor-not-allowed'
          }`}
        >
          <Undo2 className="w-4 h-4" aria-hidden="true" />
        </button>
      )}

      {/* Reset View Button */}
      <button
        type="button"
        onClick={onResetView}
        className="w-9 min-[380px]:w-10 sm:w-auto flex flex-col sm:flex-row items-center justify-center sm:gap-2 flex-none text-cyan-300 hover:text-cyan-200 hover:bg-cyan-500/15 font-mono uppercase tracking-widest text-[10px] sm:text-[11px] h-11 p-0 sm:px-4 border-l border-cyan-500/20 rounded-none shrink-0 cursor-pointer transition-colors focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
        title="Reset View"
        aria-label="Reset View"
      >
        <RotateCcw className="w-4 h-4 sm:hidden" aria-hidden="true" />
        <span className="hidden sm:inline">Reset</span>
      </button>
    </>
  );
};
