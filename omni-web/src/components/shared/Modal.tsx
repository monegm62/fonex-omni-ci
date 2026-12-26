import { useEffect, useRef, type KeyboardEvent as PanelKeyEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  testId?: string;
  variant?: 'dialog' | 'drawer';
  closeOnEscape?: boolean;
  overlayClassName?: string;
  panelClassName?: string;
  /** Keys pressed anywhere in the panel, the panel itself included. */
  onPanelKeyDown?: (event: PanelKeyEvent<HTMLDivElement>) => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function Modal({
  open,
  onClose,
  children,
  ariaLabel,
  ariaLabelledBy,
  testId,
  variant = 'dialog',
  closeOnEscape = true,
  overlayClassName,
  panelClassName,
  onPanelKeyDown,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const panel = panelRef.current;
    if (panel) {
      const firstFocusable = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        panel.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && closeOnEscape) {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey) {
          if (document.activeElement === first || !panelRef.current.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !panelRef.current.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current && typeof previousFocusRef.current.focus === 'function') {
        previousFocusRef.current.focus();
      }
    };
  }, [open, closeOnEscape]);

  if (!open || typeof document === 'undefined') return null;

  const portalTarget = document.getElementById('modal-root') ?? document.body;

  return createPortal(
    <div
      data-testid={testId}
      className={clsx(
        'fixed inset-0 z-50 flex',
        variant === 'drawer'
          ? 'bg-black/35 justify-end'
          : 'bg-slate-900/40 items-center justify-center p-4',
        overlayClassName
      )}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        onKeyDown={onPanelKeyDown}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={-1}
        className={clsx(
          // A flow canvas behind a dialog must not delete or undo on keys pressed in it.
          'nokey',
          variant === 'drawer'
            ? 'w-full max-w-md bg-white h-full shadow-2xl border-s border-[var(--omni-border)] flex flex-col outline-none'
            : 'outline-none',
          panelClassName
        )}
      >
        {children}
      </div>
    </div>,
    portalTarget
  );
}
