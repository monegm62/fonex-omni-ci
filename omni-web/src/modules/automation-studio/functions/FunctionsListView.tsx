import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationFunctionRow } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { LINK_BUTTON_PRIMARY } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { formatDate } from '../automationFormat';
import { flowsInUse, type FlowRef } from './functionModel';
import { InUseDialog } from './InUseDialog';
import { getAiApi } from '@/app/aiApi';
import { UsedByDeleteDialog } from '@/modules/agentic-ai/UsedByDeleteDialog';

const rowButton =
  'inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';

export function FunctionsListView() {
  const { t } = useTranslation();
  const [functions, setFunctions] = useState<AutomationFunctionRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AutomationFunctionRow | null>(null);
  const [usedBy, setUsedBy] = useState<FlowRef[] | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setFunctions(await useAuthStore.getState().api.listAutomationFunctions());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const targetId = deleteTarget?.id;
  const loadAgents = useCallback((signal: AbortSignal) => getAiApi().functionAgents(targetId!, signal), [targetId]);

  function refused(err: unknown): boolean {
    const flows = flowsInUse(err);
    setDeleteTarget(null);
    if (flows) setUsedBy(flows);
    else useUiStore.getState().pushToast({ type: 'error', title: t('functions.deleteError') });
    return true;
  }

  const create = (
    <Link to="/setup/automation/functions/new" className={LINK_BUTTON_PRIMARY}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      {t('functions.create')}
    </Link>
  );

  return (
    <div className="p-6" data-testid="functions-list">
      <OmniBreadcrumbCard
        items={[{ label: t('automation.dashboard'), to: '/setup/automation' }, { label: t('functions.title') }]}
        badge={<InfoTip text={t('functions.info')} />}
        actions={create}
      />

      {failed ? (
        <div className="text-center">
          <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
            {t('functions.loadError')}
          </p>
          <OmniButton variant="secondary" onClick={() => void load()}>
            {t('automation.tryAgain')}
          </OmniButton>
        </div>
      ) : functions === null ? (
        <p role="status">{t('automation.loading')}</p>
      ) : functions.length === 0 ? (
        <OmniEmptyState title={t('functions.empty')} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--omni-border)] bg-white">
          <table className="w-full text-sm">
            <thead className="bg-[var(--omni-tint-strong)] text-start text-[var(--omni-text-primary)]">
              <tr>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('functions.nameColumn')}</th>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('functions.description')}</th>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('functions.updated')}</th>
                <th scope="col" className="w-24 px-4 py-3">
                  <span className="sr-only">{t('common.moreActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {functions.map((fn) => (
                <tr key={fn.id} className="border-t border-[var(--omni-border)]">
                  <td className="px-4 py-2 font-mono font-medium">
                    <bdi dir="ltr">{fn.name}</bdi>
                  </td>
                  <td dir="auto" className="max-w-md truncate px-4 py-2 text-[var(--omni-text-secondary)]">
                    {fn.description || '—'}
                  </td>
                  <td className="px-4 py-2 text-[var(--omni-text-secondary)]">{formatDate(fn.updated_at)}</td>
                  <td className="px-4 py-2">
                    <div className="flex justify-end gap-1">
                      <Link to={`/setup/automation/functions/${fn.id}`} className={rowButton} aria-label={`${t('functions.edit')} ${fn.name}`} title={t('functions.edit')}>
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                      </Link>
                      <button type="button" className={rowButton} aria-label={`${t('automation.delete')} ${fn.name}`} title={t('automation.delete')} onClick={() => setDeleteTarget(fn)}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {deleteTarget && (
        <UsedByDeleteDialog
          title={t('automation.delete')}
          body={t('functions.deleteConfirm', { name: deleteTarget.name })}
          testId="function-delete-dialog"
          loadUsedBy={loadAgents}
          remove={() => useAuthStore.getState().api.deleteAutomationFunction(deleteTarget.id)}
          onCancel={() => setDeleteTarget(null)}
          onRefused={refused}
          onDeleted={() => {
            useUiStore.getState().pushToast({ type: 'success', title: t('automation.deletedSuccessfully') });
            setDeleteTarget(null);
            void load();
          }}
        />
      )}
      <InUseDialog flows={usedBy} onClose={() => setUsedBy(null)} />
    </div>
  );
}
