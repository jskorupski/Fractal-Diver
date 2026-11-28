import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import App from './App';
import FractalCanvas from './components/FractalCanvas';
import { encodeViewHash } from './utils/viewHistory';
import { PWA_RELOAD_VIEW_STORAGE_KEY } from './utils/pwa';

// Mock FractalCanvas because it uses WebGL/WebGPU which is not available in jsdom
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
  ))
}));

const mockFractalCanvas = FractalCanvas as any;

describe('App Component', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });
  it('renders the application title', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: /Fractal Diver/i })).toBeInTheDocument();
  });

  it('renders the fractal selection dropdown', () => {
    render(<App />);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('renders the parameters toggle button', () => {
    render(<App />);
    expect(screen.getByTestId('sculpt-toggle')).toBeInTheDocument();
  });

  it('toggles the parameters panel', () => {
    render(<App />);
    const toggleButton = screen.getByTestId('sculpt-toggle');
    
    fireEvent.click(toggleButton);
    expect(screen.getByTestId('parameters-panel')).toBeInTheDocument();
  });

  it('resets the view when the reset button is clicked from the overflow menu', () => {
    render(<App />);
    fireEvent.click(screen.getByTestId('more-menu-button'));
    const resetButton = screen.getByRole('button', { name: /reset view/i });
    
    fireEvent.click(resetButton);
    expect(screen.queryByTestId('overflow-menu')).not.toBeInTheDocument();
  });

  it('toggles the slicer when the slicer toggle is clicked', () => {
    render(<App />);
    const slicerToggle = screen.getByTestId('slicer-toggle');
    
    fireEvent.click(slicerToggle);
    const panel = screen.getByTestId('slicer-panel');
    expect(panel).toBeInTheDocument();
    expect(panel.textContent).toContain('Cross-Section');
  });

  it('supports unified world/panel/clean-view hotkeys (1-6, X, P, H, Shift+R, Escape)', async () => {
    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    await act(async () => {
      fireEvent.keyDown(window, { key: '3' });
    });
    expect(bridge.getState().fractalType).toBe(2);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'x' });
    });
    expect(screen.getByTestId('slicer-panel')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'p' });
    });
    expect(screen.queryByTestId('slicer-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('parameters-panel')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'h' });
    });
    expect(screen.getByTestId('restore-ui-btn')).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByTestId('restore-ui-btn')).not.toBeInTheDocument();
  });

  it('changes the fractal when a new one is selected', async () => {
    render(<App />);
    const selectTrigger = screen.getByRole('combobox');
    
    // Click the trigger to open the gallery
    await act(async () => {
      fireEvent.click(selectTrigger);
    });
    
    // Find and click "Menger Sponge" (fractal type 1)
    const mengerSpongeOption = screen.getByRole('option', { name: /Menger Sponge/i });
    await act(async () => {
      fireEvent.click(mengerSpongeOption);
    });
    
    // Check if the trigger now shows "Menger Sponge"
    expect(selectTrigger.textContent).toContain('Menger Sponge');
  });

  it('updates parameters when a slider is moved', () => {
    render(<App />);
    // Open sculpt panel
    fireEvent.click(screen.getByTestId('sculpt-toggle'));
    
    // Find the param1 slider (Power for Mandelbulb)
    const paramSlider = screen.getByLabelText(/Power/i);
    
    // Change the slider value
    fireEvent.change(paramSlider, { target: { value: '10' } });
    
    // Check if the value is updated in the UI
    expect(paramSlider).toHaveValue('10');
  });

  it('updates opacity when a parameter or canvas interaction is active', () => {
    render(<App />);
    // Open sculpt panel
    fireEvent.click(screen.getByTestId('sculpt-toggle'));

    const paramSlider = screen.getByLabelText(/Power/i);
    const settingsPanel = screen.getByTestId('parameters-panel');
    const mainControls = screen.getByTestId('main-controls-group');
    const topRight = screen.getByTestId('top-right-controls');
    const scaleReadout = screen.getByTestId('scale-readout');

    // Start dragging slider: chrome dissolves transparently, main controls/readout/top-right fade to 0
    fireEvent.mouseDown(paramSlider);
    expect(settingsPanel).toHaveClass('opacity-100');
    expect(settingsPanel).toHaveClass('bg-transparent');
    expect(settingsPanel).toHaveClass('border-transparent');
    expect(mainControls).toHaveClass('opacity-0');
    expect(topRight).toHaveClass('opacity-0');
    expect(scaleReadout).toHaveClass('opacity-0');

    // Stop dragging slider
    fireEvent.mouseUp(paramSlider);
    expect(mainControls).toHaveClass('opacity-100');
    expect(settingsPanel).not.toHaveClass('bg-transparent');
    expect(topRight).toHaveClass('opacity-100');
    expect(scaleReadout).toHaveClass('opacity-100');

    // Canvas drag fades top-right and disables overlay pointer events while gently ghosting scale-readout to 30%
    const canvas = screen.getByTestId('fractal-canvas');
    fireEvent.mouseDown(canvas, { button: 0, clientX: 400, clientY: 300 });
    expect(screen.getByTestId('ui-controls-overlay')).toHaveClass('pointer-events-none');
    expect(topRight).toHaveClass('opacity-0');
    expect(scaleReadout).toHaveClass('opacity-30');
    fireEvent.mouseUp(canvas);
    expect(screen.getByTestId('ui-controls-overlay')).toHaveClass('opacity-100');
    expect(topRight).toHaveClass('opacity-100');
    expect(scaleReadout).toHaveClass('opacity-100');
  });

  it('verifies default fractal parameters are rendered', () => {
    render(<App />);
    // Open sculpt panel
    fireEvent.click(screen.getByTestId('sculpt-toggle'));
    
    // Mandelbulb is default, power should be 8.00
    expect(screen.getByText('8.00')).toBeInTheDocument();
  });

  it('keeps permanent instructions compact and opens accessible native Navigation Guide dialog on Help click or ?', async () => {
    render(<App />);
    expect(screen.queryByText(/2-Finger Drag or Shift\+Drag to Pan/i)).toBeNull();
    expect(screen.getByTestId('help-button')).toBeInTheDocument();
    expect(screen.getByTestId('help-dialog')).not.toHaveAttribute('open');

    // Clicking ? button opens native <dialog> via showModal() with full controls documentation
    await act(async () => {
      fireEvent.click(screen.getByTestId('help-button'));
    });
    const dialog = screen.getByTestId('help-dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(screen.getByRole('heading', { name: /Navigation Guide/i })).toBeInTheDocument();
    expect(screen.getByText(/Orbit \/ Rotate/i)).toBeInTheDocument();
    expect(screen.getByText(/Barrel Roll/i)).toBeInTheDocument();
    expect(screen.getByText(/Toggle Fly Mode/i)).toBeInTheDocument();

    // Camera hotkeys ('w', 'q') are suppressed while the modal Help dialog is open
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    const startZ = bridge.getState().view!.position[2];
    const startQ = [...bridge.getState().view!.rotation];
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(window, { key: 'q' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(startZ, 6);
    expect(bridge.getState().view!.rotation[2]).toBeCloseTo(startQ[2], 6);

    // Close button inside <form method="dialog"> closes the dialog and resets returnValue
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Close navigation guide/i }));
    });
    expect(dialog.open).toBe(false);
    expect(dialog.returnValue).toBe('');

    // '?' key toggles dialog open and back closed (ignoring inputs)
    await act(async () => {
      fireEvent.keyDown(window, { key: '?' });
    });
    expect(dialog.open).toBe(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: '?' });
    });
    expect(dialog.open).toBe(false);
  });

  it('separates pinch and pan gestures with thresholds', async () => {
    // Mock performance.now to control time and bypass throttling
    let currentTime = 100;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);
    
    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');
    
    // 1. Simulate a Pinch Gesture
    // Start with two fingers 100px apart
    fireEvent.touchStart(canvas, {
      touches: [
        { clientX: 100, clientY: 100 },
        { clientX: 200, clientY: 100 }
      ]
    });
    
    currentTime += 20; // Advance time to bypass throttle
    
    // Move fingers apart by 20px (above 15px threshold)
    // Midpoint stays at (150, 100)
    fireEvent.touchMove(canvas, {
      touches: [
        { clientX: 90, clientY: 100 },
        { clientX: 210, clientY: 100 }
      ]
    });
    
    // Check if zoom prop changed (it should have increased)
    const lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCallProps.zoom).toBeGreaterThan(1.0); // Default zoom is 1.0 for Mandelbulb
    
    // 2. Simulate a Pan Gesture
    // Reset interaction
    fireEvent.touchEnd(canvas);
    
    // Reset view to ensure we start from default state
    fireEvent.click(screen.getByTestId('more-menu-button'));
    const resetButton = screen.getByRole('button', { name: /Reset View/i });
    await act(async () => {
      fireEvent.click(resetButton);
    });
    
    currentTime += 20; // Advance time
    
    // Start with two fingers 100px apart
    fireEvent.touchStart(canvas, {
      touches: [
        { clientX: 100, clientY: 100 },
        { clientX: 200, clientY: 100 }
      ]
    });
    
    const zoomBeforePan = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].zoom;
    
    currentTime += 20; // Advance time
    
    // Move both fingers right by 15px (above 10px threshold)
    // Distance stays at 100px
    fireEvent.touchMove(canvas, {
      touches: [
        { clientX: 115, clientY: 100 },
        { clientX: 215, clientY: 100 }
      ]
    });
    
    // Check if offset prop changed (it should have moved)
    const panCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(panCallProps.offset.x).not.toBe(0); // Default offset is (0,0,0)
    expect(panCallProps.zoom).toBe(zoomBeforePan); // Zoom should NOT have changed
    
    nowSpy.mockRestore();
  });

  it('handles mouse rotation', () => {
    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');
    
    // Start dragging
    fireEvent.mouseDown(canvas, { clientX: 100, clientY: 100 });
    
    // Move mouse
    fireEvent.mouseMove(canvas, { clientX: 110, clientY: 110 });
    
    // Check if rotation prop changed in mock calls
    const lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCallProps.rotation).toBeDefined();
    
    fireEvent.mouseUp(canvas);
  });

  it('handles mouse panning with shift key or right-click drag', () => {
    let currentTime = 500;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');
    
    // Start dragging with shift
    fireEvent.mouseDown(canvas, { clientX: 100, clientY: 100, shiftKey: true });
    currentTime += 25;
    fireEvent.mouseMove(canvas, { clientX: 110, clientY: 110, shiftKey: true });
    
    // Check if offset prop changed
    let lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    const shiftPanX = lastCallProps.offset.x;
    expect(shiftPanX).not.toBe(0);
    fireEvent.mouseUp(canvas);

    // Now right-click (button 2) and drag without shift key
    currentTime += 25;
    fireEvent.mouseDown(canvas, { clientX: 110, clientY: 110, button: 2 });
    currentTime += 25;
    fireEvent.mouseMove(canvas, { clientX: 130, clientY: 120, buttons: 2 });
    lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCallProps.offset.x).not.toBe(shiftPanX);
    fireEvent.mouseUp(canvas);

    nowSpy.mockRestore();
  });

  it('handles mouse wheel zooming beyond legacy 1000x caps without artificial +6 iteration clamps', () => {
    let currentTime = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const container = screen.getByTestId('app-container');

    // Scroll down (zoom out)
    fireEvent.wheel(container, { deltaY: 100 });

    const firstCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    // Mandelbulb default zoom is 1.2. With deltaY = 100, zoom should decrease.
    expect(firstCallProps.zoom).toBeLessThan(1.2);
    expect(firstCallProps.cameraPosition).toBeDefined();
    expect(firstCallProps.focusDist).toBeCloseTo(5.0 / firstCallProps.zoom, 6);

    // Zoom in repeatedly and verify unbounded Powers-of-Ten magnification surpasses legacy 1000.0 cap
    // while passing base adaptive iterations (continuous LOD runs in WGSL via coneOctaves)
    for (let i = 0; i < 30; i++) {
      currentTime += 50;
      fireEvent.wheel(container, { deltaY: -2000 });
    }
    const deepZoomProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(deepZoomProps.zoom).toBeGreaterThan(1000.0);
    expect(deepZoomProps.focusDist).toBeCloseTo(5.0 / deepZoomProps.zoom, 12);
    expect(deepZoomProps.adaptiveIterations).toBe(10);
    expect(deepZoomProps.adaptiveSettledIterations).toBe(10);

    nowSpy.mockRestore();
  });

  it('handles slicer parameter changes', () => {
    render(<App />);
    // Enable slicer
    fireEvent.click(screen.getByTestId('slicer-toggle'));
    
    // Find slicer offset slider by its role and value
    const slicerSlider = screen.getByRole('slider', { name: /Slicer Offset/i });
    fireEvent.change(slicerSlider, { target: { value: '0.5' } });
    
    const lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCallProps.slicerOffset).toBe(0.5);
  });

  it('handles visibility changes', () => {
    render(<App />);
    
    // Mock visibilityState
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', writable: true });
    fireEvent(document, new Event('visibilitychange'));
    
    const lastCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCallProps.isVisible).toBe(false);
    
    // Back to visible
    Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: true });
    fireEvent(document, new Event('visibilitychange'));
    
    const visibleCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(visibleCallProps.isVisible).toBe(true);
  });

  it('adapts epsilon based on frame time', async () => {
    render(<App />);
    // Get the most recent call to FractalCanvas
    const lastCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    const handleFrameTime = lastCall.onFrameTime;
    
    // Mock performance.now to advance time
    let mockTime = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mockTime);

    // Simulate severe settled lag (1000ms vs 200ms 5 FPS legacy target => multiplier 3.0 > 2.5)
    await act(async () => {
      for (let i = 0; i < 25; i++) {
        mockTime += 100;
        handleFrameTime(1.0);
      }
    });
    
    // Check that settled lag degradation actually shed epsilon above default 0.0001 (bounded by interactiveEpsilon 0.0005)
    const updatedCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(updatedCall.settledEpsilon).toBeGreaterThan(0.0001);
    expect(updatedCall.settledEpsilon).toBeLessThanOrEqual(0.0005);

    vi.restoreAllMocks();
  });

  it('adapts epsilon during interaction', async () => {
    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');
    
    // Mock performance.now to advance time
    let mockTime = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mockTime);

    // Start interaction
    await act(async () => {
      fireEvent.mouseDown(canvas, { clientX: 100, clientY: 100, button: 0 });
    });
    
    // Verify isInteracting is true in the latest call
    let lastCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lastCall.isInteracting).toBe(true);
    
    const handleFrameTime = lastCall.onFrameTime;
    
    // Simulate slow frames (e.g. 500ms) while interacting
    for (let i = 0; i < 20; i++) {
      await act(async () => {
        mockTime += 100;
        handleFrameTime(0.5);
      });
    }
    
    // Get the absolute latest call
    const finalCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    // 4-tier cascade sheds interactiveResolutionScale, interactiveSteps, and interactiveEpsilon
    expect(finalCall.interactiveResolutionScale).toBeLessThan(1);
    expect(finalCall.interactiveSteps).toBeLessThan(120);
    expect(finalCall.interactiveEpsilon).toBeGreaterThan(0.0005);
    
    vi.restoreAllMocks();
  });

  it('handles screenshot capture and displays actual native resolution in capture overlay', async () => {
    const screenshotUtils = await import('./utils/screenshot');
    vi.spyOn(screenshotUtils, 'getWallpaperDimensions').mockReturnValue({
      finalWidth: 1440,
      finalHeight: 900,
      renderWidth: 2880,
      renderHeight: 1800,
    });
    let resolveCapture!: () => void;
    vi.spyOn(screenshotUtils, 'takeWallpaperScreenshot').mockImplementation(
      () =>
        new Promise<void>((res) => {
          resolveCapture = res;
        }),
    );

    render(<App />);

    const screenshotButton = screen.getByTitle(/Save Native-Resolution Wallpaper/i);
    expect(screenshotButton).toBeInTheDocument();

    act(() => {
      fireEvent.click(screenshotButton);
    });

    expect(screen.getByText('Rendering Wallpaper')).toBeInTheDocument();
    expect(screen.getByText('1440 × 900 px')).toBeInTheDocument();
    expect(screen.queryByText(/4K|3840 × 2160|ACES/)).toBeNull();

    await act(async () => {
      resolveCapture();
    });

    expect(screenshotUtils.takeWallpaperScreenshot).toHaveBeenCalled();
  });

  it('handles 1-finger touch rotation, multi-touch end transition, right-click guard, and window resize quality unlock', async () => {
    let currentTime = 2000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');

    // Middle-click (button 1) should be ignored and not start interaction
    fireEvent.mouseDown(canvas, { clientX: 50, clientY: 50, button: 1 });
    let latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(false);

    // 1-finger touch start and move (orbit rotation)
    fireEvent.touchStart(canvas, {
      touches: [{ clientX: 100, clientY: 100 }]
    });
    currentTime += 25;
    fireEvent.touchMove(canvas, {
      touches: [{ clientX: 140, clientY: 120 }]
    });

    // Transition from 2 fingers to 1 finger on touchEnd
    fireEvent.touchEnd(canvas, {
      touches: [{ clientX: 140, clientY: 120 }]
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(true);

    // Lift last finger
    fireEvent.touchEnd(canvas, { touches: [] });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(false);

    // Drive handleFrameTime with frame deltas within deadband (~190ms vs 200ms target) until quality locks
    currentTime += 1100;
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        currentTime += 250;
        const cb = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].onFrameTime;
        cb(0.19, false);
      });
    }

    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(true);

    // Calling onFrameTime while locked and not moving hits the fast early-return path
    await act(async () => {
      latestProps.onFrameTime(0.19, false);
    });

    // Resizing window by >5px unlocks settled quality
    Object.defineProperty(window, 'innerWidth', { value: window.innerWidth + 100, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(false);

    nowSpy.mockRestore();
  });

  it('recovers cleanly when screenshot capture throws an error', async () => {
    const screenshotUtils = await import('./utils/screenshot');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(screenshotUtils, 'takeWallpaperScreenshot').mockRejectedValueOnce(new Error('GPU OOM'));

    render(<App />);
    const screenshotButton = screen.getByTitle(/Save Native-Resolution Wallpaper/i);

    await act(async () => {
      fireEvent.click(screenshotButton);
    });

    expect(errorSpy).toHaveBeenCalledWith('Screenshot failed', expect.any(Error));
    expect(screenshotButton).not.toBeDisabled();

    errorSpy.mockRestore();
  });

  it('wires onDprChange callback and SlicerPanel collapse toggle', () => {
    render(<App />);

    const latestCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    act(() => {
      latestCall.onDprChange(1.5);
    });

    fireEvent.click(screen.getByTestId('slicer-toggle'));
    expect(screen.getByRole('slider', { name: /Slicer Offset/i })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('slicer-toggle'));
    expect(screen.queryByRole('slider', { name: /Slicer Offset/i })).not.toBeInTheDocument();
  });

  it('renders semantic <main> and <header> landmarks with a single <h1> and exposes window.__FRACTAL_DIVER_DEBUG__', () => {
    const { unmount } = render(<App />);

    const mainEl = screen.getByTestId('app-container');
    expect(mainEl.tagName.toLowerCase()).toBe('main');
    expect(document.querySelectorAll('header').length).toBe(1);
    expect(document.querySelectorAll('h1').length).toBe(1);

    const bridge = window.__FRACTAL_DIVER_DEBUG__;
    expect(bridge).toBeDefined();
    expect(bridge!.getState().fractalType).toBe(0);

    act(() => {
      bridge!.setView({
        fractalType: 4,
        zoom: 0.27,
        offset: [-3.0, 0.08, 2.3],
        rotationEuler: [0.38, 0.66, -0.09],
        parameters: { baseColor: '#ec4899', accentColor: '#22d3ee' },
        slicer: { enabled: true, axis: 1, offset: 0.25 },
      });
      bridge!.setPanels({ paramsEnabled: true, debugExpanded: true });
    });

    const updated = bridge!.getState();
    expect(updated.fractalType).toBe(4);
    expect(updated.view?.zoom).toBeCloseTo(0.27);
    expect(updated.view?.offset[0]).toBeCloseTo(-3.0, 12);
    expect(updated.view?.offset[1]).toBeCloseTo(0.08, 12);
    expect(updated.view?.offset[2]).toBeCloseTo(2.3, 12);
    expect(updated.view?.parameters.baseColor).toBe('#ec4899');
    expect(updated.view?.slicer).toEqual({ enabled: true, axis: 1, offset: 0.25 });
    expect(updated.panels.paramsEnabled).toBe(true);
    expect(updated.panels.debugExpanded).toBe(true);

    act(() => {
      bridge!.resetView(0);
    });
    expect(bridge!.getState().fractalType).toBe(0);

    unmount();
    expect(window.__FRACTAL_DIVER_DEBUG__).toBeUndefined();
  });

  it('keeps fractal switches and view resets in interactive mode until camera motion lands before settling', async () => {
    let currentTime = 5000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);

    // First settle on default fractal (0)
    currentTime += 1100;
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        currentTime += 250;
        const cb = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].onFrameTime;
        cb(0.19, false);
      });
    }
    let latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(true);
    expect(latestProps.isInteracting).toBe(false);
    expect(latestProps.settleTimeRef.current).toBe(1);

    // Switch fractal to Mandelbox via dropdown -> must immediately enter interactive mode and reset settleTime
    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Mandelbox/i }));
    });

    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.fractalType).toBe(4);
    expect(latestProps.isInteracting).toBe(true);
    expect(latestProps.isSettledQualityLocked).toBe(false);
    expect(latestProps.settleTimeRef.current).toBe(0);

    // While camera smoothing reports isMoving=true, settleTime stays 0 and interactive mode remains active
    await act(async () => {
      currentTime += 16;
      latestProps.onFrameTime(0.016, true);
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(true);
    expect(latestProps.settleTimeRef.current).toBe(0);

    // Once camera lands (isMoving=false), interactive transition ends and progressive settle -> lock resumes
    await act(async () => {
      currentTime += 16;
      latestProps.onFrameTime(0.016, false);
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(false);

    currentTime += 1100;
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        currentTime += 250;
        const cb = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].onFrameTime;
        cb(0.19, false);
      });
    }
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(true);

    // Clicking Reset View from overflow menu also enters smooth interactive transition mode cleanly
    await act(async () => {
      fireEvent.click(screen.getByTestId('more-menu-button'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /reset view/i }));
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(true);
    expect(latestProps.isSettledQualityLocked).toBe(false);
    expect(latestProps.settleTimeRef.current).toBe(0);

    nowSpy.mockRestore();
  });

  it('supports canonical position/focusDist in debug bridge, settled-slice completion locking, and onAccumulationInvalidated', async () => {
    const { getGpuTierConfig } = await import('./utils/gpuTier');
    let currentTime = 9000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    // Canonical deep-zoom setView round-trip
    act(() => {
      bridge.setView({
        fractalType: 1,
        position: [-0.5, 0.25, -1e-9],
        focusDist: 5e-10,
      });
    });

    const state = bridge.getState();
    expect(state.fractalType).toBe(1);
    expect(state.view?.position).toEqual([-0.5, 0.25, -1e-9]);
    expect(state.view?.focusDist).toBe(5e-10);
    expect(state.view?.zoom).toBeCloseTo(1e10, -4);

    // Wire tier detection + finish camera transition
    let latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    await act(async () => {
      latestProps.onTierDetected(getGpuTierConfig('desktop-high'));
      latestProps.onFrameTime(0.016, false, { mode: 'interactive', completedAccumulation: false });
    });

    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.targetSettledSamples).toBe(16);
    expect(latestProps.isSettledQualityLocked).toBe(false);

    // Intermediate settled slice does NOT lock even at 250ms
    await act(async () => {
      currentTime += 250;
      latestProps.settleTimeRef.current = 0.5;
      latestProps.onFrameTime(0.25, false, {
        mode: 'settled-slice',
        completedAccumulation: false,
        tileIndex: 0,
        tileCount: 1,
        sampleIndex: 0,
        targetSamples: 2,
      });
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(false);

    // Final settled slice locks immediately on completedAccumulation === true && settleTime >= 1.0
    await act(async () => {
      currentTime += 120;
      latestProps.settleTimeRef.current = 1.0;
      latestProps.onFrameTime(0.02, false, {
        mode: 'settled-slice',
        completedAccumulation: true,
        tileIndex: 0,
        tileCount: 1,
        sampleIndex: 1,
        targetSamples: 2,
      });
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(true);

    // Accumulation invalidation unlocks and resets settleTime cleanly
    await act(async () => {
      latestProps.onAccumulationInvalidated();
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isSettledQualityLocked).toBe(false);
    expect(latestProps.settleTimeRef.current).toBe(0);

    nowSpy.mockRestore();
  });

  it('locks settled-slice completion even when completedAccumulation lands < 100ms after the last pointer move', async () => {
    let currentTime = 12000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const canvas = screen.getByTestId('fractal-canvas');

    // Rapid mouse down -> move -> up (< 100ms before final settled slice completes)
    fireEvent.mouseDown(canvas, { clientX: 200, clientY: 200 });
    currentTime += 25;
    fireEvent.mouseMove(canvas, { clientX: 216, clientY: 208 });
    fireEvent.mouseUp(canvas);

    // Within 40ms of the move (< 100ms lastActualMoveTimeRef threshold), settled-slice finishes
    currentTime += 40;
    await act(async () => {
      const latest = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
      latest.settleTimeRef.current = 1.0;
      latest.onFrameTime(0.02, false, {
        mode: 'settled-slice',
        completedAccumulation: true,
        tileIndex: 0,
        tileCount: 1,
        sampleIndex: 0,
        targetSamples: 1,
      });
    });

    const lockedProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(lockedProps.isSettledQualityLocked).toBe(true);

    nowSpy.mockRestore();
  });

  it('shows live ScaleReadout, supports Double-Click dive -> Step Back & Backspace across fractals without hijacking inputs', async () => {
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
        }) as DOMRect
    );

    render(<App />);
    const readout = screen.getByTestId('scale-readout');
    expect(readout.textContent).toContain('1.2×');
    expect(readout.textContent).not.toContain('Sculpture');

    const surfaceOneBtn = screen.getByTestId('surface-one-btn');
    const surfaceOverviewBtn = screen.getByTestId('surface-overview-btn');
    const zoomInBtn = screen.getByTestId('zoom-in-btn');
    expect(zoomInBtn).not.toBeDisabled();
    expect(surfaceOneBtn).not.toBeDisabled();
    expect(surfaceOverviewBtn).toBeDisabled();

    const undoBtn = screen.getByTestId('undo-btn');
    const redoBtn = screen.getByTestId('redo-btn');
    expect(undoBtn).toHaveAttribute('aria-disabled', 'true');
    expect(redoBtn).toHaveAttribute('aria-disabled', 'true');

    // Double-click center of canvas dives deeper into Mandelbulb and pushes prior view to history
    const canvas = screen.getByTestId('fractal-canvas');
    await act(async () => {
      fireEvent.doubleClick(canvas, { button: 0, clientX: 640, clientY: 360 });
    });

    expect(undoBtn).toHaveAttribute('aria-disabled', 'false');
    const zoomedProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(zoomedProps.zoom).toBeGreaterThan(2.5);
    expect(screen.getByTestId('scale-readout').textContent).not.toContain('1.2×');
    expect(screen.getByTestId('anchor-reticle').style.transform).toContain('translate3d(');

    // Switch to Menger Sponge (fractal 1) -> pushes zoomed Mandelbulb onto history
    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Menger Sponge/i }));
    });
    expect(
      mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].fractalType
    ).toBe(1);

    // Backspace inside an input (Parameter/Debug input) must NOT step back
    await act(async () => {
      fireEvent.click(screen.getByTestId('sculpt-toggle'));
    });
    const slider = screen.getByLabelText(/Scale/i);
    await act(async () => {
      fireEvent.keyDown(slider, { key: 'Backspace' });
    });
    expect(
      mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].fractalType
    ).toBe(1);

    // Clicking Undo pops back across fractals onto zoomed Mandelbulb and enables Redo
    await act(async () => {
      fireEvent.click(undoBtn);
    });
    const afterCrossBack = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(afterCrossBack.fractalType).toBe(0);
    expect(afterCrossBack.zoom).toBeCloseTo(zoomedProps.zoom, 5);
    expect(redoBtn).toHaveAttribute('aria-disabled', 'false');

    // Redo via Cmd+Shift+Z restores Menger Sponge; Cmd+Z steps back again
    await act(async () => {
      fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    });
    expect(
      mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].fractalType
    ).toBe(1);
    expect(redoBtn).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      fireEvent.keyDown(window, { key: 'z', metaKey: true });
    });
    expect(
      mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].fractalType
    ).toBe(0);

    // Window Backspace returns all the way back to initial 1.2x Mandelbulb
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Backspace' });
    });
    const afterKeyBack = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(afterKeyBack.zoom).toBeCloseTo(1.2, 6);
    expect(undoBtn).toHaveAttribute('aria-disabled', 'true');
    expect(redoBtn).toHaveAttribute('aria-disabled', 'false');

    // Symmetric '+' zooms in cleanly and clears the forward Redo branch
    await act(async () => {
      fireEvent.keyDown(window, { key: '+', shiftKey: true });
    });
    const afterZoomIn = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(afterZoomIn.zoom).toBeGreaterThan(2.0);
    expect(redoBtn).toHaveAttribute('aria-disabled', 'true');
  });

  it('boots synchronously from #v= URL hash with non-default params, handles Share affordance (desktop, mobile native share, standalone PWA, clipboard failure), and handles hashchange', async () => {
    const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.45, 0.2)).normalize();
    const encodedHash = encodeViewHash(4, {
      position: [0.5, 0.3, -3.9623925440362546 - 5e-7],
      focusDist: 5e-7,
      rotation: [rot.x, rot.y, rot.z, rot.w],
      parameters: {
        qualityOffset: 2,
        param1: 2.35,
        param2: 0.24,
        param3: 1.35,
        baseColor: '#112233',
        accentColor: '#abcdef',
      },
      slicer: { enabled: true, axis: 1, offset: -0.25 },
    });
    window.history.replaceState(null, '', `/?utm_source=test${encodedHash}`);

    const origMatchMedia = window.matchMedia;
    const origShareDesc = Object.getOwnPropertyDescriptor(navigator, 'share');
    const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const origStandaloneDesc = Object.getOwnPropertyDescriptor(navigator, 'standalone');
    let isStandaloneMock = false;
    let isCoarseMock = false;

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches:
        query === '(display-mode: standalone)'
          ? isStandaloneMock
          : query === '(pointer: coarse)'
            ? isCoarseMock
            : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    const nativeShareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });
    // Desktop (pointer: fine) must prefer direct clipboard copy even if navigator.share is defined
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: nativeShareMock,
    });

    try {
      const { unmount } = render(<App />);
      const initialProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
      expect(initialProps.fractalType).toBe(4);
      expect(initialProps.cameraPosition[0]).toBeCloseTo(0.5, 10);
      expect(initialProps.cameraPosition[1]).toBeCloseTo(0.3, 10);
      expect(initialProps.focusDist).toBeCloseTo(5e-7, 15);
      expect(initialProps.zoom).toBeCloseTo(1e7, -2);
      expect(Math.abs(initialProps.rotation.dot(rot))).toBeGreaterThan(0.999999);
      expect(initialProps.adaptiveIterations).toBe(28);
      expect(initialProps.parameters).toEqual(
        expect.objectContaining({
          qualityOffset: 2,
          param1: 2.35,
          param2: 0.24,
          param3: 1.35,
          baseColor: '#112233',
          accentColor: '#abcdef',
        }),
      );
      expect(initialProps.isInteracting).toBe(false);
      expect(initialProps.slicerEnabled).toBe(true);
      expect(initialProps.slicerAxis).toBe(1);
      expect(initialProps.slicerOffset).toBe(-0.25);
      const scaleReadout = screen.getByTestId('scale-readout');
      expect(scaleReadout.textContent).toContain('1.0×10');
      expect(scaleReadout.querySelector('sup')?.textContent).toBe('7');

      // Browser desktop share strips ?utm_source=test, copies clean link, and mounts visible status bubble
      const shareBtn = screen.getByRole('button', { name: /share view link/i });
      expect(shareBtn.textContent).toContain('Share');
      expect(screen.queryByTestId('share-status-bubble')).toBeNull();
      await act(async () => {
        fireEvent.click(shareBtn);
      });
      expect(nativeShareMock).not.toHaveBeenCalled();
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      const desktopSharedUrl = writeTextMock.mock.calls[0][0] as string;
      expect(desktopSharedUrl).toContain('#v=');
      expect(desktopSharedUrl).not.toContain('utm_source');
      expect(window.location.hash.startsWith('#v=')).toBe(true);
      expect(shareBtn).toHaveAttribute('aria-label', 'Copied shareable view link');
      expect(shareBtn).not.toBeDisabled();
      expect(shareBtn.textContent).toContain('Copied');
      expect(screen.getByTestId('share-status-bubble').className).toContain('opacity-100');
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Copied');

      // hashchange restores non-default Julia (flipped slicer.enabled=false) + pushes Step Back history
      const juliaHash = encodeViewHash(2, {
        position: [-0.5, 0.25, -2.5],
        focusDist: 2.5,
        rotation: [0, 0, 0, 1],
        parameters: {
          qualityOffset: -1,
          param1: -0.2,
          param2: -0.42,
          param3: 0.31,
          baseColor: '#cc88ff',
          accentColor: '#110022',
        },
        slicer: { enabled: false, axis: 0, offset: 0.5 },
      });
      window.history.replaceState(null, '', `/${juliaHash}`);
      await act(async () => {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      const juliaProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
      expect(juliaProps.fractalType).toBe(2);
      expect(juliaProps.slicerEnabled).toBe(false);
      expect(juliaProps.slicerAxis).toBe(0);
      expect(juliaProps.slicerOffset).toBe(0.5);
      expect(juliaProps.parameters).toEqual(
        expect.objectContaining({
          qualityOffset: -1,
          param1: -0.2,
          param2: -0.42,
          param3: 0.31,
        }),
      );
      expect(screen.getByTestId('undo-btn')).toHaveAttribute('aria-disabled', 'false');

      // Booting directly into Mandelbulb hollow interior via #v= immediately displays Inside caption in header
      unmount();
      const insideHash = encodeViewHash(0, {
        position: [0, 0, -0.5],
        focusDist: 1.0,
        rotation: [0, 0, 0, 1],
        parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
        slicer: { enabled: false, axis: 2, offset: 0 },
      });
      window.history.replaceState(null, '', `/${insideHash}`);
      const secondMount = render(<App />);
      expect(screen.getByRole('banner').textContent).toContain('Inside');

      // Standalone PWA mode copies share URL without mutating window.location.hash
      window.history.replaceState(null, '', '/');
      isStandaloneMock = true;
      writeTextMock.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByTestId('share-button'));
      });
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      expect(writeTextMock.mock.calls[0][0]).toContain('#v=');
      expect(window.location.hash).toBe('');

      // Touch coarse-pointer mode uses navigator.share({ title, url }) first, stays silent on AbortError, and falls back to clipboard on failure
      isCoarseMock = true;
      await act(async () => {
        fireEvent.click(screen.getByTestId('share-button'));
      });
      expect(nativeShareMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Fractal Diver — Mandelbulb',
          url: expect.stringContaining('#v='),
        }),
      );
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Shared');

      nativeShareMock.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
      writeTextMock.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByTestId('share-button'));
      });
      expect(writeTextMock).not.toHaveBeenCalled();

      nativeShareMock.mockRejectedValueOnce(new Error('Share unavailable'));
      await act(async () => {
        fireEvent.click(screen.getByTestId('share-button'));
      });
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Copied');

      secondMount.unmount();
    } finally {
      window.matchMedia = origMatchMedia;
      if (origShareDesc) Object.defineProperty(navigator, 'share', origShareDesc);
      else delete (navigator as unknown as Record<string, unknown>).share;
      if (origClipboardDesc) Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
      else delete (navigator as unknown as Record<string, unknown>).clipboard;
      if (origStandaloneDesc) Object.defineProperty(navigator, 'standalone', origStandaloneDesc);
    }
  });

  it('shows compact copy-link fallback popover on clipboard failure, handles open-listbox Backspace guard, Alt+ArrowLeft step-back, Inside badge, Slicer drag dimming, and prototype-safe debugBridge', async () => {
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
        }) as DOMRect
    );

    // Reject modern clipboard and fail execCommand -> 'Copy failed' bubble + manual fallback URL box
    const origShareDesc = Object.getOwnPropertyDescriptor(navigator, 'share');
    delete (navigator as unknown as Record<string, unknown>).share;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const origExecCommand = (document as any).execCommand;
    (document as any).execCommand = vi.fn().mockReturnValue(false);

    vi.useFakeTimers();
    render(<App />);

    const shareBtn = screen.getByRole('button', { name: /share view link/i });
    await act(async () => {
      fireEvent.click(shareBtn);
    });
    expect(shareBtn).not.toBeDisabled();
    expect(shareBtn.textContent).toContain('Link Ready');
    expect(shareBtn).toHaveAttribute('aria-label', 'Copy failed — view link ready');
    expect(screen.getByTestId('share-status-bubble').textContent).toContain('Copy failed');
    expect(screen.getByTestId('share-status-bubble').className).toContain('opacity-100');

    const fallbackPopover = screen.getByTestId('share-fallback-popover');
    const urlInput = screen.getByRole('textbox', { name: /shareable view url/i }) as HTMLInputElement;
    expect(fallbackPopover).toBeInTheDocument();
    expect(urlInput.readOnly).toBe(true);
    expect(urlInput.value).toContain('#v=');

    // Close fallback popover via Escape, reopen and close via close button
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByTestId('share-fallback-popover')).toBeNull();

    await act(async () => {
      fireEvent.click(shareBtn);
    });
    expect(screen.getByTestId('share-fallback-popover')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /close share link/i }));
    });
    expect(screen.queryByTestId('share-fallback-popover')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(2005);
    });
    expect(shareBtn.textContent).toContain('Share');
    expect(screen.queryByTestId('share-status-bubble')).toBeNull();
    vi.useRealTimers();
    (document as any).execCommand = origExecCommand;
    if (origShareDesc) Object.defineProperty(navigator, 'share', origShareDesc);

    // Debug bridge rejects prototype keys and invalid types, then jumps inside Mandelbulb hollow shell
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    bridge.setFractalType('constructor' as unknown as number);
    expect(bridge.getState().fractalType).toBe(0);
    bridge.setView({ fractalType: 99, zoom: 2 });
    expect(bridge.getState().fractalType).toBe(0);

    // Switch to Menger -> push view history -> test open-listbox Backspace guard & Alt+ArrowLeft
    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Menger Sponge/i }));
    });
    expect(bridge.getState().fractalType).toBe(1);

    // Open combobox listbox and press Backspace -> must NOT step back while dropdown is open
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

    // Move camera inside Mandelbulb hollow cavity via debugBridge + mouse orbit -> header caption shows Inside
    await act(async () => {
      bridge.setView({ position: [0, 0, -0.5], focusDist: 1.0 });
    });
    const canvas = screen.getByTestId('fractal-canvas');
    await act(async () => {
      fireEvent.mouseDown(canvas, { button: 0, clientX: 640, clientY: 360 });
    });
    await act(async () => {
      fireEvent.mouseMove(canvas, { clientX: 660, clientY: 360, buttons: 1 });
    });
    await act(async () => {
      fireEvent.mouseUp(canvas);
    });
    expect(screen.getByRole('banner').textContent).toContain('Inside');

    // Moving back outside via debugBridge.setView clears Inside caption directly without dragging
    await act(async () => {
      bridge.setView({ position: [0, 0, -5], focusDist: 5 });
    });
    expect(screen.getByRole('banner').textContent).not.toContain('Inside');

    // SlicerPanel data-testid, slider drag dimming + chrome dissolve, and window blur drag cleanup
    fireEvent.click(screen.getByTestId('slicer-toggle'));
    const slicerPanel = screen.getByTestId('slicer-panel');
    expect(slicerPanel).toBeInTheDocument();
    const offsetSlider = screen.getByRole('slider', { name: /offset/i });
    fireEvent.mouseDown(offsetSlider);
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-0');
    expect(slicerPanel.className).toContain('bg-transparent');
    expect(slicerPanel.className).toContain('border-transparent');
    fireEvent(window, new Event('blur'));
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-100');
    expect(slicerPanel.className).not.toContain('bg-transparent');

    // Per-fractal slicer state is preserved across fractal switches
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

    // Compact Surface controls (↑ / ⇈) and -, [, 0 shortcuts preserve angle & recenter cleanly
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
    expect(oneBtn.className).toContain('fd-rail-btn');
    expect(ovBtn.className).toContain('fd-rail-btn');
    expect(ovBtn).not.toBeDisabled();
    expect(oneBtn).not.toBeDisabled();

    // Pressing '-' steps out one level and plays 'surface' reticle
    await act(async () => {
      fireEvent.keyDown(window, { key: '-' });
    });
    const afterOne = bridge.getState().view!;
    expect(afterOne.focusDist).toBeGreaterThan(0.2);
    expect(screen.getByTestId('anchor-reticle').style.transform).toContain('scale(1.85)');

    // Clicking '⇈' returns directly to centered home overview while preserving viewing angle
    await act(async () => {
      fireEvent.click(ovBtn);
    });
    const afterOv = bridge.getState().view!;
    expect(afterOv.focusDist).toBeCloseTo(5.0 / 1.2, 4);
    expect(afterOv.offset[0]).toBeCloseTo(0, 4);
    expect(afterOv.offset[1]).toBeCloseTo(0, 4);
    expect(afterOv.offset[2]).toBeCloseTo(0, 4);
    expect(screen.getByTestId('surface-overview-btn')).toBeDisabled();

    // Pressing '[' surfaces one level outward beyond overview
    await act(async () => {
      fireEvent.keyDown(window, { key: '[' });
    });
    expect(bridge.getState().view!.focusDist).toBeGreaterThan(afterOv.focusDist);

    // Pressing '0' surfaces back to home overview (while typing in inputs ignores hotkeys)
    await act(async () => {
      fireEvent.click(screen.getByTestId('sculpt-toggle'));
    });
    const sliderAfterOv = screen.getByRole('slider', { name: /Power/i });
    await act(async () => {
      fireEvent.keyDown(sliderAfterOv, { key: '0' });
    });
    expect(bridge.getState().view!.focusDist).toBeCloseTo(afterOv.focusDist * 2, 3);
    await act(async () => {
      fireEvent.keyDown(window, { key: '0' });
    });
    expect(bridge.getState().view!.focusDist).toBeCloseTo(5.0 / 1.2, 4);
  });

  it('supports continuous Fly button, orthogonal Slicer/View Peel, pure-camera Fit across Apollonian, and WASD free-flight shortcuts', async () => {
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
        }) as DOMRect
    );

    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    const canvas = screen.getByTestId('fractal-canvas');

    // 0. Default Inspect mode shows calm +/− zoom buttons and muted Fly mode toggle
    const flyModeBtn = screen.getByTestId('fly-mode-btn');
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'false');
    expect(flyModeBtn.className).not.toContain('fd-rail-cta');
    expect(screen.getByTestId('zoom-in-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('fly-forward-btn')).not.toBeInTheDocument();

    // Toggling Fly mode activates brass mode toggle, header Fly badge, 360° stationary look drag, and Fwd/Back thrusters
    await act(async () => {
      fireEvent.click(flyModeBtn);
    });
    expect(flyModeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(flyModeBtn.className).toContain('fd-rail-cta');
    expect(screen.getByRole('banner').textContent).toContain('Fly');
    expect(screen.queryByTestId('zoom-in-btn')).not.toBeInTheDocument();

    const flyBtn = screen.getByTestId('fly-forward-btn');
    const flyBackBtn = screen.getByTestId('fly-back-btn');
    expect(flyBtn).toHaveAttribute('aria-label', 'Fly forward');
    expect(flyBackBtn).toHaveAttribute('aria-label', 'Fly backward');
    expect(flyBtn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    // Dragging canvas in Fly mode performs stationary 360° look (scene tracks finger/cursor 1:1: +dx -> yaw left, +dy -> pitch up)
    const lookPosBefore = [...bridge.getState().view!.position];
    await act(async () => {
      fireEvent.mouseDown(canvas, { button: 0, clientX: 640, clientY: 360 });
    });
    await act(async () => {
      fireEvent.mouseMove(canvas, { buttons: 1, clientX: 740, clientY: 420 });
    });
    await act(async () => {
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

    // 1. Clicking Fly forward & back translates camera smoothly along view, records Undo, and never mutates Slicer
    const initZ = bridge.getState().view!.position[2];
    await act(async () => {
      fireEvent.click(flyBtn);
    });
    const afterFwdZ = bridge.getState().view!.position[2];
    expect(afterFwdZ).toBeGreaterThan(initZ);
    expect(bridge.getState().view!.slicer.enabled).toBe(false);
    expect(screen.getByTestId('undo-btn')).toHaveAttribute('aria-disabled', 'false');

    await act(async () => {
      fireEvent.click(flyBackBtn);
    });
    expect(bridge.getState().view!.position[2]).toBeLessThan(afterFwdZ);

    // Undo restores previous camera position cleanly
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Backspace' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(initZ, 5);

    // 2. Slicer stays strictly user-controlled (including View Peel axis=3 and header Peel badge)
    await act(async () => {
      fireEvent.click(screen.getByTestId('slicer-toggle'));
    });
    expect(bridge.getState().view!.slicer.enabled).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'View' }));
    });
    expect(bridge.getState().view!.slicer.axis).toBe(3);
    expect(screen.getByRole('banner').textContent).toContain('Peel');

    // Flying forward while View Peel is active keeps Slicer ON & axis=3
    const peelZ = bridge.getState().view!.position[2];
    await act(async () => {
      fireEvent.click(flyBtn);
    });
    expect(bridge.getState().view!.position[2]).toBeGreaterThan(peelZ);
    expect(bridge.getState().view!.slicer.enabled).toBe(true);
    expect(bridge.getState().view!.slicer.axis).toBe(3);

    // Escape closes Slicer popover first, then exits Fly mode back to Inspect
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.queryByTestId('slicer-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('fly-mode-btn')).toHaveAttribute('aria-pressed', 'true');
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(screen.getByTestId('fly-mode-btn')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('zoom-in-btn')).toBeInTheDocument();

    // 2b. Apollonian orthogonal contract: disabling Slicer shows Lattice, and Fit stays pure-camera (never turns Slicer back on)
    await act(async () => {
      bridge.resetView(5);
    });
    expect(bridge.getState().view!.slicer.enabled).toBe(true);
    await act(async () => {
      bridge.setView({ position: [0.35, -0.25, 0.45], focusDist: 0.4, slicer: { enabled: false } });
    });
    expect(bridge.getState().view!.slicer.enabled).toBe(false);
    expect(screen.getByRole('banner').textContent).toContain('Lattice');
    const fitBtn = screen.getByTestId('surface-overview-btn');
    expect(fitBtn).toHaveAttribute('aria-label', 'Fit view');
    expect(fitBtn).not.toBeDisabled();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'f' });
    });
    expect(bridge.getState().view!.slicer.enabled).toBe(false);
    expect(bridge.getState().view!.focusDist).toBeCloseTo(5.0 / 1.5, 4);

    // 3. Shift+Drag pans cleanly without toggling Slicer
    await act(async () => {
      bridge.resetView(4);
    });
    const beforePanPos = [...bridge.getState().view!.position];
    await act(async () => {
      fireEvent.mouseDown(canvas, { button: 0, clientX: 640, clientY: 360, shiftKey: true });
    });
    await act(async () => {
      fireEvent.mouseMove(canvas, { clientX: 700, clientY: 360, buttons: 1, shiftKey: true });
    });
    await act(async () => {
      fireEvent.mouseUp(canvas);
    });
    expect(bridge.getState().view!.position[0]).not.toBeCloseTo(beforePanPos[0], 5);

    // 5. W / S / A / D & Arrow keys fly & strafe + throttled history + combobox/listbox/slider guards
    await act(async () => {
      bridge.resetView(0);
    });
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
    });
    const afterWZ = bridge.getState().view!.position[2];
    expect(afterWZ).toBeGreaterThan(startZ);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowUp', repeat: true });
    });
    const afterUpZ = bridge.getState().view!.position[2];
    expect(afterUpZ).toBeGreaterThan(afterWZ);

    await act(async () => {
      fireEvent.keyDown(window, { key: 's', repeat: true });
    });
    expect(bridge.getState().view!.position[2]).toBeLessThan(afterUpZ);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true });
    });
    const beforeGuardsZ = bridge.getState().view!.position[2];

    // Focused combobox must ignore I / W / ArrowUp (ArrowUp opens listbox cleanly without flying)
    const combo = screen.getByRole('combobox');
    await act(async () => {
      fireEvent.keyDown(combo, { key: 'w' });
      fireEvent.keyDown(combo, { key: 'i' });
      fireEvent.keyDown(combo, { key: 'ArrowUp' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(beforeGuardsZ, 6);
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(window, { key: 'i' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(beforeGuardsZ, 6);
    await act(async () => {
      fireEvent.keyDown(document.querySelector('[role="listbox"]')!, { key: 'Escape' });
    });

    // Focused range slider must ignore hotkeys
    await act(async () => {
      fireEvent.click(screen.getByTestId('sculpt-toggle'));
    });
    const powerSlider = screen.getByRole('slider', { name: /Power/i });
    await act(async () => {
      fireEvent.keyDown(powerSlider, { key: 's' });
      fireEvent.keyDown(powerSlider, { key: 'i' });
      fireEvent.keyDown(powerSlider, { key: 'q' });
    });
    expect(bridge.getState().view!.position[2]).toBeCloseTo(beforeGuardsZ, 6);

    // 6. Q / E barrel roll rotates camera around local +Z without moving position
    await act(async () => {
      bridge.resetView(0);
    });
    const rollStartPos = [...bridge.getState().view!.position];
    const rollStartRot = [...bridge.getState().view!.rotation];
    await act(async () => {
      fireEvent.keyDown(window, { key: 'q' });
    });
    const afterQ = bridge.getState().view!;
    expect(afterQ.position).toEqual(rollStartPos);
    expect(afterQ.rotation[2]).toBeGreaterThan(rollStartRot[2]);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'e', repeat: true });
    });
    const afterE = bridge.getState().view!;
    expect(afterE.position).toEqual(rollStartPos);
    expect(afterE.rotation[2]).toBeCloseTo(rollStartRot[2], 5);
  });

  it('guards wheel scrolling over overlays/HelpDialog, cleans slider drag on visibilitychange, shows wallpaper error alert, guards share concurrency, and restores PWA sessionStorage view', async () => {
    // 1. PWA sessionStorage reload view takes precedence over URL hash and clears after boot
    const savedHash = encodeViewHash(4, {
      position: [0.2, 0.1, -12],
      focusDist: 12,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, param1: 2.1, param2: 0.2, param3: 1.0 },
      slicer: { enabled: false, axis: 2, offset: 0 },
    });
    window.sessionStorage.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, savedHash);

    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    expect(bridge.getState().fractalType).toBe(4);
    expect(window.sessionStorage.getItem(PWA_RELOAD_VIEW_STORAGE_KEY)).toBeNull();

    // 2. Wheel over ParameterPanel, Camera Rail, or while HelpDialog is open must NOT zoom canvas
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
    // Repeated '?' keydown must NOT flicker HelpDialog closed
    await act(async () => {
      fireEvent.keyDown(window, { key: '?', repeat: true });
    });
    expect((screen.getByTestId('help-dialog') as HTMLDialogElement).open).toBe(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: '?' });
    });
    expect((screen.getByTestId('help-dialog') as HTMLDialogElement).open).toBe(false);

    // 3. Slider drag cleans up when document becomes hidden
    const scaleSlider = screen.getByLabelText(/Scale/i);
    fireEvent.mouseDown(scaleSlider, { button: 0 });
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-0');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.getByTestId('main-controls-group').className).toContain('opacity-100');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    // 4. Wallpaper capture error renders visible role="alert" banner with dismiss button
    const screenshotUtils = await import('./utils/screenshot');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(screenshotUtils, 'takeWallpaperScreenshot').mockRejectedValueOnce(
      new Error('WebGPU lost'),
    );
    await act(async () => {
      fireEvent.click(screen.getByTitle(/Save Native-Resolution Wallpaper/i));
    });
    const alertEl = screen.getByTestId('capture-error-alert');
    expect(alertEl).toHaveAttribute('role', 'alert');
    expect(alertEl.textContent).toContain('Wallpaper export failed');
    fireEvent.click(screen.getByRole('button', { name: /Dismiss wallpaper error/i }));
    expect(screen.queryByTestId('capture-error-alert')).toBeNull();
    errSpy.mockRestore();

    // 5. Rapid chorded W + Q keyboard moves compose both position & rotation without clobbering
    await act(async () => {
      bridge.resetView(0);
    });
    const beforeChordPos = [...bridge.getState().view!.position];
    const beforeChordRot = [...bridge.getState().view!.rotation];
    await act(async () => {
      fireEvent.keyDown(window, { key: 'w' });
      fireEvent.keyDown(window, { key: 'q' });
    });
    const afterChord = bridge.getState().view!;
    expect(afterChord.position[2]).toBeGreaterThan(beforeChordPos[2]);
    expect(afterChord.rotation[2]).toBeGreaterThan(beforeChordRot[2]);

    // 6. Switching away from an interior view and returning preserves Inside header caption; debugBridge sanitizes bad inputs
    await act(async () => {
      bridge.setView({ position: [0, 0, -0.5], focusDist: 1.0 });
    });
    expect(screen.getByRole('banner').textContent).toContain('Inside');

    await act(async () => {
      bridge.setFractalType(1);
    });
    expect(screen.getByRole('banner').textContent).not.toContain('Inside');

    await act(async () => {
      fireEvent.click(screen.getByRole('combobox'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /^Mandelbulb$/i }));
    });
    expect(screen.getByRole('banner').textContent).toContain('Inside');

    await act(async () => {
      bridge.setView({
        position: [Number.NaN, Number.POSITIVE_INFINITY, 0],
        parameters: { param1: 9999, baseColor: 'invalid-color' },
        slicer: { axis: 99, offset: 500 },
      });
    });
    const sanitized = bridge.getState().view!;
    expect(sanitized.position.every(Number.isFinite)).toBe(true);
    expect(sanitized.parameters.param1).toBe(24.0);
    expect(sanitized.parameters.baseColor).not.toBe('invalid-color');
    expect(sanitized.slicer.offset).toBe(2);
    expect([0, 1, 2, 3]).toContain(sanitized.slicer.axis);

    // 7. onPrecisionModeChange holds deep-zoom DPR budget & post-idle frame avoids 0 FPS dip
    let nowMs = 50_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const latestCanvasProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(typeof latestCanvasProps.onPrecisionModeChange).toBe('function');
    await act(async () => {
      latestCanvasProps.onPrecisionModeChange(true);
    });
    await act(async () => {
      latestCanvasProps.onFrameTime(0.016, true, { mode: 'interactive' });
      nowMs += 10_000;
      latestCanvasProps.onFrameTime(0.016, true, { mode: 'interactive' });
    });
    expect(bridge.getState().fps).toBeGreaterThan(30);
    nowSpy.mockRestore();
  });

  it('aligns Overview with active slicer plane and preserves query string when clearing stale #v= hash', async () => {
    const hash = encodeViewHash(0, {
      position: [0, 0, -4.1666666667],
      focusDist: 4.1666666667,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, param1: 8, param2: 0, param3: 0 },
      slicer: { enabled: true, axis: 2, offset: 1.5 },
    });
    window.history.replaceState(null, '', `/?utm_source=audit${hash}`);

    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;

    // Slicer-aligned Fit enables button when looking at world origin (z = 0) instead of slice plane (z = 1.5),
    // centers on z = 1.5, disables once aligned, and preserves ?utm_source=audit while clearing stale #v= hash
    const overviewBtn = screen.getByTestId('surface-overview-btn');
    expect(overviewBtn).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(overviewBtn);
    });
    const afterOverview = bridge.getState().view!;
    expect(afterOverview.position[2] + afterOverview.focusDist).toBeCloseTo(1.5, 4);
    expect(overviewBtn).toBeDisabled();
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?utm_source=audit');
  });

  it('passes settled-grade CPU navigation iterations to probeRay64 while keeping interactive iterations on FractalCanvas', async () => {
    const cpuDe = await import('./utils/cpuFractalDE');
    const probeSpy = vi.spyOn(cpuDe, 'probeRay64');
    const orbitSpy = vi.spyOn(cpuDe, 'resolveOrbitSession');

    render(<App />);
    const bridge = window.__FRACTAL_DIVER_DEBUG__!;
    await act(async () => {
      bridge.setFractalType(2); // Julia Set: defaultInteractiveIterations=104, defaultSettledIterations=120
    });

    const latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.fractalType).toBe(2);
    expect(latestProps.adaptiveIterations).toBe(104);
    expect(latestProps.adaptiveSettledIterations).toBe(120);

    probeSpy.mockClear();
    const container = screen.getByTestId('app-container');
    await act(async () => {
      fireEvent.wheel(container, { deltaY: -120 });
    });

    expect(probeSpy).toHaveBeenCalled();
    for (const call of probeSpy.mock.calls) {
      if (call[0] === 2) {
        expect(call[5]).toBeGreaterThanOrEqual(120);
      }
    }
    const postZoomProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(postZoomProps.adaptiveIterations).toBe(104);

    // Switching back from Julia (104 interactive iters) to Mandelbulb (settled baseline 10) must not leak 104 into resolveViewInside
    orbitSpy.mockClear();
    await act(async () => {
      bridge.setFractalType(0);
    });
    expect(orbitSpy).toHaveBeenCalled();
    for (const call of orbitSpy.mock.calls) {
      if (call[0] === 0) {
        expect(call[3]).toBe(10);
      }
    }
  });

  it('skips redundant raycasts during Fly-hold ticks, keeps closed HelpDialog empty, uses data-ghost on camera-rail, and skips glide transition on equal-camera fractal switch', async () => {
    const cpuDe = await import('./utils/cpuFractalDE');
    const orbitSpy = vi.spyOn(cpuDe, 'resolveOrbitSession');

    const rafQueue: FrameRequestCallback[] = [];
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    render(<App />);

    // 1. Closed HelpDialog renders bare <dialog> with zero inner DOM children
    const helpDialog = screen.getByTestId('help-dialog');
    expect(helpDialog.children.length).toBe(0);

    // 2. Switching between equal-camera fractals (0 Mandelbulb -> 2 Julia) skips redundant isInteracting glide transition
    await act(async () => {
      fireEvent.keyDown(window, { key: '3' });
    });
    const afterEqualSwitch = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(afterEqualSwitch.fractalType).toBe(2);
    expect(afterEqualSwitch.isInteracting).toBe(false);

    // Switch back to Mandelbulb (0) and enter Fly mode
    await act(async () => {
      fireEvent.keyDown(window, { key: '1' });
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('fly-mode-btn'));
    });

    const flyFwdBtn = screen.getByTestId('fly-forward-btn');
    const rail = screen.getByTestId('camera-rail');
    expect(rail).not.toHaveAttribute('data-ghost');

    // Start holding Fly forward past 160ms threshold
    await act(async () => {
      fireEvent.pointerDown(flyFwdBtn, { pointerType: 'mouse', button: 0 });
    });
    orbitSpy.mockClear();

    // Advance 3 RAF ticks past the 160ms hold threshold
    for (const dt of [180, 16, 16]) {
      nowMs += dt;
      const cb = rafQueue.shift();
      await act(async () => {
        cb?.(nowMs);
      });
    }

    // During continuous hold ticks: ZERO resolveOrbitSession calls, data-ghost="true" on rail (no fd-ghost-bg swap)
    expect(orbitSpy).not.toHaveBeenCalled();
    expect(rail).toHaveAttribute('data-ghost', 'true');
    expect(rail.className).not.toContain('fd-ghost-bg');

    // Releasing hold runs exactly 1 clean resolveViewInside refresh and clears data-ghost
    await act(async () => {
      window.dispatchEvent(new Event('pointerup'));
    });
    expect(orbitSpy).toHaveBeenCalledTimes(1);
    expect(rail).not.toHaveAttribute('data-ghost');
  });
});
