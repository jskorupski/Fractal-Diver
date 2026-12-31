/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import { memo, useEffect, useId, useRef, useState } from 'react';
import { FRACTAL_DEFINITIONS } from '../fractals/catalog';
import { Icon, type IconName } from './Icons';

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
}

type GuideRow = readonly [string, string, IconName, (readonly string[])?];

const FRACTAL_COUNT = FRACTAL_DEFINITIONS.length;

const DESKTOP_SECTIONS: readonly { title: string; wide?: boolean; items: readonly GuideRow[] }[] = [
  {
    title: 'Inspect & Zoom',
    items: [
      ['Orbit / Rotate', 'Drag canvas (default mode)', 'orbit'],
      ['Pan View', 'Right-drag or Shift+drag', 'pan'],
      ['Zoom In / Out', 'Scroll or step 1× (to 10¹³×)', 'zoomIn', ['+', '-']],
      ['Dive to Surface', 'Double-click any detail', 'dive'],
      ['Fit View', 'Frame camera cleanly (keeps Slice)', 'fit', ['F', '0']],
    ],
  },
  {
    title: 'Fly Mode & Cross-Section',
    items: [
      ['Toggle Fly Mode', 'Drag looks 360° · rail swaps to Fwd/Back', 'flyMode', ['M']],
      ['Fly Forward / Back', 'Hold Fwd/Back or glide through walls', 'fly', ['W', 'S']],
      ['Strafe Sideways', 'Slide left or right along view', 'pan', ['A', 'D']],
      ['Barrel Roll', 'Bank camera CCW / CW', 'orbit', ['Q', 'E']],
      ['Slice & View Peel', 'Cut X/Y/Z or peel front layers', 'slice', ['X']],
    ],
  },
  {
    title: 'History, Worlds & Tools',
    wide: true,
    items: [
      ['Undo / Redo View', 'Step cleanly back & forward', 'undo', ['⌘Z', '⌘⇧Z']],
      ['Switch World', `Jump directly across all ${FRACTAL_COUNT} forms`, 'fit', ['1', String(FRACTAL_COUNT)]],
      ['Sculpt Parameters', 'Tune geometry & live palette', 'sculpt', ['P']],
      ['Hide UI / Telemetry', 'Clean view or live metrics', 'camera', ['H', '⌥D']],
      ['Save & Share', 'Copy #v= link or save wallpaper', 'camera'],
    ],
  },
];

const TOUCH_SECTIONS: readonly { title: string; wide?: boolean; items: readonly GuideRow[] }[] = [
  {
    title: 'Touch Gestures',
    items: [
      ['Orbit or 360° Look', '1-finger drag (Looks in Fly mode)', 'orbit'],
      ['Pan / Strafe', '2-finger drag', 'pan'],
      ['Zoom / Resize', '2-finger pinch or + / − buttons', 'zoomIn'],
      ['Dive to Detail', 'Double-tap any surface', 'dive'],
      ['Step Out 1×', '2-finger tap or − button', 'touch'],
    ],
  },
  {
    title: 'On-Screen Controls',
    items: [
      ['Fly Mode (Fwd / Back)', 'Tap Fly to switch +/− into thrusters', 'flyMode'],
      ['Frame View', 'Tap Fit to re-center camera', 'fit'],
      ['Slice & View Peel', 'Cut X/Y/Z or peel front layers', 'slice'],
      ['Undo / Redo View', 'Step back or forward at bottom', 'undo'],
      ['Save & Share', 'Camera button (top) · Share in ⋯', 'camera'],
    ],
  },
];

export const HelpDialog = memo(function HelpDialog({ open, onClose }: HelpDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [mode, setMode] = useState<'desktop' | 'touch'>(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
      ? 'touch'
      : 'desktop',
  );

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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = dialog.open && isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && dialog.open && isOutside(e)) dialog.close();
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
    if (dialogRef.current) dialogRef.current.returnValue = '';
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prev && prev.isConnected && typeof prev.focus === 'function') prev.focus();
    onCloseRef.current();
  };

  const sections = open ? (mode === 'desktop' ? DESKTOP_SECTIONS : TOUCH_SECTIONS) : null;

  return (
    <dialog
      ref={dialogRef}
      data-testid="help-dialog"
      aria-labelledby={titleId}
      onClose={handleClose}
      className="help-dialog"
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      {sections && (
        <div className="fd-panel-scroll fd-surface-dialog fd-ink overflow-y-auto max-h-[85dvh]">
          <div className="fd-plate-head sticky flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="flex flex-col gap-0.5">
              <h2 id={titleId} className="font-serif text-2xl font-normal leading-tight fd-ink">
                Navigation Guide
              </h2>
              <p className="fd-sup-safe text-xs fd-muted">
                6-DoF real-time exploration up to 10<sup>13</sup>× depth
              </p>
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <div role="group" aria-label="Input mode" className="fd-seg">
                {(['desktop', 'touch'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    className={`fd-focus fd-pill-btn min-h-9 sm:min-h-8 px-3 text-[11px] ${
                      mode === m ? 'fd-accent-pill' : 'fd-muted'
                    }`}
                  >
                    {m === 'desktop' ? 'Mouse & Keys' : 'Touch'}
                  </button>
                ))}
              </div>

              <form method="dialog">
                <button
                  ref={closeBtnRef}
                  type="submit"
                  aria-label="Close navigation guide"
                  className="fd-focus fd-close-btn w-11 h-11 sm:w-9 sm:h-9"
                >
                  <Icon name="close" size={15} />
                </button>
              </form>
            </div>
          </div>

          <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-5">
            {sections.map((section) => (
              <section
                key={section.title}
                className={`flex flex-col gap-2.5 ${section.wide ? 'sm:col-span-2' : ''}`}
              >
                <h3 className="text-[11px] font-semibold uppercase tracking-widest fd-accent-text border-b fd-border-soft pb-1.5">
                  {section.title}
                </h3>
                <dl className="flex flex-col gap-2">
                  {section.items.map(([action, detail, icon, keys]) => (
                    <div
                      key={action}
                      className={`flex flex-col items-start gap-1 py-1 ${
                        section.wide ? 'sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-0.5' : ''
                      }`}
                    >
                      <dt className="flex items-center gap-2.5 min-w-0">
                        <span aria-hidden="true" className="fd-guide-icon">
                          <Icon name={icon} size={14} />
                        </span>
                        <span className="text-xs font-medium fd-ink">{action}</span>
                      </dt>
                      <dd
                        className={`flex flex-wrap items-center gap-1.5 pl-9 text-xs fd-muted min-w-0 ${
                          section.wide ? 'sm:pl-0 sm:justify-end sm:text-right' : ''
                        }`}
                      >
                        <span>{detail}</span>
                        {keys?.map((k) => (
                          <kbd key={k} className="fd-kbd">{k}</kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>

          <div className="px-5 py-3 border-t fd-border-soft fd-help-foot flex flex-wrap items-center justify-between gap-2 text-[11px] fd-subtle">
            <span>
              {mode === 'desktop'
                ? 'Touchscreens: 1-finger orbit · 2-finger pan/pinch · 2-finger tap to surface'
                : `Shortcuts: 1–${FRACTAL_COUNT} worlds · X slice/peel · P sculpt · WASD fly · ? guide`}
            </span>
            <span className="inline-flex items-center gap-1.5">
              Press <kbd className="fd-kbd">?</kbd> or <kbd className="fd-kbd">Esc</kbd>
            </span>
          </div>
        </div>
      )}
    </dialog>
  );
});
