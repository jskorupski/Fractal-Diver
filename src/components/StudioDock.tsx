/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React from 'react';
import type { RenderConfig, RenderConfigInput } from '../renderConfig/types';
import { STOP_HUD_PROPS } from '../utils/theme';
import { FractalSelectorTrigger, FractalWorldGallery, type WorldPaletteMap } from './FractalSelector';
import { Icon } from './Icons';
import { ParameterPanel, ParameterToggle } from './ParameterControls';
import { RefiningStatusChip, type RefiningStatusChipHandle } from './RefiningStatusChip';
import { SlicerPanel, SlicerToggle } from './SlicerControls';

interface StudioDockProps {
  dockOverlayRef: React.RefObject<HTMLDivElement | null>;
  fractalType: number;
  parameters: {
    param1: number;
    param2: number;
    param3: number;
    baseColor?: string;
    accentColor?: string;
  };
  slicer: { enabled: boolean; offset: number; axis: number };
  renderConfig: RenderConfig;
  hasOpenDockPanel: boolean;
  debugExpanded: boolean;
  uiHidden: boolean;
  hideChromeOnDrag: boolean;
  navNotice: string | null;
  showWhisper: boolean;
  refiningChipRef?: React.RefObject<RefiningStatusChipHandle | null>;
  showRefiningChip?: boolean;
  initialRefiningProgress?: number | null;
  isTouchDevice: boolean;
  worldPickerOpen: boolean;
  worldListboxId: string;
  worldTriggerRef: React.RefObject<HTMLButtonElement | null>;
  worldInitialFocusRef: React.MutableRefObject<number | null>;
  worldOpenedViaSpaceRef: React.MutableRefObject<boolean>;
  slicerStates?: Record<number, boolean>;
  paletteStates?: WorldPaletteMap;
  slicerExpanded: boolean;
  paramsEnabled: boolean;
  isDragging: boolean;
  draggingParam: string | null;
  canUndo: boolean;
  canRedo: boolean;
  onDismissWhisper: () => void;
  onSelectFractal: (type: number) => void;
  onCloseWorldPicker: (restoreFocus?: boolean) => void;
  onToggleWorldPicker: () => void;
  onOpenWorldPickerWithFocus: (idx?: number, viaSpace?: boolean) => void;
  onToggleSlicerPopover: () => void;
  onCloseSlicer: () => void;
  onToggleSlicerEnabled: () => void;
  onToggleSlicerInvert: () => void;
  onUpdateSlicer: (updates: { offset?: number; axis?: number }) => void;
  onToggleSculptPopover: () => void;
  onCloseParams: () => void;
  onResetParams: () => void;
  onUpdateParameters: (updates: {
    param1?: number;
    param2?: number;
    param3?: number;
    baseColor?: string;
    accentColor?: string;
  }) => void;
  onUpdateRenderConfig: (updates: RenderConfigInput) => void;
  onStepBack: () => void;
  onStepForward: () => void;
  setIsDragging: (dragging: boolean) => void;
  setDraggingParam: (param: string | null) => void;
}

/**
 * Bottom studio dock bar, toast/gesture notices, and hosted popover panels
 * (World Gallery, Cross-Section Slicer, Sculpt Form/Light/Atmosphere).
 */
export const StudioDock: React.FC<StudioDockProps> = ({
  dockOverlayRef,
  fractalType,
  parameters,
  slicer,
  renderConfig,
  hasOpenDockPanel,
  debugExpanded,
  uiHidden,
  hideChromeOnDrag,
  navNotice,
  showWhisper,
  refiningChipRef,
  showRefiningChip = false,
  initialRefiningProgress = null,
  isTouchDevice,
  worldPickerOpen,
  worldListboxId,
  worldTriggerRef,
  worldInitialFocusRef,
  worldOpenedViaSpaceRef,
  slicerStates,
  paletteStates,
  slicerExpanded,
  paramsEnabled,
  isDragging,
  draggingParam,
  canUndo,
  canRedo,
  onDismissWhisper,
  onSelectFractal,
  onCloseWorldPicker,
  onToggleWorldPicker,
  onOpenWorldPickerWithFocus,
  onToggleSlicerPopover,
  onCloseSlicer,
  onToggleSlicerEnabled,
  onToggleSlicerInvert,
  onUpdateSlicer,
  onToggleSculptPopover,
  onCloseParams,
  onResetParams,
  onUpdateParameters,
  onUpdateRenderConfig,
  onStepBack,
  onStepForward,
  setIsDragging,
  setDraggingParam,
}) => (
  <div
    ref={dockOverlayRef}
    data-testid="ui-controls-overlay"
    data-panel-open={hasOpenDockPanel ? 'true' : undefined}
    className={`fd-hud-overlay fd-dock-wrap ${
      uiHidden ? 'opacity-0 pointer-events-none' : hideChromeOnDrag ? 'pointer-events-none' : 'opacity-100'
    }`}
  >
    <span
      role="status"
      data-testid="nav-notice"
      className={`fd-toast fd-surface-panel ${navNotice ? 'opacity-100' : 'opacity-0 hidden'}`}
    >
      {navNotice ?? ''}
    </span>

    {showWhisper && (
      <div
        data-testid="gesture-whisper"
        {...STOP_HUD_PROPS}
        className="fd-whisper fd-surface-dock self-start sm:self-center max-w-[calc(100vw-5.25rem)] inline-flex items-center gap-2 pl-3 pr-1.5 py-1 text-xs fd-muted animate-in fade-in"
      >
        <span className="truncate">
          {isTouchDevice
            ? 'Orbit · Pinch · Double-tap to dive'
            : 'Drag to orbit · Scroll to zoom · Double-click to dive'}
        </span>
        <button
          type="button"
          onClick={onDismissWhisper}
          aria-label="Dismiss hint"
          className="fd-focus fd-icon-btn w-6 h-6 fd-subtle"
        >
          <Icon name="close" size={11} />
        </button>
      </div>
    )}

    <RefiningStatusChip
      ref={refiningChipRef}
      visible={showRefiningChip}
      initialProgress={initialRefiningProgress}
    />

    {worldPickerOpen && (
      <div className="w-full sm:w-auto sm:self-start">
        <FractalWorldGallery
          fractalType={fractalType}
          open={worldPickerOpen}
          listboxId={worldListboxId}
          slicerStates={slicerStates}
          paletteStates={paletteStates}
          initialFocusIndexRef={worldInitialFocusRef}
          openedViaSpaceRef={worldOpenedViaSpaceRef}
          onFractalChange={onSelectFractal}
          onClose={onCloseWorldPicker}
        />
      </div>
    )}

    {slicerExpanded && (
      <div className="w-full sm:w-auto sm:self-end">
        <SlicerPanel
          open={slicerExpanded}
          enabled={slicer.enabled}
          offset={slicer.offset}
          axis={slicer.axis}
          slicerInvert={renderConfig.flags.slicerInvert}
          onToggleEnabled={onToggleSlicerEnabled}
          onToggleInvert={onToggleSlicerInvert}
          onClose={onCloseSlicer}
          onUpdate={onUpdateSlicer}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      </div>
    )}

    {paramsEnabled && (
      <div className="w-full sm:w-auto sm:self-end">
        <ParameterPanel
          fractalType={fractalType}
          parameters={parameters}
          renderConfig={renderConfig}
          enabled={paramsEnabled}
          onResetParams={onResetParams}
          onClose={onCloseParams}
          onUpdate={onUpdateParameters}
          onUpdateRenderConfig={onUpdateRenderConfig}
          isDragging={isDragging}
          draggingParam={draggingParam}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />
      </div>
    )}

    <div
      data-testid="main-controls-group"
      {...STOP_HUD_PROPS}
      className={`fd-mobile-dock-stack fd-dock-bar ${hasOpenDockPanel || debugExpanded ? 'hidden sm:flex' : ''} ${
        hideChromeOnDrag || draggingParam ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="flex-1 sm:flex-none min-w-0 flex items-center">
        <FractalSelectorTrigger
          fractalType={fractalType}
          open={worldPickerOpen}
          listboxId={worldListboxId}
          triggerRef={worldTriggerRef}
          baseColor={parameters.baseColor}
          accentColor={parameters.accentColor}
          onToggle={onToggleWorldPicker}
          onOpenWithFocus={onOpenWorldPickerWithFocus}
        />
      </div>

      <span aria-hidden="true" className="fd-divider" />

      <div className="inline-flex items-stretch shrink-0">
        <button
          type="button"
          data-testid="undo-btn"
          onClick={() => {
            if (canUndo) onStepBack();
          }}
          aria-label="Undo view"
          aria-disabled={!canUndo}
          title="Undo view (⌘Z / Backspace)"
          className={`fd-focus fd-pill-btn fd-dock-pill ${!canUndo ? 'opacity-35 cursor-not-allowed' : ''}`}
        >
          <Icon name="undo" size={15} />
          <span className="fd-dock-label leading-none">Undo</span>
        </button>

        <span aria-hidden="true" className="fd-divider" />

        <button
          type="button"
          data-testid="redo-btn"
          onClick={() => {
            if (canRedo) onStepForward();
          }}
          aria-label="Redo view"
          aria-disabled={!canRedo}
          title="Redo view (⌘⇧Z / Alt+→)"
          className={`fd-focus fd-pill-btn fd-dock-pill ${!canRedo ? 'opacity-35 cursor-not-allowed' : ''}`}
        >
          <Icon name="redo" size={15} />
          <span className="fd-dock-label leading-none">Redo</span>
        </button>
      </div>

      <span aria-hidden="true" className="fd-divider" />

      <div className="inline-flex items-stretch shrink-0">
        <SlicerToggle enabled={slicer.enabled} panelOpen={slicerExpanded} onToggle={onToggleSlicerPopover} />
        <span aria-hidden="true" className="fd-divider" />
        <ParameterToggle enabled={paramsEnabled} onToggle={onToggleSculptPopover} />
      </div>
    </div>
  </div>
);
