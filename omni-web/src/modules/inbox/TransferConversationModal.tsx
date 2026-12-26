import { useEffect, useState } from 'react';
import { ArrowRightLeft, User, Users, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import clsx from 'clsx';
import { Modal } from '@/components/shared/Modal';
import { useInboxStore } from '@/stores/inbox.store';

export interface TransferConversationModalProps {
  conversationId: number;
  onClose: () => void;
  onSubmit: (payload: { target_type: 'agent' | 'workgroup'; target_id: number; note: string }) => void;
}

export function TransferConversationModal({ conversationId, onClose, onSubmit }: TransferConversationModalProps) {
  const { t } = useTranslation();
  const { transferAgents, workgroups } = useInboxStore(
    useShallow((s) => ({
      transferAgents: s.transferAgents,
      workgroups: s.workgroups,
    }))
  );

  const [targetType, setTargetType] = useState<'agent' | 'workgroup'>('agent');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    void useInboxStore.getState().loadTransferTargets(conversationId);
  }, [conversationId]);

  const q = search.trim().toLowerCase();
  const filteredAgents = transferAgents.filter(
    (m) => !q || m.name.toLowerCase().includes(q)
  );
  const filteredWorkgroups = workgroups.filter((w) => !q || w.name.toLowerCase().includes(q));

  function switchType(type: 'agent' | 'workgroup'): void {
    setTargetType(type);
    setSelectedId(null);
  }

  function handleSubmit(): void {
    if (!selectedId) return;
    onSubmit({ target_type: targetType, target_id: selectedId, note: note.trim() });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="transfer-modal"
      ariaLabel={t('inbox.transferModalTitle')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ArrowRightLeft className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {t('inbox.transferModalTitle')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 space-y-4">
        <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-[#F8FAFC] border border-[var(--omni-border)]">
          <button
            type="button"
            data-testid="transfer-tab-agent"
            className={clsx(
              'h-8 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer',
              targetType === 'agent'
                ? 'bg-white text-[var(--omni-primary)] shadow-2xs'
                : 'text-[var(--omni-text-secondary)]'
            )}
            onClick={() => switchType('agent')}
          >
            <User className="h-3.5 w-3.5" /> {t('inbox.transferToAgent')}
          </button>
          <button
            type="button"
            data-testid="transfer-tab-workgroup"
            className={clsx(
              'h-8 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer',
              targetType === 'workgroup'
                ? 'bg-white text-[var(--omni-primary)] shadow-2xs'
                : 'text-[var(--omni-text-secondary)]'
            )}
            onClick={() => switchType('workgroup')}
          >
            <Users className="h-3.5 w-3.5" /> {t('inbox.transferToWorkgroup')}
          </button>
        </div>

        <input
          aria-label={t('common.search')}
          value={search}
          type="search"
          placeholder={t('common.search')}
          className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="max-h-48 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-lg border border-[var(--omni-border)]">
          {targetType === 'agent'
            ? filteredAgents.map((m) => (
                <button
                  key={m.user_id}
                  type="button"
                  data-testid={`transfer-agent-${m.user_id}`}
                  className={clsx(
                    'w-full text-start px-3 py-2 flex items-center justify-between text-xs cursor-pointer',
                    selectedId === m.user_id
                      ? 'bg-[var(--omni-tint)] font-semibold text-[var(--omni-primary)]'
                      : 'hover:bg-gray-50'
                  )}
                  onClick={() => setSelectedId(m.user_id)}
                >
                  <span>{m.name}</span>
                  <span className="text-[11px] text-[var(--omni-text-muted)]">{m.role}</span>
                </button>
              ))
            : filteredWorkgroups.map((wg) => (
                <button
                  key={wg.id}
                  type="button"
                  data-testid={`transfer-workgroup-${wg.id}`}
                  className={clsx(
                    'w-full text-start px-3 py-2 flex items-center justify-between text-xs cursor-pointer',
                    selectedId === wg.id
                      ? 'bg-[var(--omni-tint)] font-semibold text-[var(--omni-primary)]'
                      : 'hover:bg-gray-50'
                  )}
                  onClick={() => setSelectedId(wg.id)}
                >
                  <span>{wg.name}</span>
                  <span className="text-[11px] text-[var(--omni-text-muted)]">P{wg.priority}</span>
                </button>
              ))}
        </div>

        <div>
          <label htmlFor="transfer-conversation-transfer-note-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.transferNoteLabel')}
          </label>
          <textarea id="transfer-conversation-transfer-note-label"
            value={note}
            rows={2}
            placeholder={t('inbox.transferNotePlaceholder')}
            className="w-full p-2.5 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </div>

      <div className="px-5 py-3 bg-[#F8FAFC] border-t border-[var(--omni-border)] flex justify-end gap-2">
        <button
          type="button"
          className="h-8 px-3.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium cursor-pointer"
          onClick={onClose}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="btn-confirm-transfer"
          disabled={!selectedId}
          className="h-8 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          onClick={handleSubmit}
        >
          {t('inbox.confirmTransfer')}
        </button>
      </div>
    </Modal>
  );
}
