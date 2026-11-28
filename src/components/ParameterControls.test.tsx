/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ParameterToggle, ParameterPanel } from './ParameterControls';
import { FRACTAL_CONFIGS, FRACTAL_PARAM_SPECS } from '../constants/fractals';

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

    it('renders color pickers, supports palette swap, and supports camera-safe Reset Params', () => {
      const onUpdate = vi.fn();
      const onResetParams = vi.fn();
      const params = {
        param1: 12.0,
        param2: 0.5,
        param3: 0.2,
        baseColor: '#ffffff',
        accentColor: '#000000',
      };

      const { container } = render(
        <ParameterPanel
          fractalType={0}
          parameters={params}
          enabled={true}
          onUpdate={onUpdate}
          onResetParams={onResetParams}
          isDragging={false}
          draggingParam={null}
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
        />,
      );

      const colorInputs = container.querySelectorAll('input[type="color"]');
      expect(colorInputs.length).toBe(2);

      fireEvent.change(colorInputs[0]!, { target: { value: '#ff0000' } });
      expect(onUpdate).toHaveBeenCalledWith({ baseColor: '#ff0000' });

      fireEvent.click(screen.getByRole('button', { name: /swap primary and accent/i }));
      expect(onUpdate).toHaveBeenCalledWith({ baseColor: '#000000', accentColor: '#ffffff' });

      fireEvent.click(screen.getByRole('button', { name: /reset fractal parameters/i }));
      expect(onResetParams).toHaveBeenCalledTimes(1);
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

    it('sanitizes invalid non-hex color values to safe fallback #rrggbb values', () => {
      const { container } = render(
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

      const colorInputs = container.querySelectorAll('input[type="color"]');
      expect((colorInputs[0] as HTMLInputElement).value).toBe('#6699ff');
      expect((colorInputs[1] as HTMLInputElement).value).toBe('#3366cc');
    });

    it('switches between Form, Light, and Atmosphere tabs and updates RenderConfig cleanly', () => {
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

      fireEvent.click(screen.getByRole('tab', { name: 'Light' }));
      expect(screen.getByRole('tab', { name: 'Light' })).toHaveAttribute('aria-selected', 'true');
      fireEvent.change(screen.getByLabelText('Key Intensity'), { target: { value: '1.25' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ lighting: { keyIntensity: 1.25 } });
      fireEvent.change(screen.getByLabelText('Exposure'), { target: { value: '1.8' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ material: { exposure: 1.8 } });

      fireEvent.click(screen.getByRole('tab', { name: 'Atmosphere' }));
      fireEvent.click(screen.getByRole('switch', { name: /enable ambient occlusion/i }));
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ flags: { aoEnabled: false } });
      fireEvent.change(screen.getByLabelText('Fog Density'), { target: { value: '0.5' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { fogDensity: 0.5 } });
      fireEvent.change(screen.getByLabelText('Sky Color'), { target: { value: '#112233' } });
      expect(onUpdateRenderConfig).toHaveBeenCalledWith({ atmosphere: { skyColor: '#112233' } });
    });
  });
});
