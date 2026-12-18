import { useId, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronDown, MoreHorizontal } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { Tooltip } from '@/components/shared/Tooltip';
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

/** The (i) explanation next to a title or label (the product never writes it under the field). */
export function InfoTip({ text, testId }: { text: string; testId?: string }) {
  return (
    <Tooltip
      content={text}
      testId={testId}
      tooltipTestId={testId ? `${testId}-panel` : undefined}
      triggerClassName="h-7 w-7 -my-1.5 rounded-full focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/40"
      panelClassName="pointer-events-none absolute z-40 start-0 top-[calc(100%+4px)] w-72 rounded-lg bg-[#1A1D24] px-3 py-2 text-[12px] font-normal leading-relaxed text-white shadow-lg"
    />
  );
}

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

export interface SwitchFieldProps {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  info?: string;
  testId?: string;
  /** Held in its state (e.g. Terminal while HITL is on). */
  disabled?: boolean;
  /** Read with the switch (why it is held), from a hidden element. */
  description?: string;
}

/** A labelled on/off switch; the whole row is at least 44px tall. */
export function SwitchField({ label, checked, onChange, info, testId, disabled = false, description }: SwitchFieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = `${id}-description`;
  return (
    <div className="flex min-h-11 items-center gap-3">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        data-testid={testId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--omni-primary)]',
          checked ? 'bg-[var(--omni-primary)]' : 'bg-[#94A3B8]'
        )}
      >
        <span
          aria-hidden="true"
          className={clsx(
            'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none',
            checked ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'
          )}
        />
      </button>
      <label id={labelId} htmlFor={id} className="text-sm text-[var(--omni-text-primary)] cursor-pointer">
        {label}
      </label>
      {info && <InfoTip text={info} />}
      {description && (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      )}
    </div>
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

/** The "⋯" (or "Label ▾") menu: keyboard (arrows / Home / End / Escape) and outside-click aware. */
export function ActionsMenu({ label, items, testId, buttonLabel, buttonVariant = 'secondary' }: ActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(open, () =>
    setOpen(false)
  );
  useMenuKeyboard(open, containerRef, () => setOpen(false));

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
          id={menuId}
          role="menu"
          aria-label={label}
          className="absolute end-0 top-[calc(100%+4px)] z-40 w-44 rounded-[8px] border border-[var(--omni-border)] bg-white py-1 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              data-testid={testId ? `${testId}-${item.id}` : undefined}
              onClick={() => {
                setOpen(false);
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
      overlayClassName="bg-black/45"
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
          disabled={busy}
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
