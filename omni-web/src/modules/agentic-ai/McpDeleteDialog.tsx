import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi } from '@/app/aiApi';
import { UsedByDeleteDialog } from './UsedByDeleteDialog';

export interface McpDeleteDialogProps {
  server: { id: number; name: string };
  onCancel: () => void;
  /** After the API deleted it: the caller toasts and moves on. */
  onDeleted: () => void;
}

/** Delete an external MCP server: names it and the agents whose tools go with it. */
export function McpDeleteDialog({ server, onCancel, onDeleted }: McpDeleteDialogProps) {
  const { t } = useTranslation();
  const loadUsedBy = useCallback(
    (signal: AbortSignal) => getAiApi().getMcp(server.id, signal).then((found) => (found.used_by ?? []).map((a) => a.name)),
    [server.id]
  );
  return (
    <UsedByDeleteDialog
      title={t('agenticAi.mcps.delete')}
      body={t('agenticAi.mcps.deleteBody', { name: server.name })}
      testId="mcp-delete-dialog"
      loadUsedBy={loadUsedBy}
      remove={() => getAiApi().deleteMcp(server.id)}
      onCancel={onCancel}
      onDeleted={onDeleted}
    />
  );
}
