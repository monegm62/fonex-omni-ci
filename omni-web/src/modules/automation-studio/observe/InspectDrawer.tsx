import { useCallback } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { useAuthStore } from '@/stores/auth.store';
import { RunDetails } from './RunDetails';

export function InspectDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const load = useCallback((page: number) => useAuthStore.getState().api.getFlowRun(runId, page), [runId]);
  return (
    <Modal open variant="drawer" onClose={onClose} ariaLabel={t('observe.inspect')} panelClassName="w-full max-w-xl">
      <div className="flex items-center justify-between border-b border-[var(--omni-border)] px-5 py-4">
        <div className="flex items-center gap-1.5">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('observe.inspect')}</h2>
          <InfoTip text={t('observe.inspectInfo')} />
        </div>
        <button type="button" aria-label={t('common.close')} onClick={onClose} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-gray-100">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        <RunDetails key={runId} load={load} />
      </div>
    </Modal>
  );
}
