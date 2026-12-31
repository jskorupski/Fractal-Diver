/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FolioColorPicker } from './FolioColorPicker';

function renderPicker(overrides: Partial<React.ComponentProps<typeof FolioColorPicker>> = {}) {
  const props: React.ComponentProps<typeof FolioColorPicker> = {
    id: 'test-picker',
    label: 'Primary Tone',
    paramKey: 'color-baseColor',
    value: '#ff0000',
    defaultValue: '#d4a373',
    palette: 'surface',
    draggingParam: null,
    setIsDragging: vi.fn(),
    setDraggingParam: vi.fn(),
    onChange: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  return { ...render(<FolioColorPicker {...props} />), props };
}

describe('FolioColorPicker', () => {
  it('renders 2D S×V slider, Hue slider, hex input, and 7 swatches with default first', () => {
    renderPicker();

    const svPad = screen.getByRole('slider', { name: 'Primary Tone saturation and brightness' });
    expect(svPad).toHaveAttribute('aria-valuemin', '0');
    expect(svPad).toHaveAttribute('aria-valuemax', '100');
    expect(svPad).toHaveAttribute('aria-valuenow', '100');

    const hueSlider = screen.getByLabelText('Primary Tone hue') as HTMLInputElement;
    expect(hueSlider.type).toBe('range');
    expect(hueSlider.min).toBe('0');
    expect(hueSlider.max).toBe('360');

    const hexInput = screen.getByLabelText('Primary Tone hex color') as HTMLInputElement;
    expect(hexInput.value).toBe('#FF0000');

    const swatchGroup = screen.getByRole('group', { name: 'Primary Tone presets' });
    const buttons = swatchGroup.querySelectorAll('button');
    expect(buttons).toHaveLength(7);
    expect(buttons[0]).toHaveAttribute('aria-label', 'Default Copper');
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'false');
  });

  it('updates color on pointer drag inside S×V plane and activates ghost-on-drag', () => {
    const { props } = renderPicker({ value: '#ff0000' });
    const svPad = screen.getByRole('slider', { name: 'Primary Tone saturation and brightness' });
    vi.spyOn(svPad, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(svPad, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 50 });
    expect(props.setIsDragging).toHaveBeenCalledWith(true);
    expect(props.setDraggingParam).toHaveBeenCalledWith('color-baseColor');
    expect(props.onChange).toHaveBeenCalledWith('#804040');

    fireEvent.pointerMove(svPad, { pointerId: 1, clientX: 200, clientY: 0 });
    expect(props.onChange).toHaveBeenLastCalledWith('#ff0000');

    fireEvent.pointerUp(svPad, { pointerId: 1 });
    expect(props.setIsDragging).toHaveBeenLastCalledWith(false);
    expect(props.setDraggingParam).toHaveBeenLastCalledWith(null);
  });

  it('ignores non-primary mouse buttons on S×V drag start', () => {
    const { props } = renderPicker();
    const svPad = screen.getByRole('slider', { name: 'Primary Tone saturation and brightness' });
    fireEvent.pointerDown(svPad, { pointerId: 2, pointerType: 'mouse', button: 2, clientX: 50, clientY: 50 });
    expect(props.setIsDragging).not.toHaveBeenCalled();
    expect(props.onChange).not.toHaveBeenCalled();
  });

  it('supports keyboard navigation on S×V pad (arrows, shift-step, Home/End)', () => {
    const { props } = renderPicker({ value: '#ff8080' }); // h=0, s~0.5, v=1
    const svPad = screen.getByRole('slider', { name: 'Primary Tone saturation and brightness' });

    fireEvent.keyDown(svPad, { key: 'ArrowRight' });
    expect(props.onChange).toHaveBeenLastCalledWith('#ff7b7b');

    fireEvent.keyDown(svPad, { key: 'ArrowLeft', shiftKey: true });
    expect(props.onChange).toHaveBeenLastCalledWith('#ff9494');

    fireEvent.keyDown(svPad, { key: 'ArrowDown', shiftKey: true });
    expect(props.onChange).toHaveBeenLastCalledWith('#e68686');

    fireEvent.keyDown(svPad, { key: 'Home' });
    expect(props.onChange).toHaveBeenLastCalledWith('#e6e6e6');

    fireEvent.keyDown(svPad, { key: 'End', shiftKey: true });
    expect(props.onChange).toHaveBeenLastCalledWith('#ffffff');
  });

  it('preserves hue slider position when starting from black #000000 and dragging hue', () => {
    const { props } = renderPicker({
      label: 'Fog Color',
      paramKey: 'color-fogColor',
      value: '#000000',
      defaultValue: '#000000',
      palette: 'atmosphere',
    });

    const hueSlider = screen.getByLabelText('Fog Color hue') as HTMLInputElement;
    const svPad = screen.getByRole('slider', { name: 'Fog Color saturation and brightness' });

    fireEvent.pointerDown(hueSlider, { pointerType: 'mouse', button: 0 });
    expect(props.setIsDragging).toHaveBeenCalledWith(true);
    expect(props.setDraggingParam).toHaveBeenCalledWith('color-fogColor');

    fireEvent.change(hueSlider, { target: { value: '210' } });
    expect(svPad.style.backgroundColor.toLowerCase()).toBe('#0080ff');
    expect(hueSlider.value).toBe('210');

    fireEvent.pointerUp(hueSlider);
    expect(props.setIsDragging).toHaveBeenLastCalledWith(false);
    expect(props.setDraggingParam).toHaveBeenLastCalledWith(null);
  });

  it('accepts live 6-digit hex typing, expands shorthand on Enter, and reverts invalid drafts on blur', () => {
    const { props } = renderPicker({ value: '#6699ff', defaultValue: '#6699ff' });
    const hexInput = screen.getByLabelText('Primary Tone hex color') as HTMLInputElement;

    fireEvent.focus(hexInput);
    fireEvent.change(hexInput, { target: { value: '00aa44' } });
    expect(props.onChange).toHaveBeenLastCalledWith('#00aa44');

    fireEvent.change(hexInput, { target: { value: '#f80' } });
    fireEvent.keyDown(hexInput, { key: 'Enter' });
    expect(props.onChange).toHaveBeenLastCalledWith('#ff8800');
    expect(hexInput.value).toBe('#FF8800');

    fireEvent.focus(hexInput);
    fireEvent.change(hexInput, { target: { value: '#zzzzzz' } });
    fireEvent.blur(hexInput);
    expect(hexInput.value).toBe('#6699FF');
  });

  it('selects curated swatches and closes on Escape or close button', () => {
    const { props } = renderPicker({ value: '#6699ff', defaultValue: '#d4a373' });

    const swatch = screen.getByRole('button', { name: 'Verdigris' });
    fireEvent.click(swatch);
    expect(props.onChange).toHaveBeenCalledWith('#5aa6a0');

    const root = screen.getByTestId('color-picker-color-baseColor');
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close Primary Tone picker' }));
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it('supports always-open mode without onClose and reverts invalid hex drafts on Escape', () => {
    renderPicker({ onClose: undefined, value: '#6699ff', defaultValue: '#6699ff' });

    expect(screen.queryByRole('button', { name: 'Close Primary Tone picker' })).not.toBeInTheDocument();

    const hexInput = screen.getByLabelText('Primary Tone hex color') as HTMLInputElement;
    fireEvent.focus(hexInput);
    fireEvent.change(hexInput, { target: { value: '#zzzzzz' } });
    fireEvent.keyDown(hexInput, { key: 'Escape' });
    expect(hexInput.value).toBe('#6699FF');
  });

  it('dissolves non-active picker chrome during active color drag and cleans up on unmount', () => {
    const setIsDragging = vi.fn();
    const setDraggingParam = vi.fn();
    const { unmount } = renderPicker({
      paramKey: 'color-baseColor',
      draggingParam: 'color-baseColor',
      setIsDragging,
      setDraggingParam,
    });

    expect(screen.getByTestId('color-picker-color-baseColor')).toHaveClass('fd-ghost-bg');
    unmount();
    expect(setIsDragging).toHaveBeenCalledWith(false);
    expect(setDraggingParam).toHaveBeenCalledWith(null);
  });

  it('invalidates cached SV rect on ancestor .fd-panel-scroll scroll during drag', () => {
    const rectSpy = vi.fn()
      .mockReturnValueOnce({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
      .mockReturnValueOnce({ left: 0, top: 50, width: 200, height: 100, right: 200, bottom: 150, x: 0, y: 50, toJSON: () => ({}) });

    const { getByRole, container } = render(
      <div className="fd-panel-scroll">
        <FolioColorPicker
          id="scroll-picker"
          label="Primary Tone"
          paramKey="color-baseColor"
          value="#ff0000"
          defaultValue="#d4a373"
          draggingParam="color-baseColor"
          setIsDragging={vi.fn()}
          setDraggingParam={vi.fn()}
          onChange={vi.fn()}
        />
      </div>,
    );
    const svPad = getByRole('slider', { name: 'Primary Tone saturation and brightness' });
    svPad.getBoundingClientRect = rectSpy;

    fireEvent.pointerDown(svPad, { pointerId: 7, pointerType: 'mouse', button: 0, clientX: 100, clientY: 50 });
    expect(rectSpy).toHaveBeenCalledTimes(1);

    fireEvent.pointerMove(svPad, { pointerId: 7, clientX: 150, clientY: 50 });
    expect(rectSpy).toHaveBeenCalledTimes(1);

    // Scroll ancestor invalidates svRectRef so next pointerMove re-measures
    fireEvent.scroll(container.querySelector('.fd-panel-scroll')!);
    fireEvent.pointerMove(svPad, { pointerId: 7, clientX: 150, clientY: 100 });
    expect(rectSpy).toHaveBeenCalledTimes(2);
  });

  it('syncs external value changes, cancels drag when draggingParam clears, ignores foreign pointerId/zero-rect/right-click hue, and handles ArrowUp/Shift+Home/End', () => {
    const onChange = vi.fn();
    const { rerender } = renderPicker({
      value: '#ff0000',
      draggingParam: 'color-baseColor',
      onChange,
    });
    const svPad = screen.getByRole('slider', { name: 'Primary Tone saturation and brightness' });
    const hexInput = screen.getByLabelText('Primary Tone hex color') as HTMLInputElement;
    const hueSlider = screen.getByLabelText('Primary Tone hue') as HTMLInputElement;

    // External value update syncs hex draft
    rerender(
      <FolioColorPicker
        id="test-picker"
        label="Primary Tone"
        paramKey="color-baseColor"
        value="#00ff88"
        defaultValue="#d4a373"
        draggingParam="color-baseColor"
        setIsDragging={vi.fn()}
        setDraggingParam={vi.fn()}
        onChange={onChange}
      />,
    );
    expect(hexInput.value).toBe('#00FF88');

    // External drag cancel resets internal drag state
    rerender(
      <FolioColorPicker
        id="test-picker"
        label="Primary Tone"
        paramKey="color-baseColor"
        value="#00ff88"
        defaultValue="#d4a373"
        draggingParam={null}
        setIsDragging={vi.fn()}
        setDraggingParam={vi.fn()}
        onChange={onChange}
      />,
    );

    // Zero-size SV rect ignores pointerdown emit safely
    vi.spyOn(svPad, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    onChange.mockClear();
    fireEvent.pointerDown(svPad, { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 });
    expect(onChange).not.toHaveBeenCalled();

    // Foreign pointerId ignored during SV move
    fireEvent.pointerMove(svPad, { pointerId: 99, clientX: 50, clientY: 50 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(svPad, { pointerId: 3 });

    // Right-click on hue slider ignored
    const setIsDragging = vi.fn();
    rerender(
      <FolioColorPicker
        id="test-picker"
        label="Primary Tone"
        paramKey="color-baseColor"
        value="#804040"
        defaultValue="#d4a373"
        draggingParam={null}
        setIsDragging={setIsDragging}
        setDraggingParam={vi.fn()}
        onChange={onChange}
      />,
    );
    fireEvent.pointerDown(hueSlider, { pointerType: 'mouse', button: 2 });
    expect(setIsDragging).not.toHaveBeenCalled();

    // ArrowUp, Shift+Home, End (no shift) on SV pad
    fireEvent.keyDown(svPad, { key: 'ArrowUp' });
    fireEvent.keyDown(svPad, { key: 'Home', shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith('#000000');
    fireEvent.keyDown(svPad, { key: 'End', shiftKey: false });
    expect(onChange).toHaveBeenCalled();
    fireEvent.keyDown(svPad, { key: 'Enter' });
  });
});
