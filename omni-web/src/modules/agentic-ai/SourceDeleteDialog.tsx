import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiSource } from '@/app/aiApi';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog } from './AgenticAiParts';
import { useDependentAgents } from './useDependentAgents';
import { refusalOf } from './serverMessages';

export interface SourceDeleteDialogProps {
  source: AiSource;
  onCancel: () => void;
  /** Called after the API deleted the source (the caller toasts and moves on). */
  onDeleted: () => void;
}

/** "Delete Source": names the source and the agents that will stop searching it. */
export function SourceDeleteDialog({ source, onCancel, onDeleted }: SourceDeleteDialogProps) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const dependents = useDependentAgents(source.id, 'source_ids');
  const [deleting, setDeleting] = useState(false);

  async function confirm(): Promise<void> {
    if (dependents.loading) return;
    setDeleting(true);
    try {
      await getAiApi().deleteSource(source.id);
      onDeleted();
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('agenticAi.common.deleteFailed'),
        message: refusalOf(t, err),
      });
      setDeleting(false);
    }
  }

  return (
    <ConfirmDialog
      title={t('agenticAi.knowledgeBase.deleteTitle')}
      confirmLabel={t('common.delete')}
      busy={deleting || dependents.loading}
      testId="source-delete-dialog"
      onCancel={onCancel}
      onConfirm={() => void confirm()}
    >
      <p>{t('agenticAi.knowledgeBase.deleteBody', { name: source.name })}</p>
      <p>{t('agenticAi.knowledgeBase.deleteAgentsNote')}</p>
      {dependents.names.length > 0 && (
        <ul data-testid="source-delete-dependents" aria-label={t('agenticAi.agents.title')}
          className="list-disc ps-5 text-[var(--omni-text-primary)]"
        >
          {dependents.names.map((name, i) => (
            // A read-only list; two agents may share a name.
            <li key={`${i}-${name}`} dir="auto">
              {name}
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}
