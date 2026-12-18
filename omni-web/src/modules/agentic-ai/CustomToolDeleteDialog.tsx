import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi } from '@/app/aiApi';
import { UsedByDeleteDialog } from './UsedByDeleteDialog';

export interface CustomToolDeleteDialogProps {
  tool: { id: number; name: string };
  onCancel: () => void;
  onDeleted: () => void;
}

/** Delete a custom tool: names it and the agents that lose it (`used_by`). */
export function CustomToolDeleteDialog({ tool, onCancel, onDeleted }: CustomToolDeleteDialogProps) {
  const { t } = useTranslation();
  const loadUsedBy = useCallback(
    (signal: AbortSignal) =>
      getAiApi().getCustomTool(tool.id, signal).then((found) => (found.used_by ?? []).map((a) => a.name)),
    [tool.id]
  );
  return (
    <UsedByDeleteDialog
      title={t('agenticAi.customTools.delete')}
      body={t('agenticAi.customTools.deleteBody', { name: tool.name })}
      testId="custom-tool-delete-dialog"
      loadUsedBy={loadUsedBy}
      remove={() => getAiApi().deleteCustomTool(tool.id)}
      onCancel={onCancel}
      onDeleted={onDeleted}
    />
  );
}
