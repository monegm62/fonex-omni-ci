import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronDown, MoreHorizontal } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { useDismissable, useMenuKeyboard } from '@/modules/reports/components/useDismissable';

/** Text inputs and text areas of the Agentic AI forms. */
export const FIELD_CLASS =
  'w-full rounded-[8px] border bg-white px-3 text-sm text-[var(--omni-text-primary)] placeholder:text-[#667085] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25 focus:border-[var(--omni-primary)]';

export const LABEL_CLASS = 'block text-[13px] font-medium text-[var(--omni-text-primary)] mb-1.5';

/** Links that look like OmniButton (primary / secondary). */
export const LINK_BUTTON_PRIMARY =
  'omni-btn inline-flex items-center justify-center gap-2 px-4 bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)] border border-transparent';
export const LINK_BUTTON_SECONDARY =
  'omni-btn inline-flex items-center justify-center gap-2 px-4 bg-white text-[var(--omni-primary)] border border-[#D0D5DD] hover:bg-[#F9FAFB]';

export { InfoTip } from '@/design-system/InfoTip';
export { SwitchField, type SwitchFieldProps } from '@/design-system/SwitchField';

/** A field's own error, linked to it with `aria-describedby`. */
export function FieldError({ id, message, testId }: { id: string; message: string | null | undefined; testId?: string }) {
  if (!message) return null;
  return (
    <p
      id={id}
      role="alert"
      data-testid={testId}
      className="mt-1.5 flex items-start gap-1.5 text-[12.5px] text-[var(--omni-danger-dark)]"
    >
      <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

export interface ActionsMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onSelect: () => void;
}

export interface ActionsMenuProps {
  /** Accessible name of the menu (and of the "⋯" trigger). */
  label: string;
  items: ActionsMenuItem[];
  testId?: string;
  /** A visible "Label ▾" trigger (e.g. "New Source", "Actions") instead of the "⋯" icon. */
  buttonLabel?: string;
  buttonVariant?: 'primary' | 'secondary';
}

/**
 * Places an open menu against the window, so that no scrolling box (a table's) can cut it: under
 * its trigger and lined up with its end, above it when there is no room below, always on screen.
 * It does not follow: a scroll around it or a resize closes it.
 */
function useFixedMenu(open: boolean, triggerRef: { current: HTMLButtonElement | null }, close: () => void) {
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  // Before the paint, and before the first item is focused.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!open || !menu || !trigger) return undefined;
    const box = trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const below = box.bottom + 4;
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, box.top - 4 - height);
    const left = getComputedStyle(trigger).direction === 'rtl' ? box.left : box.right - width;
    menu.style.top = `${top}px`;
    menu.style.left = `${Math.min(Math.max(8, left), window.innerWidth - width - 8)}px`;

    const leave = (event: Event) => {
      // A resize comes from the window, which is no node.
      if (event.target instanceof Node && menu.contains(event.target)) return;
      if (menu.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      closeRef.current();
    };
    window.addEventListener('scroll', leave, true);
    window.addEventListener('resize', leave);
    return () => {
      window.removeEventListener('scroll', leave, true);
      window.removeEventListener('resize', leave);
    };
  }, [open, triggerRef]);

  return menuRef;
}

/** The "⋯" (or "Label ▾") menu: keyboard (arrows / Home / End / Escape) and outside-click aware. */
export function ActionsMenu({ label, items, testId, buttonLabel, buttonVariant = 'secondary' }: ActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(open, () =>
    setOpen(false)
  );
  useMenuKeyboard(open, containerRef, () => setOpen(false));
  const menuRef = useFixedMenu(open, triggerRef, () => setOpen(false));

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={buttonLabel ? undefined : label}
        data-testid={testId}
        onClick={() => setOpen((value) => !value)}
        className={
          buttonLabel
            ? clsx(
                buttonVariant === 'primary' ? LINK_BUTTON_PRIMARY : LINK_BUTTON_SECONDARY,
                'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--omni-primary)]'
              )
            : 'h-9 w-9 inline-flex items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-text-primary)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]'
        }
      >
        {buttonLabel ? (
          <>
            <span>{buttonLabel}</span>
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </>
        ) : (
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          className="fixed z-40 w-44 rounded-[8px] border border-[var(--omni-border)] bg-white py-1 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              data-testid={testId ? `${testId}-${item.id}` : undefined}
              onClick={() => {
                setOpen(false);
                // A dialog opened from here returns focus to what it found focused.
                triggerRef.current?.focus();
                item.onSelect();
              }}
              className={clsx(
                'flex w-full min-h-10 items-center gap-2 px-3 text-start text-[13px] hover:bg-[#F9FAFB] focus:bg-[#F3F4F6] focus:outline-none cursor-pointer',
                item.danger ? 'text-[var(--omni-danger-dark)]' : 'text-[var(--omni-text-primary)]'
              )}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface ConfirmDialogProps {
  title: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  cancelLabel?: string;
  busy?: boolean;
  /** Holds Confirm until the dialog's own choice is made, e.g. a required tick. */
  confirmDisabled?: boolean;
  /** Holds Cancel (and Escape) while the action runs, e.g. an upload. */
  cancelDisabled?: boolean;
  danger?: boolean;
  testId?: string;
  children?: ReactNode;
}

/** A small confirmation dialog (delete, discard changes). */
export function ConfirmDialog({
  title,
  confirmLabel,
  onConfirm,
  onCancel,
  cancelLabel,
  busy = false,
  confirmDisabled = false,
  cancelDisabled = false,
  danger = true,
  testId,
  children,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <Modal
      open
      onClose={cancelDisabled ? () => undefined : onCancel}
      testId={testId}
      ariaLabelledBy={titleId}
      overlayClassName="nokey bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
    >
      <h2 id={titleId} className="text-base font-semibold text-[var(--omni-text-primary)]">
        {title}
      </h2>
      {children && <div className="text-sm text-[var(--omni-text-secondary)] space-y-2">{children}</div>}
      <div className="flex justify-end gap-2">
        <OmniButton variant="secondary" disabled={cancelDisabled} onClick={onCancel}>
          {cancelLabel ?? t('common.cancel')}
        </OmniButton>
        <OmniButton
          variant={danger ? 'danger' : 'primary'}
          disabled={busy || confirmDisabled}
          aria-busy={busy || undefined}
          data-testid={testId ? `${testId}-confirm` : undefined}
          onClick={onConfirm}
        >
          {confirmLabel}
        </OmniButton>
      </div>
    </Modal>
  );
}
