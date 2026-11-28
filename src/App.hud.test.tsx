import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import App from './App';
import FractalCanvas from './components/FractalCanvas';
import { decodeViewHash, encodeViewHash } from './utils/viewHistory';

vi.mock('./components/FractalCanvas', () => ({
  default: vi.fn((props: any) => (
    <div
      data-testid="fractal-canvas"
      onTouchStart={props.onTouchStart}
      onTouchMove={props.onTouchMove}
      onTouchEnd={props.onTouchEnd}
      onMouseDown={props.onMouseDown}
      onMouseMove={props.onMouseMove}
      onMouseUp={props.onMouseUp}
      onMouseLeave={props.onMouseLeave}
      onDoubleClick={props.onDoubleClick}
    />
  )),
}));

function mockCanvasBounds() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () =>
      ({
        left: 0,
        top: 0,
        width: 1280,
        height: 720,
        right: 1280,
        bottom: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );
}

describe('App Studio HUD & Navigation', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('guards open-listbox Backspace, supports Alt+ArrowLeft step-back, tracks Inside badge, and persists per-fractal slicer with drag dimming', async () => {
    mockCanvasBounds();
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    // Switch to Menger -> push view history -> open combobox listbox -> Backspace must NOT step back
    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Menger Sponge/i }));
    });
    expect(bridge.getState().fractalType).toBe(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Backspace' });
    });
    expect(bridge.getState().fractalType).toBe(1);

    // Close listbox and press Alt+ArrowLeft -> steps back to Mandelbulb (fractal 0)
    await act(async () => {
      fireEvent.keyDown(document.querySelector('[role="listbox"]')!, { key: 'Escape' });
    });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    });
    expect(bridge.getState().fractalType).toBe(0);

    // Move inside Mandelbulb hollow cavity via drag + verify setView clears Inside caption
    await act(async () => {
      bridge.setView({ position: [0, 0, -0.5], focusDist: 1.0 });
    });
    const canvas = screen.getByTestId('fractal-canvas');
    await act(async () => {
      fireEvent.mouseDown(canvas, { button: 0, clientX: 640, clientY: 360 });
      fireEvent.mouseMove(canvas, { clientX: 660, clientY: 360, buttons: 1 });
      fireEvent.mouseUp(canvas);
    });
    expect(screen.getByRole('banner').textContent).toContain('Inside');

    await act(async () => {
      bridge.setView({ position: [0, 0, -5], focusDist: 5 });
    });
    expect(screen.getByRole('banner').textContent).not.toContain('Inside');

    // SlicerPanel slider drag dimming + window blur drag cleanup + per-fractal slicer persistence
    fireEvent.click(screen.getByTestId('slicer-toggle'));
    const slicerPanel = screen.getByTestId('slicer-panel');
    const offsetSlider = screen.getByRole('slider', { name: /offset/i });
    fireEvent.mouseDown(offsetSlider);
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-0');
    expect(slicerPanel.className).toContain('bg-transparent');
    expect(slicerPanel.className).toContain('border-transparent');
    fireEvent(window, new Event('blur'));
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-100');
    expect(slicerPanel.className).not.toContain('bg-transparent');

    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Menger Sponge/i }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /^Mandelbulb$/i }));
    });
    expect(bridge.getState().view?.slicer.enabled).toBe(true);
    expect(screen.getByTestId('slicer-toggle')).toHaveAttribute(
      'aria-label',
      'Cross-Section Slicer (active)',
    );
    expect(screen.queryByTestId('slicer-panel')).not.toBeInTheDocument();
  });

  it('supports compact Surface/Fit controls and -, [, 0 shortcuts while ignoring focused slider keys', async () => {
    mockCanvasBounds();
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    const halfAngle = 0.35;
    await act(async () => {
      bridge.setView({
        fractalType: 0,
        position: [1.5, 0.25, -0.35],
        focusDist: 0.2,
        rotation: [0, Math.sin(halfAngle), 0, Math.cos(halfAngle)],
      });
    });
    const ovBtn = screen.getByRole('button', { name: 'Fit view' });
    const oneBtn = screen.getByRole('button', { name: 'Zoom out one level' });
    expect(ovBtn).toHaveAttribute('data-testid', 'surface-overview-btn');
    expect(oneBtn).toHaveAttribute('data-testid', 'surface-one-btn');
    expect(oneBtn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(ovBtn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(oneBtn).not.toBeDisabled();
    expect(ovBtn).not.toBeDisabled();

    await act(async () => {
      fireEvent.keyDown(window, { key: '-' });
    });
    expect(bridge.getState().view!.focusDist).toBeGreaterThan(0.2);
    expect(screen.getByTestId('anchor-reticle').style.transform).toContain('scale(1.85)');

    await act(async () => {
      fireEvent.click(ovBtn);
    });
    const afterOv = bridge.getState().view!;
    expect(afterOv.focusDist).toBeCloseTo(5.0 / 1.2, 4);
    expect(afterOv.offset[0]).toBeCloseTo(0, 4);
    expect(afterOv.offset[1]).toBeCloseTo(0, 4);
    expect(afterOv.offset[2]).toBeCloseTo(0, 4);
    expect(screen.getByTestId('surface-overview-btn')).toBeDisabled();

    await act(async () => {
      fireEvent.keyDown(window, { key: '[' });
    });
    expect(bridge.getState().view!.focusDist).toBeGreaterThan(afterOv.focusDist);

    await act(async () => {
      fireEvent.click(screen.getByTestId('sculpt-toggle'));
    });
    const powerSlider = screen.getByRole('slider', { name: /Power/i });
    await act(async () => {
      fireEvent.keyDown(powerSlider, { key: '0' });
    });
    expect(bridge.getState().view!.focusDist).toBeCloseTo(afterOv.focusDist * 2, 3);
    await act(async () => {
      fireEvent.keyDown(window, { key: '0' });
    });
    expect(bridge.getState().view!.focusDist).toBeCloseTo(5.0 / 1.2, 4);
  });

  it('supports Fly mode 360° look, thrusters, View Peel, Escape precedence, and pure-camera Apollonian Fit', async () => {
    mockCanvasBounds();
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    const canvas = screen.getByTestId('fractal-canvas');

    const flyModeBtn = screen.getByTestId('fly-mode-btn');
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('zoom-in-btn')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(flyModeBtn);
    });
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(flyModeBtn.className).toContain('fd-rail-cta');
    expect(screen.getByRole('banner').textContent).toContain('Fly');

    const flyBtn = screen.getByTestId('fly-forward-btn');
    const flyBackBtn = screen.getByTestId('fly-back-btn');

    const lookPosBefore = [...bridge.getState().view!.position];
    await act(async () => {
      fireEvent.mouseDown(canvas, { button: 0, clientX: 640, clientY: 360 });
      fireEvent.mouseMove(canvas, { buttons: 1, clientX: 740, clientY: 420 });
      fireEvent.mouseUp(canvas);
    });
    expect(bridge.getState().view!.position[0]).toBeCloseTo(lookPosBefore[0], 5);
    expect(bridge.getState().view!.position[2]).toBeCloseTo(lookPosBefore[2], 5);
    const [rx, ry, rz, rw] = bridge.getState().view!.rotation;
    const lookFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(rx, ry, rz, rw));
    expect(lookFwd.x).toBeLessThan(-0.02);
    expect(lookFwd.y).toBeGreaterThan(0.01);

    await act(async () => {
      bridge.resetView(0);
    });

    const initZ = bridge.getState().view!.position[2];
    await act(async () => {
      fireEvent.click(flyBtn);
    });
    const afterFwdZ = bridge.getState().view!.position[2];
    expect(afterFwdZ).toBeGreaterThan(initZ);
    expect(bridge.getState().view!.slicer.enabled).toBe(false);

    await act(async () => {
      fireEvent.click(flyBackBtn);
    });
    expect(bridge.getState().view!.position[2]).toBeLessThan(afterFwdZ);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Backspace' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(initZ, 5);

    // View Peel axis=3 stays active during Fly forward; Escape closes popover before exiting Fly mode
    await act(async () => {
      fireEvent.click(screen.getByTestId('slicer-toggle'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'View' }));
    });
    expect(bridge.getState().view!.slicer.axis).toBe(3);
    expect(screen.getByRole('banner').textContent).toContain('Peel');

    const peelZ = bridge.getState().view!.position[2];
    await act(async () => {
      fireEvent.click(flyBtn);
    });
    expect(bridge.getState().view!.position[2]).toBeGreaterThan(peelZ);
    expect(bridge.getState().view!.slicer.enabled).toBe(true);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByTestId('slicer-panel')).not.toBeInTheDocument();
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'true');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'false');

    // Apollonian Lattice + pure-camera Fit
    await act(async () => {
      bridge.resetView(5);
      bridge.setView({ position: [0.35, -0.25, 0.45], focusDist: 0.4, slicer: { enabled: false } });
    });
    expect(screen.getByRole('banner').textContent).toContain('Lattice');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'f' });
    });
    expect(bridge.getState().view!.slicer.enabled).toBe(false);
    expect(bridge.getState().view!.focusDist).toBeCloseTo(5.0 / 1.5, 4);
  });

  it('handles WASD/Arrow fly & strafe, Q/E barrel roll, rapid chorded W+Q, and input/combobox hotkey guards', async () => {
    mockCanvasBounds();
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    const startX = bridge.getState().view!.position[0];
    const startZ = bridge.getState().view!.position[2];
    await act(async () => {
      fireEvent.keyDown(window, { key: 'd' });
    });
    expect(bridge.getState().view!.position[0]).toBeGreaterThan(startX);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'a', repeat: true });
    });
    expect(bridge.getState().view!.position[0]).toBeCloseTo(startX, 5);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(window, { key: 'ArrowUp', repeat: true });
    });
    const afterUpZ = bridge.getState().view!.position[2];
    expect(afterUpZ).toBeGreaterThan(startZ);
    await act(async () => {
      fireEvent.keyDown(window, { key: 's', repeat: true });
      fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true });
    });
    const beforeGuardsZ = bridge.getState().view!.position[2];

    // Focused combobox & open listbox ignore navigation hotkeys
    const combo = screen.getByRole('combobox');
    await act(async () => {
      fireEvent.keyDown(combo, { key: 'w' });
      fireEvent.keyDown(combo, { key: 'ArrowUp' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(beforeGuardsZ, 6);
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(document.querySelector('[role="listbox"]')!, { key: 'Escape' });
    });

    // Focused range slider ignores hotkeys
    await act(async () => {
      fireEvent.click(screen.getByTestId('sculpt-toggle'));
    });
    const powerSlider = screen.getByRole('slider', { name: /Power/i });
    await act(async () => {
      fireEvent.keyDown(powerSlider, { key: 's' });
      fireEvent.keyDown(powerSlider, { key: 'q' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(beforeGuardsZ, 6);

    // Q / E roll and rapid chorded W + Q
    await act(async () => {
      bridge.resetView(0);
    });
    const rollStartPos = [...bridge.getState().view!.position];
    const rollStartRot = [...bridge.getState().view!.rotation];
    await act(async () => {
      fireEvent.keyDown(window, { key: 'q' });
    });
    expect(bridge.getState().view!.position).toEqual(rollStartPos);
    expect(bridge.getState().view!.rotation[2]).toBeGreaterThan(rollStartRot[2]);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'e', repeat: true });
    });
    expect(bridge.getState().view!.rotation[2]).toBeCloseTo(rollStartRot[2], 5);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(window, { key: 'q' });
    });
    expect(bridge.getState().view!.position[2]).toBeGreaterThan(rollStartPos[2]);
    expect(bridge.getState().view!.rotation[2]).toBeGreaterThan(rollStartRot[2]);
  });

  it('guards wheel scrolling over overlays/HelpDialog, cleans slider drag on visibilitychange, and shows dismissible wallpaper alert', async () => {
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    fireEvent.click(screen.getByTestId('sculpt-toggle'));
    const paramsPanel = screen.getByTestId('parameters-panel');
    const zoomBeforePanelWheel = bridge.getState().view!.zoom;
    fireEvent.wheel(paramsPanel, { deltaY: -400 });
    fireEvent.wheel(screen.getByTestId('camera-rail'), { deltaY: -400 });
    expect(bridge.getState().view!.zoom).toBeCloseTo(zoomBeforePanelWheel, 8);

    await act(async () => {
      fireEvent.keyDown(window, { key: '?' });
    });
    expect((screen.getByTestId('help-dialog') as HTMLDialogElement).open).toBe(true);
    fireEvent.wheel(screen.getByTestId('app-container'), { deltaY: -400 });
    expect(bridge.getState().view!.zoom).toBeCloseTo(zoomBeforePanelWheel, 8);
    await act(async () => {
      fireEvent.keyDown(window, { key: '?', repeat: true });
    });
    expect((screen.getByTestId('help-dialog') as HTMLDialogElement).open).toBe(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: '?' });
    });
    expect((screen.getByTestId('help-dialog') as HTMLDialogElement).open).toBe(false);

    // Slider drag cleans up when document becomes hidden
    const powerSlider = screen.getByLabelText(/Power/i);
    fireEvent.mouseDown(powerSlider, { button: 0 });
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-0');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-100');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    // Wallpaper capture error alert
    const screenshotUtils = await import('./utils/screenshot');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(screenshotUtils, 'takeWallpaperScreenshot').mockRejectedValueOnce(new Error('WebGPU lost'));
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Save Native-Resolution Wallpaper/i));
    });
    const alertEl = screen.getByTestId('capture-error-alert');
    expect(alertEl).toHaveAttribute('role', 'alert');
    expect(alertEl.textContent).toContain('Wallpaper export failed');
    fireEvent.click(screen.getByRole('button', { name: /Dismiss wallpaper error/i }));
    expect(screen.queryByTestId('capture-error-alert')).toBeNull();
    errSpy.mockRestore();
  });

  it('wires Light/Atmosphere tabs and Slicer invert switch into view RenderConfig and V2 URL hash', async () => {
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    fireEvent.click(screen.getByTestId('sculpt-toggle'));
    fireEvent.click(screen.getByRole('tab', { name: 'Light' }));
    fireEvent.change(screen.getByLabelText('Key Intensity'), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Atmosphere' }));
    fireEvent.click(screen.getByRole('switch', { name: /enable ambient occlusion/i }));

    fireEvent.click(screen.getByTestId('slicer-toggle'));
    fireEvent.click(screen.getByTestId('slicer-invert-switch'));

    const state = bridge.getState();
    expect(state.renderConfig?.lighting.keyIntensity).toBe(1.5);
    expect(state.renderConfig?.flags.aoEnabled).toBe(false);
    expect(state.renderConfig?.flags.slicerInvert).toBe(true);

    const mockedCanvas = FractalCanvas as unknown as ReturnType<typeof vi.fn>;
    const lastCanvasProps = mockedCanvas.mock.calls[mockedCanvas.mock.calls.length - 1][0];
    expect(lastCanvasProps.renderConfig?.lighting.keyIntensity).toBe(1.5);
    expect(lastCanvasProps.renderConfig?.flags.aoEnabled).toBe(false);
    expect(lastCanvasProps.renderConfig?.flags.slicerInvert).toBe(true);

    const hash = encodeViewHash(state.fractalType, {
      ...state.view!,
      renderConfig: state.renderConfig ?? undefined,
    });
    expect(hash).toContain('#v=');
    const decoded = decodeViewHash(hash);
    expect(decoded?.renderConfig?.lighting.keyIntensity).toBe(1.5);
    expect(decoded?.renderConfig?.flags.aoEnabled).toBe(false);
    expect(decoded?.renderConfig?.flags.slicerInvert).toBe(true);
  });

  it('shows Folio RefiningStatusChip after 250ms grace delay for slow settles, tracks monotonic progress, and hides immediately on lock or drag', async () => {
    vi.useFakeTimers();
    try {
      const mockedCanvas = FractalCanvas as unknown as ReturnType<typeof vi.fn>;
      render(<App />);

      const getLatestCanvasProps = () =>
        mockedCanvas.mock.calls[mockedCanvas.mock.calls.length - 1][0];

      // Mark WebGPU tier ready & emit initial non-moving interactive frame
      await act(async () => {
        getLatestCanvasProps().onTierDetected({
          id: 'mobile-high',
          label: 'Mobile High',
          interactiveTargetMs: 33.3,
          sliceBudgetMs: 24,
          maxTileCount: 32,
          defaultSettledSamples: 10,
          allowInteractiveF32Fallback: true,
        });
      });

      // Fast settle (< 250 ms): must never flash the chip
      await act(async () => {
        const p = getLatestCanvasProps();
        p.onFrameTime(0.016, false, { mode: 'interactive', isMoving: false });
        vi.advanceTimersByTime(120);
        p.settleTimeRef.current = 1.0;
        p.onFrameTime(0.02, false, {
          mode: 'settled-slice',
          completedAccumulation: true,
          tileIndex: 0,
          tileCount: 1,
          sampleIndex: 0,
          targetSamples: 1,
        });
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      // Invalidate via Slicer toggle click to start a fresh slow settle
      await act(async () => {
        fireEvent.click(screen.getByTestId('slicer-toggle'));
      });
      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 0;
        p.onFrameTime(0.016, false, { mode: 'interactive', isMoving: false });
      });

      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      // After 250ms grace delay during slow Slice 0, chip mounts in indeterminate state
      await act(async () => {
        vi.advanceTimersByTime(250);
      });
      const chip = screen.getByTestId('refining-status-chip');
      const progressEl = screen.getByRole('progressbar', {
        name: /refining high-resolution fractal/i,
      }) as HTMLProgressElement;
      const pctEl = chip.querySelector('.fd-refining-pct') as HTMLElement;
      expect(progressEl.hasAttribute('value')).toBe(false);
      expect(pctEl.classList.contains('hidden')).toBe(true);

      // Emit monotonic settled slices (25% -> 62% -> 50% ignored -> stays 62%)
      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 0.25;
        p.onFrameTime(0.022, false, {
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 1,
          tileCount: 8,
          sampleIndex: 0,
          targetSamples: 4,
        });
      });
      expect(progressEl.value).toBe(25);
      expect(pctEl.textContent).toBe('25%');

      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 0.62;
        p.onFrameTime(0.022, false, {
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 3,
          tileCount: 8,
          sampleIndex: 2,
          targetSamples: 4,
        });
      });
      expect(progressEl.value).toBe(62);
      expect(pctEl.textContent).toBe('62%');

      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 0.5;
        p.onFrameTime(0.022, false, {
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 4,
          tileCount: 8,
          sampleIndex: 2,
          targetSamples: 4,
        });
      });
      expect(progressEl.value).toBe(62);
      expect(pctEl.textContent).toBe('62%');

      // Completion immediately unmounts the chip
      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 1.0;
        p.onFrameTime(0.022, false, {
          mode: 'settled-slice',
          completedAccumulation: true,
          tileIndex: 7,
          tileCount: 8,
          sampleIndex: 3,
          targetSamples: 4,
        });
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      // Re-arm via onAccumulationInvalidated and confirm immediate unmount when user initiates canvas drag
      await act(async () => {
        getLatestCanvasProps().onAccumulationInvalidated();
      });
      await act(async () => {
        const p = getLatestCanvasProps();
        p.settleTimeRef.current = 0.1;
        p.onFrameTime(0.022, false, {
          mode: 'settled-slice',
          completedAccumulation: false,
          tileIndex: 0,
          tileCount: 8,
          sampleIndex: 0,
          targetSamples: 4,
        });
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByTestId('refining-status-chip')).toBeInTheDocument();

      await act(async () => {
        fireEvent.mouseDown(screen.getByTestId('fractal-canvas'), {
          button: 0,
          clientX: 400,
          clientY: 300,
        });
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      await act(async () => {
        fireEvent.mouseUp(screen.getByTestId('fractal-canvas'));
      });

      // Smoothing tail (isMoving: true) suppresses chip even past 250ms; idle frame arms it
      await act(async () => {
        getLatestCanvasProps().onAccumulationInvalidated();
      });
      await act(async () => {
        const p = getLatestCanvasProps();
        p.onFrameTime(0.016, true, { mode: 'interactive', isMoving: true });
        vi.advanceTimersByTime(300);
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      await act(async () => {
        const p = getLatestCanvasProps();
        p.onFrameTime(0.016, false, { mode: 'interactive', isMoving: false });
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByTestId('refining-status-chip')).toBeInTheDocument();

      // World gallery overlay temporarily hides chip, then restores it cleanly on close
      await act(async () => {
        fireEvent.click(screen.getByRole('combobox'));
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();

      await act(async () => {
        fireEvent.keyDown(document.querySelector('[role="listbox"]')!, { key: 'Escape' });
      });
      expect(screen.getByTestId('refining-status-chip')).toBeInTheDocument();

      // Hidden tab immediately clears eligibility and unmounts chip
      await act(async () => {
        Object.defineProperty(document, 'visibilityState', {
          value: 'hidden',
          configurable: true,
        });
        fireEvent(document, new Event('visibilitychange'));
      });
      expect(screen.queryByTestId('refining-status-chip')).toBeNull();
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        configurable: true,
      });
      vi.useRealTimers();
    }
  });
});
