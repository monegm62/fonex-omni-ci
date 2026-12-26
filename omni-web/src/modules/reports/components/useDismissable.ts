import { useEffect, useRef, type RefObject } from 'react';

interface DismissableRefs<C extends HTMLElement, T extends HTMLElement> {
  /** Wraps the trigger and the popover; clicks outside it dismiss. */
  containerRef: RefObject<C | null>;
  /** The control that opened the popover; focus returns here on Escape. */
  triggerRef: RefObject<T | null>;
}

/**
 * Shared dismiss behaviour for report popovers and menus (work order R8
 * F7): a click outside closes it, and Escape closes ONLY this popover —
 * the key event is stopped before it reaches an enclosing dialog — then
 * returns focus to the trigger.
 */
export function useDismissable<
  C extends HTMLElement = HTMLDivElement,
  T extends HTMLElement = HTMLButtonElement,
>(open: boolean, onDismiss: () => void): DismissableRefs<C, T> {
  const containerRef = useRef<C | null>(null);
  const triggerRef = useRef<T | null>(null);
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!open) return undefined;

    function onPointerDown(event: MouseEvent): void {
      const container = containerRef.current;
      if (container && !container.contains(event.target as Node)) onDismissRef.current();
    }

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onDismissRef.current();
      triggerRef.current?.focus();
    }

    // Capture phase: runs before any dialog's own Escape handler.
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return { containerRef, triggerRef };
}

/**
 * Keyboard behaviour of a `role="menu"` popover (R8 review): focus moves to
 * the first item when it opens, ArrowDown / ArrowUp / Home / End move between
 * the items, and Tab closes it (focus then continues from the trigger).
 */
export function useMenuKeyboard<C extends HTMLElement>(
  open: boolean,
  containerRef: RefObject<C | null>,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const container = containerRef.current;
    if (!container) return undefined;
    const menuItems = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
    menuItems()[0]?.focus();

    function onKeyDown(event: KeyboardEvent): void {
      const items = menuItems();
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      let next: number | null = null;
      if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
      else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      else if (event.key === 'Tab') {
        onCloseRef.current();
        return;
      }
      if (next === null) return;
      event.preventDefault();
      items[next].focus();
    }

    container.addEventListener('keydown', onKeyDown);
    return () => container.removeEventListener('keydown', onKeyDown);
  }, [open, containerRef]);
}
