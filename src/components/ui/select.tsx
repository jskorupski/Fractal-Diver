/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

interface SelectContextValue {
  value: string;
  onValueChange?: (value: string) => void;
  open: boolean;
  setOpen: (next: boolean) => void;
  listboxId: string;
  triggerId: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  spaceActiveInListRef: React.MutableRefObject<boolean>;
}

const SelectContext = React.createContext<SelectContextValue | null>(null);

function useSelectContext(component: string): SelectContextValue {
  const ctx = React.useContext(SelectContext);
  if (!ctx) {
    throw new Error(`${component} must be used within <Select>`);
  }
  return ctx;
}

interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children: React.ReactNode;
}

/**
 * Root state provider for the accessible Select combobox/listbox control.
 */
function Select({ value: controlledValue, defaultValue = '', onValueChange, children }: SelectProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
  const [open, setOpen] = React.useState(false);
  const listboxId = React.useId();
  const triggerId = React.useId();
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const spaceActiveInListRef = React.useRef(false);

  const value = controlledValue !== undefined ? controlledValue : uncontrolledValue;
  const handleValueChange = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) {
        setUncontrolledValue(next);
      }
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );

  React.useEffect(() => {
    if (!open) return;
    const handleOutsidePointer = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) {
        return;
      }
      spaceActiveInListRef.current = false;
      setOpen(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointer, true);
    document.addEventListener('mousedown', handleOutsidePointer, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer, true);
      document.removeEventListener('mousedown', handleOutsidePointer, true);
    };
  }, [open]);

  const ctx = React.useMemo<SelectContextValue>(
    () => ({
      value,
      onValueChange: handleValueChange,
      open,
      setOpen,
      listboxId,
      triggerId,
      triggerRef,
      contentRef,
      spaceActiveInListRef,
    }),
    [value, handleValueChange, open, listboxId, triggerId],
  );

  return <SelectContext.Provider value={ctx}>{children}</SelectContext.Provider>;
}

/**
 * Displays the currently selected value inside the select trigger.
 */
function SelectValue({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="select-value"
      className={cn('line-clamp-1 flex flex-1 items-center gap-1.5 text-left', className)}
      {...props}
    />
  );
}

interface SelectTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'sm' | 'default';
}

/**
 * Combobox trigger button that toggles the option listbox popup.
 */
function SelectTrigger({
  size: _size,
  className,
  children,
  onClick,
  onKeyDown,
  ...props
}: SelectTriggerProps) {
  const { open, setOpen, listboxId, triggerId, triggerRef, spaceActiveInListRef } =
    useSelectContext('SelectTrigger');

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    onClick?.(e);
    if (!e.defaultPrevented && !props.disabled) {
      spaceActiveInListRef.current = false;
      setOpen(!open);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || props.disabled) return;
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      spaceActiveInListRef.current = false;
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      spaceActiveInListRef.current = false;
      setOpen(true);
    }
  };

  return (
    <button
      ref={triggerRef}
      id={props.id ?? triggerId}
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-haspopup="listbox"
      aria-controls={open ? listboxId : undefined}
      data-slot="select-trigger"
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        'flex items-center justify-between gap-1.5 rounded-lg whitespace-nowrap outline-none select-none focus-visible:outline-1 focus-visible:outline-cyan-400/70 focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon aria-hidden="true" className="pointer-events-none size-4 text-muted-foreground" />
    </button>
  );
}

/**
 * Portal listbox container automatically flipped to stay strictly within viewport bounds.
 */
function SelectContent({
  className,
  children,
  style,
  onKeyDown,
  onKeyUp,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const {
    value,
    onValueChange,
    open,
    setOpen,
    listboxId,
    triggerId,
    triggerRef,
    contentRef,
    spaceActiveInListRef,
  } = useSelectContext('SelectContent');

  const [posStyle, setPosStyle] = React.useState<React.CSSProperties>({
    position: 'fixed',
    left: 8,
    bottom: 8,
    minWidth: 144,
  });

  const getOptionElements = React.useCallback(() => {
    return Array.from(
      contentRef.current?.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])') ?? [],
    );
  }, [contentRef]);

  const updatePosition = React.useCallback(() => {
    const trigger = triggerRef.current;
    const popup = contentRef.current;
    if (!trigger || !popup) return;

    const triggerRect = trigger.getBoundingClientRect();
    const popupRect = popup.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const margin = 8;
    const gap = 4;

    const rawSpaceAbove = triggerRect.top - margin - gap;
    const rawSpaceBelow = vh - triggerRect.bottom - margin - gap;
    const spaceAbove = Math.max(48, rawSpaceAbove);
    const spaceBelow = Math.max(48, rawSpaceBelow);
    const openAbove = rawSpaceAbove > rawSpaceBelow && rawSpaceBelow < 260;

    const minWidth = Math.max(144, triggerRect.width);
    const maxWidth = Math.max(144, vw - margin * 2);
    const measuredWidth = Math.max(minWidth, popupRect.width || minWidth);
    const left = Math.max(margin, Math.min(triggerRect.left, vw - measuredWidth - margin));

    const nextStyle: React.CSSProperties = openAbove
      ? {
          position: 'fixed',
          left,
          bottom: Math.max(margin, vh - triggerRect.top + gap),
          top: 'auto',
          minWidth,
          maxWidth,
          maxHeight: spaceAbove,
        }
      : {
          position: 'fixed',
          left,
          top: Math.max(margin, triggerRect.bottom + gap),
          bottom: 'auto',
          minWidth,
          maxWidth,
          maxHeight: spaceBelow,
        };

    setPosStyle((prev) =>
      prev.left === nextStyle.left &&
      prev.top === nextStyle.top &&
      prev.bottom === nextStyle.bottom &&
      prev.minWidth === nextStyle.minWidth &&
      prev.maxWidth === nextStyle.maxWidth &&
      prev.maxHeight === nextStyle.maxHeight
        ? prev
        : nextStyle,
    );
  }, [contentRef, triggerRef]);

  const focusOption = React.useCallback((opt: HTMLElement | null | undefined) => {
    if (!opt) return;
    opt.focus({ preventScroll: true });
    if (typeof opt.scrollIntoView === 'function') {
      opt.scrollIntoView({ block: 'nearest' });
    }
  }, []);

  React.useLayoutEffect(() => {
    if (!open) return;
    updatePosition();

    const options = getOptionElements();
    const selectedOpt =
      options.find((opt) => opt.dataset.value === value) ?? options[0] ?? null;
    focusOption(selectedOpt);

    const handleWindowScroll = (ev: Event) => {
      if (ev.target instanceof Node && contentRef.current?.contains(ev.target)) {
        return;
      }
      updatePosition();
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', handleWindowScroll, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', handleWindowScroll, true);
    };
  }, [open, value, contentRef, focusOption, getOptionElements, updatePosition]);

  if (!open) return null;

  const commitActiveOption = () => {
    const active = document.activeElement as HTMLElement | null;
    const val = active?.dataset?.value;
    if (val !== undefined && active?.getAttribute('aria-disabled') !== 'true') {
      onValueChange?.(val);
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const options = getOptionElements();
    if (e.key === 'Escape') {
      e.preventDefault();
      spaceActiveInListRef.current = false;
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      spaceActiveInListRef.current = false;
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      if (options.length === 0) return;
      const currentIdx = options.indexOf(document.activeElement as HTMLElement);
      let nextIdx = 0;
      if (e.key === 'ArrowDown') {
        nextIdx = currentIdx < 0 ? 0 : Math.min(options.length - 1, currentIdx + 1);
      } else if (e.key === 'ArrowUp') {
        nextIdx = currentIdx < 0 ? options.length - 1 : Math.max(0, currentIdx - 1);
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = options.length - 1;
      }
      focusOption(options[nextIdx]);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commitActiveOption();
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      spaceActiveInListRef.current = true;
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyUp?.(e);
    if (e.defaultPrevented) return;
    if (e.key === ' ' && spaceActiveInListRef.current) {
      e.preventDefault();
      spaceActiveInListRef.current = false;
      commitActiveOption();
    }
  };

  const triggerAriaLabel = triggerRef.current?.getAttribute('aria-label') ?? undefined;
  const resolvedAriaLabel = props['aria-label'] ?? triggerAriaLabel;
  const resolvedAriaLabelledBy =
    props['aria-labelledby'] ?? (resolvedAriaLabel ? undefined : triggerRef.current?.id || triggerId);

  const listbox = (
    <div
      ref={contentRef}
      id={listboxId}
      role="listbox"
      aria-label={resolvedAriaLabel}
      aria-labelledby={resolvedAriaLabelledBy}
      tabIndex={-1}
      data-slot="select-content"
      style={{ ...posStyle, ...style }}
      className={cn(
        'fixed z-50 overflow-x-hidden overflow-y-auto rounded-lg p-1 shadow-md ring-1 ring-foreground/10 outline-none',
        className,
      )}
      {...props}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
    >
      {children}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(listbox, document.body) : null;
}

interface SelectItemProps extends React.HTMLAttributes<HTMLDivElement> {
  value: string;
  disabled?: boolean;
}

/**
 * Individual selectable option inside `<SelectContent>`.
 */
function SelectItem({
  value,
  disabled = false,
  className,
  children,
  onClick,
  onMouseMove,
  ...props
}: SelectItemProps) {
  const { value: selectedValue, onValueChange, setOpen, triggerRef, spaceActiveInListRef } =
    useSelectContext('SelectItem');
  const isSelected = selectedValue === value;

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    onClick?.(e);
    if (!e.defaultPrevented && !disabled) {
      spaceActiveInListRef.current = false;
      onValueChange?.(value);
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    onMouseMove?.(e);
    if (!disabled && document.activeElement !== e.currentTarget) {
      e.currentTarget.focus({ preventScroll: true });
    }
  };

  return (
    <div
      role="option"
      data-slot="select-item"
      data-value={value}
      aria-selected={isSelected}
      aria-disabled={disabled ? 'true' : undefined}
      data-disabled={disabled ? '' : undefined}
      tabIndex={disabled ? undefined : -1}
      onClick={handleClick}
      onMouseMove={handleMouseMove}
      className={cn(
        'relative flex w-full items-center gap-1.5 rounded-md pr-8 pl-1.5 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
        className,
      )}
      {...props}
    >
      <span className="flex flex-1 shrink-0 items-center gap-2 whitespace-nowrap">{children}</span>
      {isSelected && (
        <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
          <CheckIcon aria-hidden="true" className="pointer-events-none size-4" />
        </span>
      )}
    </div>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue };
