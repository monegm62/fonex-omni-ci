/** Flow Details, tab "Version": published versions, to view on the canvas or restore into the draft. */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiError, type FlowVersion } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { formatDate } from './automationFormat';

export function FlowVersions({
  flowId,
  revision,
  canRestore,
  unsaved,
  onRestored,
}: {
  flowId: number;
  revision: number;
  canRestore: boolean;
  /** Flow Details holds edits that a restore would drop. */
  unsaved: boolean;
  onRestored: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [versions, setVersions] = useState<FlowVersion[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [target, setTarget] = useState<FlowVersion | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setVersions(await useAuthStore.getState().api.listFlowVersions(flowId));
    } catch {
      setFailed(true);
    }
  }, [flowId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function restore(version: FlowVersion) {
    setBusy(true);
    const toast = useUiStore.getState().pushToast;
    try {
      await useAuthStore.getState().api.restoreFlowVersion(flowId, version.number, revision);
      toast({ type: 'success', title: t('flowEditor.restored') });
      onRestored();
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409;
      // A restore may also be refused because it would drop the columns of a table that has data.
      const hasRows = conflict && (err.body as { error?: string } | undefined)?.error === 'table_has_rows';
      const key = hasRows ? 'automation.tableHasData' : conflict ? 'automation.draftConflictClosed' : 'flowEditor.restoreFailed';
      toast({ type: 'error', title: t(key) });
      if (conflict && !hasRows) onRestored();
    } finally {
      setBusy(false);
      setTarget(null);
    }
  }

  if (failed) {
    return (
      <div>
        <p className="mb-3 text-sm text-red-600">{t('flowEditor.versionsFailed')}</p>
        <OmniButton variant="secondary" onClick={() => void load()}>
          {t('automation.tryAgain')}
        </OmniButton>
      </div>
    );
  }
  if (!versions) return <p role="status">{t('automation.loading')}</p>;
  if (!versions.length) return <p className="py-6 text-center text-sm text-[var(--omni-text-secondary)]">{t('flowEditor.noVersions')}</p>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="bg-[var(--omni-tint-strong)]">
            <th className="p-3 text-start">#</th>
            <th className="p-3 text-start">{t('flowEditor.version')}</th>
            <th className="p-3 text-start">{t('flowEditor.published')}</th>
            <th className="p-3 text-start">{t('automation.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => (
            <tr key={version.id} className="border-t">
              <td className="p-3 tabular-nums">{version.number}</td>
              <td className="p-3">
                <bdi>{version.version_label}</bdi>
              </td>
              <td className="p-3">{formatDate(version.published_at)}</td>
              <td className="p-3">
                <span className="flex gap-2">
                  <OmniButton variant="secondary" aria-label={`${t('flowEditor.view')} ${version.number}`} onClick={() => navigate(`/setup/automation/flows/${flowId}/canvas?version=${version.number}`)}>
                    {t('flowEditor.view')}
                  </OmniButton>
                  {canRestore && (
                    <OmniButton variant="secondary" aria-label={`${t('flowEditor.restore')} ${version.number}`} onClick={() => setTarget(version)}>
                      {t('flowEditor.restore')}
                    </OmniButton>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {target && (
        <ConfirmDialog title={t('flowEditor.restore')} confirmLabel={t('flowEditor.restore')} busy={busy} onCancel={() => setTarget(null)} onConfirm={() => void restore(target)}>
          <p>{t('flowEditor.restoreConfirm', { number: target.number })}</p>
          {unsaved && <p>{t('agenticAi.common.discardBody')}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
