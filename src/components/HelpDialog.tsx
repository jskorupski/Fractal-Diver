/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
}

const GUIDE_SECTIONS: readonly {
  title: string;
  items: readonly (readonly [string, string])[];
}[] = [
  {
    title: 'Explore & Zoom',
    items: [
      ['Orbit / Rotate', 'Drag or 1-finger drag'],
      ['Pan View', 'Right-drag, Shift+drag, or 2-finger drag'],
      ['Zoom In / Out', 'Scroll wheel or 2-finger pinch'],
      ['Dive Feature', 'Double-click or double-tap'],
      ['Surface / Overview', '− button / 2-finger tap / Alt+Dbl-click (-, [, 0)'],
    ],
  },
  {
    title: 'Inside & Flight',
    items: [
      ['Step Inside / Next', 'Portal →] button, I, or Shift+Dbl-click'],
      ['Slicer as Doorway', 'Step Inside while Slicer active'],
      ['Fly Through Walls', 'W / S or ↑ / ↓ keys'],
      ['Barrel Roll', 'Q / E keys'],
      ['Look in Place (360°)', 'Alt+drag while Inside'],
    ],
  },
  {
    title: 'Tools & History',
    items: [
      ['Step Back History', 'Step Back button, Backspace, or Alt+←'],
      ['Slice Cross-Section', 'Slicer toggle + X / Y / Z offset'],
      ['Share Link', 'Top-right Share button (URL hash)'],
      ['4K Wallpaper', 'Bottom toolbar Camera icon'],
      ['Navigation Guide', '? key or ? button'],
    ],
  },
];

/**
 * Native `<dialog>` modal Navigation Guide (`closedby="any"` + Safari light-dismiss fallback),
 * keeping the viewport unobstructed while providing complete touch/desktop control discovery.
 */
export function HelpDialog({ open, onClose }: HelpDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        const active = document.activeElement;
        previousFocusRef.current =
          active instanceof HTMLElement && !dialog.contains(active) ? active : null;
        dialog.showModal();
        closeBtnRef.current?.focus();
      }
    } else if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback light-dismiss for browsers without native `<dialog closedby>` support
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = dialog.open && isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && dialog.open && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    const onPointerCancel = () => {
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    dialog.addEventListener('pointercancel', onPointerCancel);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
      dialog.removeEventListener('pointercancel', onPointerCancel);
    };
  }, []);

  const handleClose = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      prev.focus();
    }
    onCloseRef.current();
  };

  return (
    <dialog
      ref={dialogRef}
      data-testid="help-dialog"
      aria-labelledby={titleId}
      onClose={handleClose}
      className="help-dialog"
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="fd-panel-scroll bg-black/85 backdrop-blur-2xl border border-cyan-500/40 rounded-xl shadow-[0_0_40px_rgba(6,182,212,0.25)] text-white overflow-y-auto max-h-[85dvh] font-mono">
        <div className="sticky top-0 z-10 bg-black/95 backdrop-blur-2xl flex items-center justify-between px-5 py-3 border-b border-cyan-500/20">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-cyan-400" />
            <h2
              id={titleId}
              className="text-xs sm:text-sm font-bold uppercase tracking-[0.2em] text-cyan-300"
            >
              Navigation Guide
            </h2>
          </div>
          <form method="dialog">
            <button
              ref={closeBtnRef}
              type="submit"
              aria-label="Close navigation guide"
              className="flex items-center justify-center w-11 h-11 sm:w-9 sm:h-9 rounded-lg border border-white/20 hover:border-cyan-400/50 text-white/90 hover:text-cyan-300 hover:bg-cyan-500/15 transition-colors cursor-pointer focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-cyan-400"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </form>
        </div>

        <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-[11px]">
          {GUIDE_SECTIONS.map((section) => (
            <section
              key={section.title}
              className={`flex flex-col gap-2 ${
                section.title === 'Tools & History' ? 'sm:col-span-2' : ''
              }`}
            >
              <h3 className="text-[10px] uppercase tracking-[0.2em] text-cyan-400/80 border-b border-cyan-500/15 pb-1">
                {section.title}
              </h3>
              <dl className="flex flex-col gap-1.5">
                {section.items.map(([action, binding]) => (
                  <div key={action} className="flex items-baseline justify-between gap-3">
                    <dt className="text-white/90 font-medium">{action}</dt>
                    <dd className="text-cyan-300/85 text-right">{binding}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </dialog>
  );
}
