import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { OpenConversationsConflict } from '@/app/api';

interface OfflineConfirmDialogProps {
  /** The server's "you still have open conversations" answer; null = closed. */
  conflict: OpenConversationsConflict | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirmation shown when an agent asks to go Offline while still holding
 * open conversations: going offline sends them back to the queue. It is
 * a modal dialog (focus trap, Escape = Cancel, focus restored on close)
 * built on the shared Modal; Cancel is the first, default-focused action.
 */
export function OfflineConfirmDialog({
  conflict,
  busy,
  onCancel,
  onConfirm,
}: OfflineConfirmDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const bodyId = useId();

  const count = conflict?.open_conversations_count ?? 0;
  const listed = conflict?.conversations ?? [];
  const remaining = Math.max(0, count - listed.length);

  return (
    <Modal
      open={conflict != null}
      onClose={onCancel}
      testId="offline-confirm-dialog"
      ariaLabelledBy={titleId}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] p-6"
    >
      <h2 id={titleId} className="text-base font-semibold text-[var(--omni-text-primary)]">
        {t('agentState.offlineConfirmTitle', { count })}
      </h2>
      <p id={bodyId} className="mt-2 text-[13px] leading-relaxed text-[var(--omni-text-secondary)]">
        {t('agentState.offlineConfirmBody')}
      </p>

      {listed.length > 0 && (
        <ul
          data-testid="offline-confirm-list"
          aria-label={t('agentState.offlineConfirmListLabel')}
          className="mt-3 min-h-0 flex-1 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-lg border border-[var(--omni-border)]"
        >
          {listed.map((conversation) => (
            <li
              key={conversation.id}
              className="flex items-center gap-2 px-3 py-2 text-[13px] text-[var(--omni-text-primary)]"
            >
              <bdi className="font-semibold tabular-nums">#{conversation.display_id}</bdi>
              <bdi className="truncate">
                {conversation.contact_name || t('agentState.offlineConfirmUnknownContact')}
              </bdi>
            </li>
          ))}
        </ul>
      )}
      {remaining > 0 && (
        <p
          data-testid="offline-confirm-more"
          className="mt-2 text-[12px] text-[var(--omni-text-secondary)]"
        >
          {t('agentState.offlineConfirmMore', { count: remaining })}
        </p>
      )}

      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          data-testid="offline-confirm-cancel"
          onClick={onCancel}
          className="h-9 px-4 rounded-[6px] border border-[var(--omni-border-input)] bg-white text-[13px] font-medium text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer"
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="offline-confirm-submit"
          disabled={busy}
          aria-describedby={bodyId}
          onClick={onConfirm}
          className="h-9 px-4 rounded-[6px] bg-[var(--omni-danger)] text-[13px] font-semibold text-white disabled:opacity-50 cursor-pointer"
        >
          {t('agentState.offlineConfirmAction')}
        </button>
      </div>
    </Modal>
  );
}
