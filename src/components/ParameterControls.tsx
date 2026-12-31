/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useId, useRef, useState } from 'react';
import { getFractalDefinition } from '../fractals/catalog';
import {
  DEFAULT_RENDER_CONFIG,
  RENDER_CONFIG_BOUNDS,
  type RenderConfig,
  type RenderConfigInput,
} from '../renderConfig/types';
import { safeHexColor } from '../utils/color';
import { DockPanelShell } from './DockPanelShell';
import { FolioColorPicker, type ColorPaletteKind } from './FolioColorPicker';
import { Icon } from './Icons';
import { VernierSlider } from './VernierSlider';

type SculptTab = 'form' | 'color' | 'light' | 'atmosphere';
type LightSubTab = 'key' | 'fine';
type ColorKey = 'baseColor' | 'accentColor' | 'fogColor' | 'skyColor';

const SCULPT_TABS: readonly { id: SculptTab; label: string }[] = [
  { id: 'form', label: 'Form' },
  { id: 'color', label: 'Color' },
  { id: 'light', label: 'Light' },
  { id: 'atmosphere', label: 'Atmos' },
];

interface ColorWellMeta {
  label: string;
  shortLabel: string;
  palette: ColorPaletteKind;
  paramKey: string;
}

const COLOR_WELL_META: Record<ColorKey, ColorWellMeta> = {
  baseColor: {
    label: 'Primary Tone',
    shortLabel: 'Prim',
    palette: 'surface',
    paramKey: 'color-baseColor',
  },
  accentColor: {
    label: 'Accent Tone',
    shortLabel: 'Acc',
    palette: 'surface',
    paramKey: 'color-accentColor',
  },
  fogColor: {
    label: 'Fog Color',
    shortLabel: 'Fog',
    palette: 'atmosphere',
    paramKey: 'color-fogColor',
  },
  skyColor: {
    label: 'Sky Color',
    shortLabel: 'Sky',
    palette: 'atmosphere',
    paramKey: 'color-skyColor',
  },
};

interface ColorWellTriggerProps {
  colorKey: ColorKey;
  hex: string;
  active: boolean;
  onSelect: () => void;
}

const ColorWellTrigger: React.FC<ColorWellTriggerProps> = ({
  colorKey,
  hex,
  active,
  onSelect,
}) => {
  const meta = COLOR_WELL_META[colorKey];
  return (
    <button
      type="button"
      aria-label={meta.label}
      aria-pressed={active}
      title={`${meta.label} (${hex.toUpperCase()})`}
      onClick={onSelect}
      className={`fd-focus fd-color-well ${active ? 'fd-accent-pill' : ''}`}
    >
      <span
        aria-hidden="true"
        className="fd-color-chip w-4 h-4 rounded-xs shrink-0"
        style={{ backgroundColor: hex }}
      />
      <span className="text-[11px] font-semibold leading-none truncate">{meta.shortLabel}</span>
    </button>
  );
};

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

export const ParameterPanel: React.FC<ParameterPanelProps> = React.memo(({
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
  const [lightSubTab, setLightSubTab] = useState<LightSubTab>('key');
  const [activeColorKey, setActiveColorKey] = useState<ColorKey>('baseColor');
  const pickerId = useId();
  const tabsIdPrefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  if (!enabled) return null;

  const def = getFractalDefinition(fractalType);
  const specs = def.paramSpecs;
  const defaults = def.defaults.parameters;
  const fractalName = def.name;
  const isParamDrag = draggingParam !== null && draggingParam !== 'slicer';
  const safeBase = safeHexColor(parameters.baseColor, '#6699ff');
  const safeAccent = safeHexColor(parameters.accentColor, '#3366cc');
  const defL = DEFAULT_RENDER_CONFIG.lighting;
  const defM = DEFAULT_RENDER_CONFIG.material;
  const defA = DEFAULT_RENDER_CONFIG.atmosphere;
  const safeFog = safeHexColor(renderConfig.atmosphere.fogColor, defA.fogColor);
  const safeSky = safeHexColor(renderConfig.atmosphere.skyColor, defA.skyColor);
  const fadeOthers = isParamDrag ? 'opacity-0 pointer-events-none' : 'opacity-100';

  const handleReset = () => {
    if (onResetParams) {
      onResetParams();
      return;
    }
    onUpdate({
      param1: defaults.param1,
      param2: defaults.param2,
      param3: defaults.param3,
      baseColor: defaults.baseColor,
      accentColor: defaults.accentColor,
    });
    onUpdateRenderConfig?.({
      ...DEFAULT_RENDER_CONFIG,
      flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: renderConfig.flags.slicerInvert },
    });
  };

  const colorValueMap: Record<ColorKey, { value: string; defaultValue: string; onChange: (hex: string) => void }> = {
    baseColor: {
      value: safeBase,
      defaultValue: defaults.baseColor,
      onChange: (hex) => onUpdate({ baseColor: hex }),
    },
    accentColor: {
      value: safeAccent,
      defaultValue: defaults.accentColor,
      onChange: (hex) => onUpdate({ accentColor: hex }),
    },
    fogColor: {
      value: safeFog,
      defaultValue: defA.fogColor,
      onChange: (hex) => onUpdateRenderConfig?.({ atmosphere: { fogColor: hex } }),
    },
    skyColor: {
      value: safeSky,
      defaultValue: defA.skyColor,
      onChange: (hex) => onUpdateRenderConfig?.({ atmosphere: { skyColor: hex } }),
    },
  };

  const activeColorMeta = COLOR_WELL_META[activeColorKey];
  const activeColorBinding = colorValueMap[activeColorKey];
  const getTabId = (tabId: SculptTab) => `${tabsIdPrefix}-tab-${tabId}`;
  const getPanelId = (tabId: SculptTab) => `${tabsIdPrefix}-panel-${tabId}`;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % SCULPT_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + SCULPT_TABS.length) % SCULPT_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = SCULPT_TABS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextTab = SCULPT_TABS[nextIdx];
    setActiveTab(nextTab.id);
    tabRefs.current[nextIdx]?.focus();
  };

  return (
    <DockPanelShell
      testId="parameters-panel"
      kicker={fractalName}
      title="Sculpt"
      widthClass=""
      panelClassName="fd-sculpt-panel"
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
        className={`fd-seg grid grid-cols-4 w-full transition-opacity ${fadeOthers}`}
      >
        {SCULPT_TABS.map((tab, idx) => {
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={getTabId(tab.id)}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={getPanelId(tab.id)}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`fd-focus min-h-9 sm:min-h-7 text-[11px] font-medium transition-colors cursor-pointer ${
                isSelected
                  ? 'fd-accent-pill font-semibold'
                  : 'fd-muted hover:text-white fd-hover-wash'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'form' && (
        <div
          id={getPanelId('form')}
          role="tabpanel"
          aria-labelledby={getTabId('form')}
          className="flex flex-col gap-3"
        >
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
        </div>
      )}

      {activeTab === 'color' && (
        <div
          id={getPanelId('color')}
          role="tabpanel"
          aria-labelledby={getTabId('color')}
          className="flex flex-col gap-2.5"
        >
          <div
            role="group"
            aria-label="Color targets"
            className={`fd-color-strip transition-opacity ${fadeOthers}`}
          >
            <ColorWellTrigger
              colorKey="baseColor"
              hex={safeBase}
              active={activeColorKey === 'baseColor'}
              onSelect={() => setActiveColorKey('baseColor')}
            />

            <button
              type="button"
              onClick={() => onUpdate({ baseColor: safeAccent, accentColor: safeBase })}
              aria-label="Swap primary and accent colors"
              title="Swap Primary & Accent colors"
              className="fd-focus fd-close-btn fd-color-swap fd-muted"
            >
              <Icon name="swap" size={13} />
            </button>

            <ColorWellTrigger
              colorKey="accentColor"
              hex={safeAccent}
              active={activeColorKey === 'accentColor'}
              onSelect={() => setActiveColorKey('accentColor')}
            />

            <ColorWellTrigger
              colorKey="fogColor"
              hex={safeFog}
              active={activeColorKey === 'fogColor'}
              onSelect={() => setActiveColorKey('fogColor')}
            />

            <ColorWellTrigger
              colorKey="skyColor"
              hex={safeSky}
              active={activeColorKey === 'skyColor'}
              onSelect={() => setActiveColorKey('skyColor')}
            />
          </div>

          <FolioColorPicker
            key={activeColorKey}
            id={pickerId}
            label={activeColorMeta.label}
            paramKey={activeColorMeta.paramKey}
            value={activeColorBinding.value}
            defaultValue={activeColorBinding.defaultValue}
            palette={activeColorMeta.palette}
            draggingParam={draggingParam}
            setIsDragging={setIsDragging}
            setDraggingParam={setDraggingParam}
            onChange={activeColorBinding.onChange}
          />
        </div>
      )}

      {activeTab === 'light' && (
        <div
          id={getPanelId('light')}
          role="tabpanel"
          aria-labelledby={getTabId('light')}
          className="flex flex-col gap-2.5"
        >
          <div
            role="group"
            aria-label="Light controls"
            className={`grid grid-cols-2 gap-1.5 transition-opacity ${fadeOthers}`}
          >
            <button
              type="button"
              aria-pressed={lightSubTab === 'key'}
              onClick={() => setLightSubTab('key')}
              className={`fd-focus fd-subpill ${lightSubTab === 'key' ? 'fd-accent-pill' : ''}`}
            >
              Key
            </button>
            <button
              type="button"
              aria-pressed={lightSubTab === 'fine'}
              onClick={() => setLightSubTab('fine')}
              className={`fd-focus fd-subpill ${lightSubTab === 'fine' ? 'fd-accent-pill' : ''}`}
            >
              Fine
            </button>
          </div>

          {lightSubTab === 'key' ? (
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
          ) : (
            <>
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
            </>
          )}
        </div>
      )}

      {activeTab === 'atmosphere' && (
        <div
          id={getPanelId('atmosphere')}
          role="tabpanel"
          aria-labelledby={getTabId('atmosphere')}
          className="flex flex-col gap-2.5"
        >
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
                  : 'fd-switch-off fd-subtle hover:text-white'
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
                  : 'fd-switch-off fd-subtle hover:text-white'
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
        </div>
      )}
    </DockPanelShell>
  );
});
