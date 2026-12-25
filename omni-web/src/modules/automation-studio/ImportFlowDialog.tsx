import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { writeErrorKey } from './automationFormat';
import { DialogShell, labelClass } from './automationUi';

/** Import Flow: Browse a JSON file, single or bulk (bulk wording provisional). */
export function ImportFlowDialog({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'single' | 'bulk'>('single');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setMode('single');
      setFile(null);
      setError('');
    }
  }, [open]);

  async function submit() {
    if (!file) {
      setError(t('automation.selectJsonFile'));
      return;
    }
    if (!file.name.toLowerCase().endsWith('.json')) {
      setError(t('automation.selectValidJsonFile'));
      return;
    }
    setSaving(true);
    let data: unknown;
    try {
      data = JSON.parse(await file.text()) as unknown;
    } catch {
      setError(t('automation.selectValidJsonFile'));
      setSaving(false);
      return;
    }
    setError('');
    const pushToast = useUiStore.getState().pushToast;
    try {
      const api = useAuthStore.getState().api;
      const bulk = mode === 'bulk';
      const result = await (bulk ? api.importAutomationFlowsBulk(data) : api.importAutomationFlow(data));
      pushToast({ type: 'success', title: t(bulk ? 'automation.importCompleted' : 'automation.flowImported') });
      if (result?.problems?.length) {
        pushToast({ type: 'warning', title: t('automation.secretsNotImported') });
      }
      onImported?.();
      onClose();
    } catch (err) {
      pushToast({ type: 'error', title: t(writeErrorKey(err, 'automation.importError')) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogShell open={open} title={t('automation.importFlow')} onClose={onClose}>
      <div className="mt-4 flex flex-col gap-4">
        <fieldset className="flex gap-4">
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio"
              name="import-mode"
              checked={mode === 'single'}
              onChange={() => setMode('single')}
            />
            {t('automation.importSingle')}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="radio"
              name="import-mode"
              checked={mode === 'bulk'}
              onChange={() => setMode('bulk')}
            />
            {t('automation.importBulk')}
          </label>
        </fieldset>
        <div>
          <label htmlFor="import-flow-file" className={labelClass}>
            {t('automation.browse')}
          </label>
          <input
            id="import-flow-file"
            type="file"
            accept=".json,application/json"
            className="block w-full text-sm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError('');
            }}
          />
          {file && <p className="mt-1 text-sm text-[var(--omni-text-secondary)]">{file.name}</p>}
          <FieldError id={'ImportFlowDialog-error'} message={error} />
        </div>
        <div className="flex justify-end gap-2">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('automation.cancel')}
          </OmniButton>
          <OmniButton disabled={saving} onClick={() => void submit()}>
            {t('automation.import')}
          </OmniButton>
        </div>
      </div>
    </DialogShell>
  );
}
