/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGlobalDragCleanup } from './useGlobalDragCleanup';

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => hidden,
  });
}

describe('useGlobalDragCleanup', () => {
  afterEach(() => {
    setDocumentHidden(false);
    vi.restoreAllMocks();
  });

  it('invokes onDragEndRef only on isDragging true -> false transitions', () => {
    const onDragEnd = vi.fn();
    const onDragEndRef = { current: onDragEnd };
    const { result } = renderHook(() => useGlobalDragCleanup({ onDragEndRef }));

    expect(onDragEnd).not.toHaveBeenCalled();

    act(() => {
      result.current.setIsDragging(true);
      result.current.setDraggingParam('param1');
    });
    expect(onDragEnd).not.toHaveBeenCalled();

    act(() => {
      result.current.setIsDragging(true);
    });
    expect(onDragEnd).not.toHaveBeenCalled();

    act(() => {
      result.current.setIsDragging(false);
    });
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.setIsDragging(false);
    });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('clears drag state on every global abort event', () => {
    const events = [
      'pointerup',
      'pointercancel',
      'mouseup',
      'contextmenu',
      'touchend',
      'touchcancel',
      'blur',
    ] as const;

    const onDragEnd = vi.fn();
    const { result } = renderHook(() =>
      useGlobalDragCleanup({ onDragEndRef: { current: onDragEnd } }),
    );

    for (const evName of events) {
      act(() => {
        result.current.setIsDragging(true);
        result.current.setDraggingParam('param2');
      });
      act(() => {
        window.dispatchEvent(new Event(evName));
      });
      expect(result.current.isDragging, `expected ${evName} to clear isDragging`).toBe(false);
      expect(result.current.draggingParam, `expected ${evName} to clear draggingParam`).toBeNull();
    }
    expect(onDragEnd).toHaveBeenCalledTimes(events.length);
  });

  it('ignores non-final multi-touch lifts and secondary pointers while clearing on primary/final release', () => {
    const onDragEnd = vi.fn();
    const { result } = renderHook(() =>
      useGlobalDragCleanup({ onDragEndRef: { current: onDragEnd } }),
    );

    act(() => {
      result.current.setIsDragging(true);
      result.current.setDraggingParam('offset');
    });

    // Secondary touch lifted while primary finger still down -> must NOT cancel
    for (const touchEv of ['touchend', 'touchcancel'] as const) {
      const ev = new Event(touchEv);
      Object.defineProperty(ev, 'touches', { value: [{ clientX: 10, clientY: 10 }] });
      act(() => {
        window.dispatchEvent(ev);
      });
      expect(result.current.isDragging).toBe(true);
      expect(result.current.draggingParam).toBe('offset');
    }

    // Secondary pointer release -> must NOT cancel
    for (const ptrEv of ['pointerup', 'pointercancel'] as const) {
      const ev = new Event(ptrEv);
      Object.defineProperty(ev, 'isPrimary', { value: false });
      act(() => {
        window.dispatchEvent(ev);
      });
      expect(result.current.isDragging).toBe(true);
      expect(result.current.draggingParam).toBe('offset');
    }
    expect(onDragEnd).not.toHaveBeenCalled();

    // Primary pointerup clears drag
    const primaryUp = new Event('pointerup');
    Object.defineProperty(primaryUp, 'isPrimary', { value: true });
    act(() => {
      window.dispatchEvent(primaryUp);
    });
    expect(result.current.isDragging).toBe(false);
    expect(result.current.draggingParam).toBeNull();
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    // Final touchend (touches.length === 0) clears drag
    act(() => {
      result.current.setIsDragging(true);
      result.current.setDraggingParam('offset');
    });
    const lastTouchEnd = new Event('touchend');
    Object.defineProperty(lastTouchEnd, 'touches', { value: [] });
    act(() => {
      window.dispatchEvent(lastTouchEnd);
    });
    expect(result.current.isDragging).toBe(false);
    expect(result.current.draggingParam).toBeNull();
  });

  it('clears on visibilitychange only when document.hidden is true and detaches listeners on unmount', () => {
    const onDragEnd = vi.fn();
    const removeWinSpy = vi.spyOn(window, 'removeEventListener');
    const removeDocSpy = vi.spyOn(document, 'removeEventListener');
    const { result, unmount } = renderHook(() =>
      useGlobalDragCleanup({ onDragEndRef: { current: onDragEnd } }),
    );

    act(() => {
      result.current.setIsDragging(true);
      result.current.setDraggingParam('param3');
    });

    // Visible tab -> no-op
    setDocumentHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.isDragging).toBe(true);
    expect(result.current.draggingParam).toBe('param3');

    // Hidden tab -> clears drag
    setDocumentHidden(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.isDragging).toBe(false);
    expect(result.current.draggingParam).toBeNull();
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    // Active drag unmounted -> removes all listeners cleanly
    act(() => {
      result.current.setIsDragging(true);
    });
    unmount();
    expect(removeWinSpy).toHaveBeenCalledWith('blur', expect.any(Function));
    expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });
});
