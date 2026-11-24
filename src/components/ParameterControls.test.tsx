import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ParameterToggle, ParameterPanel } from './ParameterControls';
import { FRACTAL_CONFIGS, FRACTAL_PARAM_SPECS } from '../constants/fractals';

describe('ParameterControls', () => {
  describe('ParameterToggle', () => {
    it('renders and calls onToggle', () => {
      const onToggle = vi.fn();
      render(<ParameterToggle enabled={false} onToggle={onToggle} />);
      const button = screen.getByRole('button', { name: /settings/i });
      expect(button).toBeInTheDocument();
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

        expect(screen.getByText('Fractal Parameters')).toBeInTheDocument();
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

    it('renders color pickers correctly', () => {
      const onUpdate = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();
      const params = { param1: 8.0, param2: 0.0, param3: 0.0, baseColor: '#ffffff', accentColor: '#000000' };

      const { container } = render(
        <ParameterPanel
          fractalType={0}
          parameters={params}
          enabled={true}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />,
      );

      const colorInputs = container.querySelectorAll('input[type="color"]');
      expect(colorInputs.length).toBe(2);

      fireEvent.change(colorInputs[0]!, { target: { value: '#ff0000' } });
      expect(onUpdate).toHaveBeenCalledWith({ baseColor: '#ff0000' });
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
      const onUpdate = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();

      render(
        <ParameterPanel
          fractalType={0}
          parameters={FRACTAL_CONFIGS['0']!.parameters}
          enabled={true}
          onUpdate={onUpdate}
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

    it('returns null when disabled and handles Mandelbox parameters and drag-dimming', () => {
      const onUpdate = vi.fn();
      const setIsDragging = vi.fn();
      const setDraggingParam = vi.fn();
      const params = { param1: 2.0, param2: 0.135, param3: 1.0 };

      const { container, rerender } = render(
        <ParameterPanel
          fractalType={4}
          parameters={params}
          enabled={false}
          onUpdate={onUpdate}
          isDragging={false}
          draggingParam={null}
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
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
          setIsDragging={setIsDragging}
          setDraggingParam={setDraggingParam}
        />,
      );

      const panel = screen.getByTestId('parameters-panel');
      expect(panel.className).toContain('bg-transparent');
      expect(panel.className).toContain('border-transparent');
      expect(screen.getByLabelText('Scale').parentElement?.parentElement?.className).toContain('opacity-0');
      expect(screen.getByLabelText('Min Radius').parentElement?.parentElement?.className).toContain('opacity-100');

      const minRadiusSlider = screen.getByLabelText('Min Radius');
      const fixedRadiusSlider = screen.getByLabelText('Fixed Radius');

      fireEvent.mouseDown(minRadiusSlider, { button: 0 });
      expect(setDraggingParam).toHaveBeenCalledWith('param2');
      fireEvent.mouseUp(minRadiusSlider);
      expect(setDraggingParam).toHaveBeenCalledWith(null);
      fireEvent.touchStart(minRadiusSlider);
      fireEvent.touchEnd(minRadiusSlider);

      fireEvent.mouseDown(fixedRadiusSlider, { button: 0 });
      expect(setDraggingParam).toHaveBeenCalledWith('param3');
      fireEvent.mouseUp(fixedRadiusSlider);
      fireEvent.touchStart(fixedRadiusSlider);
      fireEvent.touchEnd(fixedRadiusSlider);

      const colorInputs = container.querySelectorAll('input[type="color"]');
      fireEvent.change(colorInputs[1]!, { target: { value: '#00ff00' } });
      expect(onUpdate).toHaveBeenCalledWith({ accentColor: '#00ff00' });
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
  });
});
