import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { DialogShell, inputClass } from '@/modules/automation-studio/automationUi';
import { useUiStore } from '@/stores/ui.store';

/** A key or a signing secret, shown once: only its Close button closes the dialog. */
export function SecretDialog({ title, value, onClose }: { title: string; value: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('automation.copyFailed') });
    }
  }

  return (
    <DialogShell open persistent title={title} onClose={onClose}>
      <div className="mt-4 flex gap-2">
        <input readOnly dir="ltr" aria-label={title} data-testid="secret-value" className={`${inputClass} font-mono`} value={value} />
        <OmniButton onClick={() => void copy()}>{t(copied ? 'automation.copied' : 'automation.copy')}</OmniButton>
      </div>
      <p className="mt-3 text-sm text-[var(--omni-text-secondary)]">{t('publicApi.shownOnce')}</p>
    </DialogShell>
  );
}
