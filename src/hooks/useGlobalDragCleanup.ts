/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect, useRef, useState } from 'react';

interface UseGlobalDragCleanupOptions {
  onDragEndRef: React.MutableRefObject<(() => void) | null>;
}

/**
 * Tracks HUD slider drag state (`isDragging`, `draggingParam`), clears stuck drags on global
 * pointer release / window blur / tab hide, and invokes `onDragEndRef` when a drag finishes.
 */
export function useGlobalDragCleanup({ onDragEndRef }: UseGlobalDragCleanupOptions) {
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [draggingParam, setDraggingParam] = useState<string | null>(null);
  const prevIsDraggingRef = useRef<boolean>(false);

  useEffect(() => {
    const wasDragging = prevIsDraggingRef.current;
    prevIsDraggingRef.current = isDragging;
    if (wasDragging && !isDragging) {
      onDragEndRef.current?.();
    }
  }, [isDragging, onDragEndRef]);

  useEffect(() => {
    if (draggingParam === null && !isDragging) return;
    const clearDragState = (ev?: Event) => {
      if (
        ev &&
        (ev.type === 'touchend' || ev.type === 'touchcancel') &&
        'touches' in ev &&
        ((ev as TouchEvent).touches?.length ?? 0) > 0
      ) {
        return;
      }
      if (
        ev &&
        (ev.type === 'pointerup' || ev.type === 'pointercancel') &&
        'isPrimary' in ev &&
        (ev as PointerEvent).isPrimary === false
      ) {
        return;
      }
      setIsDragging(false);
      setDraggingParam(null);
    };
    const clearOnHidden = () => {
      if (document.hidden) clearDragState();
    };
    const winEvents = [
      'pointerup',
      'pointercancel',
      'mouseup',
      'contextmenu',
      'touchend',
      'touchcancel',
      'blur',
    ] as const;
    for (const ev of winEvents) window.addEventListener(ev, clearDragState);
    document.addEventListener('visibilitychange', clearOnHidden);
    return () => {
      for (const ev of winEvents) window.removeEventListener(ev, clearDragState);
      document.removeEventListener('visibilitychange', clearOnHidden);
    };
  }, [draggingParam, isDragging]);

  return {
    isDragging,
    setIsDragging,
    draggingParam,
    setDraggingParam,
  };
}
