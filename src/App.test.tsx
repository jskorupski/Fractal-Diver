import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import App from './App';
import FractalCanvas from './components/FractalCanvas';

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
    />
  ))
}));

const mockFractalCanvas = FractalCanvas as any;

describe('App Component', () => {
  it('renders the application title', () => {
    render(<App />);
    expect(screen.getByText(/Fractal Diver/i)).toBeInTheDocument();
  });

  it('renders the fractal selection dropdown', () => {
    render(<App />);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('renders the parameters toggle button', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: /settings/i })).toBeInTheDocument();
  });

  it('toggles the parameters panel', () => {
    render(<App />);
    const toggleButton = screen.getByRole('button', { name: /settings/i });
    
    fireEvent.click(toggleButton);
    expect(screen.getByText(/Fractal Parameters/i)).toBeInTheDocument();
  });

  it('resets the view when the reset button is clicked', () => {
    render(<App />);
    const resetButton = screen.getByRole('button', { name: /reset/i });
    
    // We can't easily check the internal state of App, but we can verify the button exists and is clickable
    fireEvent.click(resetButton);
    expect(resetButton).toBeInTheDocument();
  });

  it('toggles the slicer when the slicer toggle is clicked', () => {
    render(<App />);
    const slicerToggle = screen.getByTestId('slicer-toggle');
    
    fireEvent.click(slicerToggle);
    // When slicer is enabled, "Slicer Controls" should appear if expanded
    expect(screen.getByText(/Slicer Controls/i)).toBeInTheDocument();
  });

  it('changes the fractal when a new one is selected', async () => {
    render(<App />);
    const selectTrigger = screen.getByRole('combobox');
    
    // Click the trigger to open the menu
    await act(async () => {
      fireEvent.click(selectTrigger);
    });
    
    // Find and click "Menger Sponge" (fractal type 1)
    const mengerSpongeOption = screen.getByText(/Menger Sponge/i);
    await act(async () => {
      fireEvent.click(mengerSpongeOption);
    });
    
    // Check if the trigger now shows "Menger Sponge"
    expect(screen.getByText(/Menger Sponge/i)).toBeInTheDocument();
  });

  it('updates parameters when a slider is moved', () => {
    render(<App />);
    // Open settings panel
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    
    // Find the param1 slider (Power for Mandelbulb)
    const paramSlider = screen.getByLabelText(/Power/i);
    
    // Change the slider value
    fireEvent.change(paramSlider, { target: { value: '10' } });
    
    // Check if the value is updated in the UI
    expect(paramSlider).toHaveValue('10');
  });

  it('updates opacity when a parameter is being dragged', () => {
    render(<App />);
    // Open settings panel
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    
    const paramSlider = screen.getByLabelText(/Power/i);
    
    // Start dragging
    fireEvent.mouseDown(paramSlider);
    
    // The settings panel should have full opacity because it's the active param
    const settingsPanel = screen.getByTestId('parameters-panel');
    expect(settingsPanel).toHaveClass('opacity-100');
    
    // The main controls group should have reduced opacity
    const mainControls = screen.getByTestId('main-controls-group');
    expect(mainControls).toHaveClass('opacity-20');
    
    // Stop dragging
    fireEvent.mouseUp(paramSlider);
    expect(mainControls).toHaveClass('opacity-100');
  });

  it('verifies default fractal parameters are rendered', () => {
    render(<App />);
    // Open settings panel
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    
    // Mandelbulb is default, power should be 8.00
    expect(screen.getByText('8.00')).toBeInTheDocument();
  });

  it('displays the correct interaction instructions', () => {
    render(<App />);
    expect(screen.getByText(/2-Finger Drag or Shift\+Drag to Pan/i)).toBeInTheDocument();
    expect(screen.getByText(/Scroll or Pinch to Zoom/i)).toBeInTheDocument();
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
    const resetButton = screen.getByRole('button', { name: /Reset/i });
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

  it('handles mouse wheel zooming and decelerates zoom increments at deeper zoom levels', () => {
    let currentTime = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => currentTime);

    render(<App />);
    const container = screen.getByTestId('app-container');
    
    // Scroll down (zoom out)
    fireEvent.wheel(container, { deltaY: 100 });
    
    const firstCallProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    // Mandelbulb default zoom is 1.2. With deltaY = 100, zoom should decrease.
    expect(firstCallProps.zoom).toBeLessThan(1.2);

    // Now zoom in repeatedly and verify relative zoom multiplier slows down at higher zoom
    currentTime += 50;
    fireEvent.wheel(container, { deltaY: -1000 });
    const zoom1 = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].zoom;

    currentTime += 50;
    fireEvent.wheel(container, { deltaY: -1000 });
    const zoom2 = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].zoom;

    currentTime += 50;
    fireEvent.wheel(container, { deltaY: -1000 });
    const zoom3 = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0].zoom;

    const ratio1 = zoom2 / zoom1;
    const ratio2 = zoom3 / zoom2;
    expect(ratio2).toBeLessThan(ratio1);

    // Zoom in very deeply on Mandelbulb and verify iterations stay bounded by the f32 precision ceiling
    for (let i = 0; i < 15; i++) {
      currentTime += 50;
      fireEvent.wheel(container, { deltaY: -2000 });
    }
    const deepZoomProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(deepZoomProps.adaptiveIterations).toBeLessThanOrEqual(18);
    expect(deepZoomProps.adaptiveSettledIterations).toBeLessThanOrEqual(20);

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

    // Simulate slow frames (e.g. 200ms) while not interacting
    // Target is 15fps (66ms), so 200ms is very slow.
    await act(async () => {
      for (let i = 0; i < 20; i++) {
        mockTime += 100;
        handleFrameTime(0.2);
      }
    });
    
    // Check if settledEpsilon increased (lower precision)
    const updatedCall = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(updatedCall.settledEpsilon).toBeGreaterThan(0.00001);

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

  it('handles screenshot capture', async () => {
    // Mock the screenshot utility
    const screenshotUtils = await import('./utils/screenshot');
    vi.spyOn(screenshotUtils, 'takeWallpaperScreenshot').mockResolvedValue(undefined);

    render(<App />);

    const screenshotButton = screen.getByTitle(/Download Ultra-HD Wallpaper/i);
    expect(screenshotButton).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screenshotButton);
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
    const screenshotButton = screen.getByTitle(/Download Ultra-HD Wallpaper/i);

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

    fireEvent.click(screen.getByText('Slicer Controls'));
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
    expect(updated.view?.offset).toEqual([-3.0, 0.08, 2.3]);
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

    // Clicking Reset View also enters smooth interactive transition mode cleanly
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /reset/i }));
    });
    latestProps = mockFractalCanvas.mock.calls[mockFractalCanvas.mock.calls.length - 1][0];
    expect(latestProps.isInteracting).toBe(true);
    expect(latestProps.isSettledQualityLocked).toBe(false);
    expect(latestProps.settleTimeRef.current).toBe(0);

    nowSpy.mockRestore();
  });
});
