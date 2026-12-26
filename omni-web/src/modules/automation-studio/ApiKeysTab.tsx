import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FlowApiKey } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { formatDate } from './automationFormat';
import { DialogShell, inputClass } from './automationUi';

/** Profile Settings ▸ Webhook API Key (layout Q8-04). The full key is shown once. */
export function ApiKeysTab() {
  const { t } = useTranslation();
  const [keys, setKeys] = useState<FlowApiKey[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Held only while its dialog is open.
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FlowApiKey | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setKeys(await useAuthStore.getState().api.listFlowApiKeys());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toastError = (key: string) => useUiStore.getState().pushToast({ type: 'error', title: t(key) });

  async function generate() {
    setBusy(true);
    try {
      const created = await useAuthStore.getState().api.createFlowApiKey();
      setCopied(false);
      setNewKey(created.key);
      await load();
    } catch {
      toastError('automation.generateApiKeyError');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(newKey ?? '');
      setCopied(true);
    } catch {
      toastError('automation.copyFailed');
    }
  }

  async function remove() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await useAuthStore.getState().api.deleteFlowApiKey(deleteTarget.id);
      useUiStore.getState().pushToast({ type: 'success', title: t('automation.deletedSuccessfully') });
      await load();
    } catch {
      toastError('automation.deleteApiKeyError');
    } finally {
      setDeleteTarget(null);
      setBusy(false);
    }
  }

  return (
    <OmniCard>
      <div className="mb-4 flex justify-end">
        <OmniButton disabled={busy} onClick={() => void generate()}>
          {t('automation.generateApiKey')}
        </OmniButton>
      </div>
      {failed ? (
        <div className="text-center">
          <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
            {t('automation.loadApiKeysError')}
          </p>
          <OmniButton variant="secondary" onClick={() => void load()}>
            {t('automation.tryAgain')}
          </OmniButton>
        </div>
      ) : keys === null ? (
        <p role="status">{t('automation.loading')}</p>
      ) : keys.length === 0 ? (
        <OmniEmptyState title={t('automation.noApiKeys')} subtitle={t('automation.createFirstApiKey')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-start">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)]">
                <th className="p-3 text-start">{t('automation.apiKey')}</th>
                <th className="p-3 text-start">{t('automation.created')}</th>
                <th className="p-3 text-start">{t('automation.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id} className="border-t">
                  <td className="p-3 font-mono">
                    <bdi dir="ltr">{key.key_prefix}…</bdi>
                  </td>
                  <td className="p-3">{formatDate(key.created_at)}</td>
                  <td className="p-3">
                    <OmniButton
                      variant="ghost"
                      aria-label={`${t('automation.delete')} ${key.key_prefix}`}
                      onClick={() => setDeleteTarget(key)}
                    >
                      {t('automation.delete')}
                    </OmniButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {newKey !== null && (
        <DialogShell open persistent title={t('automation.apiKey')} onClose={() => setNewKey(null)}>
          <div className="mt-4 flex flex-col gap-4">
            <div className="flex gap-2">
              <input readOnly dir="ltr" aria-label={t('automation.apiKey')} className={inputClass} value={newKey} />
              <OmniButton onClick={() => void copy()}>
                {t(copied ? 'automation.copied' : 'automation.copy')}
              </OmniButton>
            </div>
            {/* The reference's one-time warning. */}
            <p className="text-sm text-[var(--omni-text-secondary)]">{t('automation.apiKeyOnce')}</p>
          </div>
        </DialogShell>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={t('automation.apiKeyRemoving')}
          confirmLabel={t('automation.delete')}
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={() => setDeleteTarget(null)}
        >
          <p dir="ltr">{deleteTarget.key_prefix}…</p>
        </ConfirmDialog>
      )}
    </OmniCard>
  );
}
