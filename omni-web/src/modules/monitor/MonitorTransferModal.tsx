import { useMemo, useState } from 'react';
import { ArrowRightLeft, User, Users, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { WorkgroupSummary, WorkspaceMemberOption } from '@/app/api';

export interface MonitorTransferModalProps {
  workgroups: WorkgroupSummary[];
  members: WorkspaceMemberOption[];
  displayId: number;
  onClose: () => void;
  onSubmit: (payload: {
    target_type: 'agent' | 'workgroup';
    target_id: number;
    note: string;
  }) => void;
}

export function MonitorTransferModal({
  workgroups,
  members,
  displayId,
  onClose,
  onSubmit,
}: MonitorTransferModalProps) {
  const { t } = useTranslation();
  const [targetType, setTargetType] = useState<'agent' | 'workgroup'>('agent');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');

  const filteredAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members.filter(
      (m) => !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)
    );
  }, [members, search]);

  const filteredWorkgroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workgroups.filter((w) => !q || w.name.toLowerCase().includes(q));
  }, [workgroups, search]);

  function switchType(type: 'agent' | 'workgroup'): void {
    setTargetType(type);
    setSelectedId(null);
  }

  function submit(): void {
    if (!selectedId) return;
    onSubmit({
      target_type: targetType,
      target_id: selectedId,
      note: note.trim(),
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="monitor-transfer-modal"
      ariaLabel={`${t('inbox.transferModalTitle')} #${displayId}`}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ArrowRightLeft className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {t('inbox.transferModalTitle')} #{displayId}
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
            data-testid="monitor-transfer-tab-agent"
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
            data-testid="monitor-transfer-tab-workgroup"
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
          onChange={(e) => setSearch(e.target.value)}
          type="search"
          placeholder={t('common.search')}
          className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
        />

        <div className="max-h-48 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-lg border border-[var(--omni-border)]">
          {targetType === 'agent'
            ? filteredAgents.map((m) => (
                <button
                  key={m.user_id}
                  type="button"
                  data-testid={`monitor-transfer-agent-${m.user_id}`}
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
                  data-testid={`monitor-transfer-workgroup-${wg.id}`}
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
          <label htmlFor="monitor-transfer-transfer-note-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.transferNoteLabel')}
          </label>
          <textarea id="monitor-transfer-transfer-note-label"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder={t('inbox.transferNotePlaceholder')}
            className="w-full p-2.5 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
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
          data-testid="btn-confirm-monitor-transfer"
          disabled={!selectedId}
          className="h-8 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          onClick={submit}
        >
          {t('inbox.confirmTransfer')}
        </button>
      </div>
    </Modal>
  );
}
