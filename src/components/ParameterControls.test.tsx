/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ParameterToggle, ParameterPanel } from './ParameterControls';
import { FRACTAL_CONFIGS, FRACTAL_PARAM_SPECS } from '../constants/fractals';
import { DEFAULT_RENDER_CONFIG } from '../renderConfig/types';

describe('ParameterControls', () => {
  describe('ParameterToggle', () => {
    it('renders Sculpt trigger and calls onToggle', () => {
      const onToggle = vi.fn();
      render(<ParameterToggle enabled={false} onToggle={onToggle} />);
      const button = screen.getByTestId('sculpt-toggle');
      expect(button).toBeInTheDocument();
      expect(button).toHaveAttribute('aria-label', 'Sculpt parameters');
      fireEvent.click(button);
      expect(onToggle).toHaveBeenCalledTimes(1);
    });
  });

  describe('ParameterPanel', () => {
    it('renders curated 3-knob sliders for all 6 fractals with expected ranges, precision, and updates', () => {
      for (const [id, specs] of Object.entries(FRACTAL_PARAM_SPECS)) {
        const onUpdate = vi.fn();
        const cfg = FRACTAL_CONFIGS[id]!;
        const { unmount } = render(
          <ParameterPanel
            fractalType={Number(id)}
            parameters={cfg.parameters}
            enabled={true}
            onUpdate={onUpdate}
            isDragging={false}
            draggingParam={null}
            setIsDragging={vi.fn()}
            setDraggingParam={vi.fn()}
          />,
        );

        expect(screen.getByText('Sculpt')).toBeInTheDocument();
        for (const spec of specs) {
          const slider = screen.getByLabelText(spec.label) as HTMLInputElement;
          expect(slider.min).toBe(String(spec.min));
          expect(slider.max).toBe(String(spec.max));
          expect(slider.step).toBe(String(spec.step));

          const midRaw = Number(((spec.min + spec.max) / 2).toFixed(3));
          const testVal =
            Math.abs(midRaw - cfg.parameters[spec.key]) < 1e-6
              ? Number((midRaw + spec.step).toFixed(3))
              : midRaw;
          fireEvent.change(slider, { target: { value: String(testVal) } });
          expect(onUpdate).toHaveBeenCalledWith({ [spec.key]: testVal });
        }

        unmount();
      }
    });

    it('renders Color tab with always-open FolioColorPicker, well switching, swap, and camera-safe Reset', () => {
      const onUpdate = vi.fn();
      const onResetParams = vi.fn();
      const onUpdateRenderConfig = vi.fn();
      const params = {
        param1: 12.0,
        param2: 0.5,
        param3: 0.2,
        baseColor: '#ffffff',
        accentColor: '#000000',
      };

      render(
        <ParameterPanel
          fractalType={0}
          parameters={params}
          enabled={true}
          onUpdate={onUpdate}
          onUpdateRenderConfig={onUpdateRenderConfig}
          onResetParams={onResetParams}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      const panel = screen.getByTestId('parameters-panel');
      expect(panel).toHaveClass('fd-sculpt-panel');
      expect(panel).not.toHaveAttribute('data-picker-open');

      // Form tab shows only the 3 fractal sliders
      expect(screen.queryByRole('button', { name: 'Primary Tone' })).not.toBeInTheDocument();

      // Switch to Color tab: all 4 wells and Primary Tone picker are immediately visible
      fireEvent.click(screen.getByRole('tab', { name: 'Color' }));
      expect(screen.getByRole('tab', { name: 'Color' })).toHaveAttribute('aria-selected', 'true');

      const primaryBtn = screen.getByRole('button', { name: 'Primary Tone' });
      const accentBtn = screen.getByRole('button', { name: 'Accent Tone' });
      const fogBtn = screen.getByRole('button', { name: 'Fog Color' });
      const skyBtn = screen.getByRole('button', { name: 'Sky Color' });
      expect(primaryBtn).toHaveAttribute('aria-pressed', 'true');
      expect(accentBtn).toHaveAttribute('aria-pressed', 'false');
      expect(fogBtn).toHaveAttribute('aria-pressed', 'false');
      expect(skyBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('color-picker-color-baseColor')).toBeInTheDocument();

      const hexInput = screen.getByLabelText('Primary Tone hex color') as HTMLInputElement;
      fireEvent.change(hexInput, { target: { value: '#ff0000' } });
      expect(onUpdate).toHaveBeenCalledWith({ baseColor: '#ff0000' });

      // Clicking Accent switches the always-open picker to Accent Tone
      fireEvent.click(accentBtn);
      expect(primaryBtn).toHaveAttribute('aria-pressed', 'false');
      expect(accentBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByTestId('color-picker-color-baseColor')).not.toBeInTheDocument();
      expect(screen.getByTestId('color-picker-color-accentColor')).toBeInTheDocument();

      // Clicking Sky Color & Fog Color switches to RenderConfig atmosphere pickers
      fireEvent.click(skyBtn);
      expect(skyBtn).toHaveAttribute('aria-pressed', 'true');
      const skyHexInput = screen.getByLabelText('Sky Color hex color') as HTMLInputElement;
      fireEvent.change(skyHexInput, { target: { value: '#112233' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { skyColor: '#112233' } });

      fireEvent.click(fogBtn);
      expect(fogBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Midnight' }));
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { fogColor: '#0b1020' } });

      fireEvent.click(screen.getByRole('button', { name: /swap primary and accent/i }));
      expect(onUpdate).toHaveBeenCalledWith({ baseColor: '#000000', accentColor: '#ffffff' });

      // Camera-safe Reset keeps the always-open color picker mounted
      fireEvent.click(screen.getByRole('button', { name: /reset fractal parameters/i }));
      expect(onResetParams).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('color-picker-color-fogColor')).toBeInTheDocument();
    });

    it('renders Julia Set 3D slice parameters and updates param1/2/3', () => {
      const onUpdate = vi.fn();
      render(
        <ParameterPanel
          fractalType={2}
          parameters={FRACTAL_CONFIGS['2']!.parameters}
          enabled={true}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByLabelText('C Depth'), { target: { value: '-0.15' } });
      expect(onUpdate).toHaveBeenCalledWith({ param1: -0.15 });

      fireEvent.change(screen.getByLabelText('C Real'), { target: { value: '-0.4' } });
      expect(onUpdate).toHaveBeenCalledWith({ param2: -0.4 });

      fireEvent.change(screen.getByLabelText('C Imag'), { target: { value: '0.25' } });
      expect(onUpdate).toHaveBeenCalledWith({ param3: 0.25 });
    });

    it('handles mouse, touch, and touchCancel dragging events cleanly', () => {
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();

      render(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          enabled={true}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />,
      );

      const paramSlider = screen.getByLabelText('Power');

      fireEvent.mouseDown(paramSlider, { button: 2 });
      expect(setIsDragging).not.toHaveBeenCalled();

      fireEvent.mouseDown(paramSlider, { button: 0 });
      expect(setIsDragging).toHaveBeenCalledWith(true);
      expect(setDraggingParam).toHaveBeenCalledWith('param1');

      fireEvent.mouseUp(paramSlider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
      expect(setDraggingParam).toHaveBeenCalledWith(null);

      fireEvent.touchStart(paramSlider);
      expect(setIsDragging).toHaveBeenCalledWith(true);

      fireEvent.touchCancel(paramSlider);
      expect(setIsDragging).toHaveBeenCalledWith(false);
      expect(setDraggingParam).toHaveBeenCalledWith(null);
    });

    it('returns null when disabled and dissolves chrome transparently while dragging a slider', () => {
      const onUpdate = vi.fn();
      const params = { param1: 2.0, param2: 0.135, param3: 1.0 };

      const { container, rerender } = render(
        <ParameterPanel
          fractalType={4}
          parameters={params}
          enabled={false}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );
      expect(container.firstChild).toBeNull();

      rerender(
        <ParameterPanel
          fractalType={4}
          parameters={params}
          enabled={true}
          onUpdate={onUpdate}
          isDragging={true}
          draggingParam="param2"
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      const panel = screen.getByTestId('parameters-panel');
      expect(panel.className).toContain('bg-transparent');
      expect(panel.className).toContain('border-transparent');
      expect(screen.getByLabelText('Scale').parentElement?.parentElement?.className).toContain('opacity-0');
      expect(screen.getByLabelText('Min Radius').parentElement?.parentElement?.className).toContain('opacity-100');
    });

    it('sanitizes invalid non-hex color values and preserves active picker during color ghost-drag', () => {
      const { rerender } = render(
        <ParameterPanel
          fractalType={0}
          parameters={{
            param1: 8.0,
            param2: 0,
            param3: 0,
            baseColor: 'not-a-hex',
            accentColor: '#fff',
          }}
          enabled={true}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('tab', { name: 'Color' }));
      const primaryBtn = screen.getByRole('button', { name: 'Primary Tone' });
      const accentBtn = screen.getByRole('button', { name: 'Accent Tone' });
      expect(primaryBtn).toHaveAttribute('title', 'Primary Tone (#6699FF)');
      expect(accentBtn).toHaveAttribute('title', 'Accent Tone (#3366CC)');

      rerender(
        <ParameterPanel
          fractalType={0}
          parameters={{
            param1: 8.0,
            param2: 0,
            param3: 0,
            baseColor: '#6699ff',
            accentColor: '#3366cc',
          }}
          enabled={true}
          onUpdate={vi.fn()}
          isDragging={true}
          draggingParam="color-baseColor"
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      expect(screen.getByTestId('parameters-panel')).toHaveClass('bg-transparent');
      expect(screen.getByRole('group', { name: 'Color targets' })).toHaveClass('opacity-0');
      expect(screen.getByTestId('color-picker-color-baseColor')).toHaveClass('opacity-100');
    });

    it('switches between Form, Color, Light (Key/Fine), and Atmos tabs cleanly and updates RenderConfig', () => {
      const onUpdateRenderConfig = vi.fn();
      render(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          enabled={true}
          onUpdate={vi.fn()}
          onUpdateRenderConfig={onUpdateRenderConfig}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      expect(screen.getByRole('tab', { name: 'Form' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByLabelText('Power')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Color' }));
      expect(screen.getByRole('tab', { name: 'Color' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('color-picker-color-baseColor')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Light' }));
      expect(screen.getByRole('tab', { name: 'Light' })).toHaveAttribute('aria-selected', 'true');
      const keySubBtn = screen.getByRole('button', { name: 'Key' });
      const fineSubBtn = screen.getByRole('button', { name: 'Fine' });
      expect(keySubBtn).toHaveAttribute('aria-pressed', 'true');
      expect(fineSubBtn).toHaveAttribute('aria-pressed', 'false');

      fireEvent.change(screen.getByLabelText('Key Intensity'), { target: { value: '1.25' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { keyIntensity: 1.25 } });
      fireEvent.change(screen.getByLabelText('Fill Intensity'), { target: { value: '0.6' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { fillIntensity: 0.6 } });
      fireEvent.change(screen.getByLabelText('Ambient'), { target: { value: '0.35' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { ambient: 0.35 } });
      fireEvent.change(screen.getByLabelText('Exposure'), { target: { value: '1.8' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ material: { exposure: 1.8 } });

      fireEvent.click(fineSubBtn);
      expect(fineSubBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(keySubBtn);
      expect(keySubBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(fineSubBtn);
      fireEvent.change(screen.getByLabelText('Specular'), { target: { value: '0.75' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { specStrength: 0.75 } });
      fireEvent.change(screen.getByLabelText('Spec Power'), { target: { value: '64' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { specPower: 64 } });
      fireEvent.change(screen.getByLabelText('Rim Light'), { target: { value: '0.4' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { rimStrength: 0.4 } });

      fireEvent.click(screen.getByRole('tab', { name: 'Atmos' }));
      expect(screen.getByRole('tab', { name: 'Atmos' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByRole('button', { name: 'Sky Color' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('switch', { name: /enable ambient occlusion/i }));
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ flags: { aoEnabled: false } });
      fireEvent.change(screen.getByLabelText('AO Strength'), { target: { value: '0.8' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { aoStrength: 0.8 } });
      fireEvent.click(screen.getByRole('switch', { name: /enable distance fog/i }));
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ flags: { fogEnabled: false } });
      fireEvent.change(screen.getByLabelText('Fog Density'), { target: { value: '0.5' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { fogDensity: 0.5 } });
      fireEvent.change(screen.getByLabelText('Fog Start'), { target: { value: '2.5' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { fogStart: 2.5 } });
    });

    it('does not clobber slicerInvert via onUpdateRenderConfig when onResetParams is provided, and preserves slicerInvert in fallback reset', () => {
      const onResetParams = vi.fn();
      const onUpdateRenderConfig = vi.fn();
      const onUpdate = vi.fn();
      const invertedConfig = {
        ...DEFAULT_RENDER_CONFIG,
        lighting: { ...DEFAULT_RENDER_CONFIG.lighting, keyIntensity: 1.9 },
        flags: { ...DEFAULT_RENDER_CONFIG.flags, slicerInvert: true },
      };

      const { rerender } = render(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          renderConfig={invertedConfig}
          enabled={true}
          onUpdate={onUpdate}
          onResetParams={onResetParams}
          onUpdateRenderConfig={onUpdateRenderConfig}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: /reset fractal parameters/i }));
      expect(onResetParams).toHaveBeenCalledTimes(1);
      expect(onUpdateRenderConfig).not.toHaveBeenCalled();

      rerender(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          renderConfig={invertedConfig}
          enabled={true}
          onUpdate={onUpdate}
          onUpdateRenderConfig={onUpdateRenderConfig}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /reset fractal parameters/i }));
      expect(onUpdateRenderConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          flags: expect.objectContaining({ slicerInvert: true }),
        }),
      );
    });

    it('implements WAI-ARIA tablist/tabpanel associations, roving tabIndex, and Arrow/Home/End keyboard switching', () => {
      render(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          enabled={true}
          onUpdate={vi.fn()}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      const formTab = screen.getByRole('tab', { name: 'Form' });
      const colorTab = screen.getByRole('tab', { name: 'Color' });
      const atmosTab = screen.getByRole('tab', { name: 'Atmos' });

      expect(formTab).toHaveAttribute('tabindex', '0');
      expect(colorTab).toHaveAttribute('tabindex', '-1');
      const formPanel = screen.getByRole('tabpanel');
      expect(formTab.getAttribute('aria-controls')).toBe(formPanel.id);
      expect(formPanel.getAttribute('aria-labelledby')).toBe(formTab.id);

      formTab.focus();
      fireEvent.keyDown(formTab, { key: 'ArrowRight' });
      expect(colorTab).toHaveAttribute('aria-selected', 'true');
      expect(colorTab).toHaveAttribute('tabindex', '0');
      expect(document.activeElement).toBe(colorTab);

      fireEvent.keyDown(colorTab, { key: 'End' });
      expect(atmosTab).toHaveAttribute('aria-selected', 'true');
      expect(document.activeElement).toBe(atmosTab);

      fireEvent.keyDown(atmosTab, { key: 'Home' });
      expect(formTab).toHaveAttribute('aria-selected', 'true');
      expect(document.activeElement).toBe(formTab);

      fireEvent.keyDown(formTab, { key: 'ArrowLeft' });
      expect(atmosTab).toHaveAttribute('aria-selected', 'true');
      expect(document.activeElement).toBe(atmosTab);
    });
  });
});
