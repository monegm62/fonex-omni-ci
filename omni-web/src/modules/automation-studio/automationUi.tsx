import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useUnsavedChangesGuard } from '@/modules/agentic-ai/useUnsavedChangesGuard';

export const inputClass =
  'w-full h-10 px-3 rounded-lg border border-[#D1D5DB] bg-white text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25 focus:border-[var(--omni-primary)]';
export const labelClass = 'block text-sm font-medium text-[var(--omni-text-primary)] mb-1';

export function ActivationSwitch({
  checked,
  label,
  disabled,
  onToggle,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-wait disabled:opacity-60 ${
        checked ? 'bg-[var(--omni-primary)]' : 'bg-gray-300'
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0.5 rtl:-translate-x-0.5'
        }`}
      />
    </button>
  );
}

export function DialogShell({
  open,
  title,
  info,
  persistent,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** An (i) next to the title. */
  info?: ReactNode;
  /** Only the Close button closes it (a value shown once). */
  persistent?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Modal open={open} onClose={persistent ? () => {} : onClose} ariaLabel={title} panelClassName="w-full max-w-lg">
      <div className="relative max-h-[90vh] w-full overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
        {/* First in the DOM so opening focuses Close, not the (i), which would pop open. */}
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="absolute end-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-gray-100"
        >
          <X size={18} aria-hidden="true" />
        </button>
        <div className="flex items-center gap-1.5 pe-10">
          <h2 className="text-lg font-semibold text-[var(--omni-text-primary)]">{title}</h2>
          {info}
        </div>
        {children}
      </div>
    </Modal>
  );
}

/** Holds navigation while there are unsaved edits. */
export function LeaveGuard({ dirty }: { dirty: boolean }) {
  const { t } = useTranslation();
  const blocker = useUnsavedChangesGuard(dirty);
  if (blocker.state !== 'blocked') return null;
  return (
    <ConfirmDialog
      title={t('agenticAi.common.discardTitle')}
      confirmLabel={t('agenticAi.common.discard')}
      cancelLabel={t('agenticAi.common.keepEditing')}
      onCancel={() => blocker.reset()}
      onConfirm={() => blocker.proceed()}
    >
      <p>{t('agenticAi.common.discardBody')}</p>
    </ConfirmDialog>
  );
}
