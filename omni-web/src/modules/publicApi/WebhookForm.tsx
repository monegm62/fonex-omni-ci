import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { DialogShell, inputClass } from '@/modules/automation-studio/automationUi';
import type { Webhook, WebhookInput } from './api';

export function WebhookForm({
  webhook,
  events,
  busy,
  onSave,
  onClose,
}: {
  /** Null for a new one. */
  webhook: Webhook | null;
  events: string[];
  busy: boolean;
  onSave: (input: WebhookInput) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState(webhook?.url ?? '');
  const [chosen, setChosen] = useState<string[]>(webhook?.events ?? []);
  const title = t(webhook ? 'publicApi.editWebhook' : 'publicApi.addWebhook');

  return (
    <DialogShell open title={title} onClose={onClose}>
      <form
        data-testid="webhook-form"
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ url: url.trim(), events: chosen });
        }}
      >
        <div>
          <div className="mb-1 flex items-center gap-1.5">
            <label htmlFor="webhook-url" className="text-sm font-medium">
              {t('publicApi.endpointUrl')}
            </label>
            <InfoTip text={t('publicApi.endpointUrlInfo')} />
          </div>
          <input
            id="webhook-url"
            type="url"
            dir="ltr"
            className={inputClass}
            maxLength={2000}
            placeholder="https://"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">{t('publicApi.events')}</legend>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            {events.map((event) => (
              <label key={event} className="inline-flex min-h-8 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={chosen.includes(event)}
                  onChange={(e) => setChosen(e.target.checked ? [...chosen, event] : chosen.filter((one) => one !== event))}
                />
                {t(`publicApi.eventNames.${event.replace('.', '_')}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" data-testid="webhook-save" disabled={busy || !url.trim() || chosen.length === 0}>
            {t('common.save')}
          </OmniButton>
        </div>
      </form>
    </DialogShell>
  );
}
