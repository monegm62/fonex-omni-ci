import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionsMenu } from '@/modules/agentic-ai/AgenticAiParts';
import { CreateFlowDialog } from './CreateFlowDialog';
import { ImportFlowDialog } from './ImportFlowDialog';

/** "Create New ▾" → New Flow / Import Flow. */
export function CreateNewMenu({ onImported }: { onImported?: () => void }) {
  const { t } = useTranslation();
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  return (
    <>
      <ActionsMenu
        label={t('automation.createNew')}
        buttonLabel={t('automation.createNew')}
        buttonVariant="primary"
        items={[
          { id: 'new', label: t('automation.newFlow'), onSelect: () => setCreateOpen(true) },
          { id: 'import', label: t('automation.importFlow'), onSelect: () => setImportOpen(true) },
        ]}
      />
      <CreateFlowDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      <ImportFlowDialog open={importOpen} onClose={() => setImportOpen(false)} onImported={onImported} />
    </>
  );
}
