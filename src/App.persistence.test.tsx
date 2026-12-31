import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import App from './App';
import FractalCanvas from './components/FractalCanvas';
import { clampRenderConfig } from './renderConfig/types';
import { PWA_RELOAD_VIEW_STORAGE_KEY } from './utils/pwa';
import { encodeViewHash } from './utils/viewHistory';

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

const mockFractalCanvas = FractalCanvas as any;

describe('App Persistence, #v= Boot & Share Affordances', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('boots synchronously from #v= URL hash (including RenderConfig), updates on hashchange, and handles Share modes', async () => {
    const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.45, 0.2)).normalize();
    const customRc = clampRenderConfig({
      lighting: { keyIntensity: 1.45 },
      flags: { fogEnabled: false },
    });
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
      renderConfig: customRc,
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
      expect(initialProps.adaptiveIterations).toBe(26);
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
      expect(window.__FRACTAL_DIVER_DEBUG__!.getState().renderConfig).toEqual(customRc);

      const scaleReadout = screen.getByTestId('scale-readout');
      expect(scaleReadout.textContent).toContain('1.0×10');
      expect(scaleReadout.querySelector('sup')?.textContent).toBe('7');

      const shareBtn = screen.getByRole('button', { name: /share view link/i });
      await act(async () => {
        fireEvent.click(shareBtn);
      });
      expect(nativeShareMock).not.toHaveBeenCalled();
      expect(writeTextMock).toHaveBeenCalledTimes(1);
      expect(writeTextMock.mock.calls[0][0]).toContain('#v=');
      expect(writeTextMock.mock.calls[0][0]).not.toContain('utm_source');
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Copied');

      // hashchange restores Julia + enables Undo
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
      expect(screen.getByTestId('undo-btn')).toHaveAttribute('aria-disabled', 'false');

      // Booting directly into Mandelbulb interior displays Inside caption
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

      // Standalone PWA mode preserves empty hash & touch mode uses navigator.share
      window.history.replaceState(null, '', '/');
      isStandaloneMock = true;
      isCoarseMock = true;
      await act(async () => {
        fireEvent.click(screen.getByTestId('share-button'));
      });
      expect(nativeShareMock).toHaveBeenCalledTimes(1);
      expect(window.location.hash).toBe('');
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Shared');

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

  it('shows compact copy-link fallback popover on clipboard failure and restores PWA sessionStorage view', async () => {
    const savedHash = encodeViewHash(4, {
      position: [0.2, 0.1, -12],
      focusDist: 12,
      rotation: [0, 0, 0, 1],
      parameters: { qualityOffset: 0, param1: 2.1, param2: 0.2, param3: 1.0 },
      slicer: { enabled: false, axis: 2, offset: 0 },
    });
    window.sessionStorage.setItem(PWA_RELOAD_VIEW_STORAGE_KEY, savedHash);

    const origShareDesc = Object.getOwnPropertyDescriptor(navigator, 'share');
    const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    delete (navigator as unknown as Record<string, unknown>).share;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    const origExecCommand = (document as unknown as { execCommand?: unknown }).execCommand;
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn().mockReturnValue(false);
    vi.useFakeTimers();

    try {
      render(<App />);
      expect(window.__FRACTAL_DIVER_DEBUG__!.getState().fractalType).toBe(4);
      expect(window.sessionStorage.getItem(PWA_RELOAD_VIEW_STORAGE_KEY)).toBeNull();

      const shareBtn = screen.getByRole('button', { name: /share view link/i });
      await act(async () => {
        fireEvent.click(shareBtn);
      });
      expect(shareBtn.textContent).toContain('Link Ready');
      expect(screen.getByTestId('share-status-bubble').textContent).toContain('Copy failed');

      const urlInput = screen.getByRole('textbox', { name: /shareable view url/i }) as HTMLInputElement;
      expect(urlInput.readOnly).toBe(true);
      expect(urlInput.value).toContain('#v=');

      await act(async () => {
        fireEvent.keyDown(window, { key: 'Escape' });
      });
      expect(screen.queryByTestId('share-fallback-popover')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(2005);
      });
      expect(shareBtn.textContent).toContain('Share');
      expect(screen.queryByTestId('share-status-bubble')).toBeNull();
    } finally {
      vi.useRealTimers();
      (document as unknown as { execCommand?: unknown }).execCommand = origExecCommand;
      if (origClipboardDesc) Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
      else delete (navigator as unknown as Record<string, unknown>).clipboard;
      if (origShareDesc) Object.defineProperty(navigator, 'share', origShareDesc);
    }
  });
});
