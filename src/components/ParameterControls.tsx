/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useState } from 'react';
import { getFractalDefinition } from '../fractals/catalog';
import {
  DEFAULT_RENDER_CONFIG,
  RENDER_CONFIG_BOUNDS,
  type RenderConfig,
  type RenderConfigInput,
} from '../renderConfig/types';
import { DockPanelShell } from './DockPanelShell';
import { Icon } from './Icons';
import { VernierSlider } from './VernierSlider';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const safeHexColor = (val: string | undefined, fallback: string) =>
  typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fallback;

type SculptTab = 'form' | 'light' | 'atmosphere';

const SCULPT_TABS: readonly { id: SculptTab; label: string }[] = [
  { id: 'form', label: 'Form' },
  { id: 'light', label: 'Light' },
  { id: 'atmosphere', label: 'Atmosphere' },
];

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
  renderConfig?: RenderConfig;
  enabled: boolean;
  onUpdate: (updates: {
    param1?: number;
    param2?: number;
    param3?: number;
    baseColor?: string;
    accentColor?: string;
  }) => void;
  onUpdateRenderConfig?: (updates: RenderConfigInput) => void;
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
  renderConfig = DEFAULT_RENDER_CONFIG,
  enabled,
  onUpdate,
  onUpdateRenderConfig,
  onResetParams,
  onClose,
  isDragging,
  draggingParam,
  setIsDragging,
  setDraggingParam,
}) => {
  const [activeTab, setActiveTab] = useState<SculptTab>('form');

  if (!enabled) return null;

  const def = getFractalDefinition(fractalType);
  const specs = def.paramSpecs;
  const defaults = def.defaults.parameters;
  const fractalName = def.name;
  const isParamDrag = draggingParam !== null && draggingParam !== 'slicer';
  const safeBase = safeHexColor(parameters.baseColor, '#6699ff');
  const safeAccent = safeHexColor(parameters.accentColor, '#3366cc');
  const fadeOthers = isParamDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';

  const defL = DEFAULT_RENDER_CONFIG.lighting;
  const defM = DEFAULT_RENDER_CONFIG.material;
  const defA = DEFAULT_RENDER_CONFIG.atmosphere;

  const handleReset = () => {
    if (onResetParams) onResetParams();
    else {
      onUpdate({
        param1: defaults.param1,
        param2: defaults.param2,
        param3: defaults.param3,
        baseColor: defaults.baseColor,
        accentColor: defaults.accentColor,
      });
    }
    onUpdateRenderConfig?.(DEFAULT_RENDER_CONFIG);
  };

  return (
    <DockPanelShell
      testId="parameters-panel"
      kicker={fractalName}
      title="Sculpt"
      widthClass="sm:w-[368px]"
      isOwnDrag={isParamDrag}
      isHiddenByOtherDrag={isDragging && !isParamDrag}
      fadeChrome={isParamDrag}
      onClose={onClose}
      closeLabel="Close sculpt panel"
      headerActions={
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
      }
    >
      <div
        role="tablist"
        aria-label="Sculpt sections"
        className={`fd-seg grid grid-cols-3 w-full transition-opacity ${fadeOthers}`}
      >
        {SCULPT_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`fd-focus min-h-9 sm:min-h-7 text-[11px] font-medium transition-colors cursor-pointer ${
              activeTab === tab.id
                ? 'fd-accent-pill font-semibold'
                : 'fd-muted hover:text-white hover:bg-white/5'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'form' && (
        <>
          {specs.map((spec) => (
            <VernierSlider
              key={spec.key}
              paramKey={spec.key}
              label={spec.label}
              value={parameters[spec.key]}
              defaultValue={defaults[spec.key]}
              min={spec.min}
              max={spec.max}
              step={spec.step}
              decimals={spec.step < 0.01 ? 3 : 2}
              draggingParam={draggingParam}
              setIsDragging={setIsDragging}
              setDraggingParam={setDraggingParam}
              onChange={(v) => onUpdate({ [spec.key]: v })}
            />
          ))}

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
        </>
      )}

      {activeTab === 'light' && (
        <>
          <VernierSlider
            paramKey="rc-keyIntensity"
            label="Key Intensity"
            value={renderConfig.lighting.keyIntensity}
            defaultValue={defL.keyIntensity}
            min={RENDER_CONFIG_BOUNDS.lighting.keyIntensity[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.keyIntensity[1]}
            step={0.02}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { keyIntensity: v } })}
          />
          <VernierSlider
            paramKey="rc-fillIntensity"
            label="Fill Intensity"
            value={renderConfig.lighting.fillIntensity}
            defaultValue={defL.fillIntensity}
            min={RENDER_CONFIG_BOUNDS.lighting.fillIntensity[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.fillIntensity[1]}
            step={0.02}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { fillIntensity: v } })}
          />
          <VernierSlider
            paramKey="rc-ambient"
            label="Ambient"
            value={renderConfig.lighting.ambient}
            defaultValue={defL.ambient}
            min={RENDER_CONFIG_BOUNDS.lighting.ambient[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.ambient[1]}
            step={0.01}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { ambient: v } })}
          />
          <VernierSlider
            paramKey="rc-specStrength"
            label="Specular"
            value={renderConfig.lighting.specStrength}
            defaultValue={defL.specStrength}
            min={RENDER_CONFIG_BOUNDS.lighting.specStrength[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.specStrength[1]}
            step={0.01}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { specStrength: v } })}
          />
          <VernierSlider
            paramKey="rc-specPower"
            label="Spec Power"
            value={renderConfig.lighting.specPower}
            defaultValue={defL.specPower}
            min={RENDER_CONFIG_BOUNDS.lighting.specPower[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.specPower[1]}
            step={1}
            decimals={0}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { specPower: v } })}
          />
          <VernierSlider
            paramKey="rc-rimStrength"
            label="Rim Light"
            value={renderConfig.lighting.rimStrength}
            defaultValue={defL.rimStrength}
            min={RENDER_CONFIG_BOUNDS.lighting.rimStrength[0]}
            max={RENDER_CONFIG_BOUNDS.lighting.rimStrength[1]}
            step={0.01}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ lighting: { rimStrength: v } })}
          />
          <VernierSlider
            paramKey="rc-exposure"
            label="Exposure"
            value={renderConfig.material.exposure}
            defaultValue={defM.exposure}
            min={RENDER_CONFIG_BOUNDS.material.exposure[0]}
            max={RENDER_CONFIG_BOUNDS.material.exposure[1]}
            step={0.02}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ material: { exposure: v } })}
          />
        </>
      )}

      {activeTab === 'atmosphere' && (
        <>
          <div className={`flex items-center justify-between gap-2 transition-opacity ${fadeOthers}`}>
            <span className="text-xs font-medium fd-muted">Ambient Occlusion</span>
            <button
              type="button"
              role="switch"
              aria-checked={renderConfig.flags.aoEnabled}
              aria-label="Enable ambient occlusion"
              onClick={() =>
                onUpdateRenderConfig?.({ flags: { aoEnabled: !renderConfig.flags.aoEnabled } })
              }
              className={`fd-focus min-h-9 sm:min-h-7 px-3 rounded-xs border text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                renderConfig.flags.aoEnabled
                  ? 'fd-accent-pill'
                  : 'bg-white/5 fd-subtle hover:text-white'
              }`}
            >
              {renderConfig.flags.aoEnabled ? 'On' : 'Off'}
            </button>
          </div>
          <VernierSlider
            paramKey="rc-aoStrength"
            label="AO Strength"
            value={renderConfig.atmosphere.aoStrength}
            defaultValue={defA.aoStrength}
            min={RENDER_CONFIG_BOUNDS.atmosphere.aoStrength[0]}
            max={RENDER_CONFIG_BOUNDS.atmosphere.aoStrength[1]}
            step={0.02}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ atmosphere: { aoStrength: v } })}
          />

          <div className={`flex items-center justify-between gap-2 pt-1 border-t transition-opacity ${fadeOthers}`}>
            <span className="text-xs font-medium fd-muted">Distance Fog</span>
            <button
              type="button"
              role="switch"
              aria-checked={renderConfig.flags.fogEnabled}
              aria-label="Enable distance fog"
              onClick={() =>
                onUpdateRenderConfig?.({ flags: { fogEnabled: !renderConfig.flags.fogEnabled } })
              }
              className={`fd-focus min-h-9 sm:min-h-7 px-3 rounded-xs border text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                renderConfig.flags.fogEnabled
                  ? 'fd-accent-pill'
                  : 'bg-white/5 fd-subtle hover:text-white'
              }`}
            >
              {renderConfig.flags.fogEnabled ? 'On' : 'Off'}
            </button>
          </div>
          <VernierSlider
            paramKey="rc-fogDensity"
            label="Fog Density"
            value={renderConfig.atmosphere.fogDensity}
            defaultValue={defA.fogDensity}
            min={RENDER_CONFIG_BOUNDS.atmosphere.fogDensity[0]}
            max={RENDER_CONFIG_BOUNDS.atmosphere.fogDensity[1]}
            step={0.01}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ atmosphere: { fogDensity: v } })}
          />
          <VernierSlider
            paramKey="rc-fogStart"
            label="Fog Start"
            value={renderConfig.atmosphere.fogStart}
            defaultValue={defA.fogStart}
            min={RENDER_CONFIG_BOUNDS.atmosphere.fogStart[0]}
            max={RENDER_CONFIG_BOUNDS.atmosphere.fogStart[1]}
            step={0.1}
            decimals={1}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={(v) => onUpdateRenderConfig?.({ atmosphere: { fogStart: v } })}
          />

          <div className={`flex items-center gap-2 pt-2.5 border-t transition-opacity ${fadeOthers}`}>
            <label className="fd-color-well">
              <input
                type="color"
                aria-label="Fog Color"
                value={safeHexColor(renderConfig.atmosphere.fogColor, '#000000')}
                onChange={(e) => onUpdateRenderConfig?.({ atmosphere: { fogColor: e.target.value } })}
                className="fd-color-input fd-focus-out w-7 h-7 rounded-xs cursor-pointer shrink-0"
              />
              <span className="flex flex-col min-w-0">
                <span className="text-[10px] fd-muted leading-tight">Fog</span>
                <span className="text-[11px] font-mono uppercase fd-ink tabular-nums truncate">
                  {safeHexColor(renderConfig.atmosphere.fogColor, '#000000')}
                </span>
              </span>
            </label>

            <label className="fd-color-well">
              <input
                type="color"
                aria-label="Sky Color"
                value={safeHexColor(renderConfig.atmosphere.skyColor, '#000000')}
                onChange={(e) => onUpdateRenderConfig?.({ atmosphere: { skyColor: e.target.value } })}
                className="fd-color-input fd-focus-out w-7 h-7 rounded-xs cursor-pointer shrink-0"
              />
              <span className="flex flex-col min-w-0">
                <span className="text-[10px] fd-muted leading-tight">Sky</span>
                <span className="text-[11px] font-mono uppercase fd-ink tabular-nums truncate">
                  {safeHexColor(renderConfig.atmosphere.skyColor, '#000000')}
                </span>
              </span>
            </label>
          </div>
        </>
      )}
    </DockPanelShell>
  );
};
