import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError, type ChannelDetail } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const ROUTES = ['automatic', 'marketing_messages', 'cloud_api'] as const;

interface MarketingApi {
  route: (typeof ROUTES)[number];
  address: 'marketing_messages' | 'messages';
  missing: 'terms' | 'not_eligible' | 'not_checked' | 'check_failed' | null;
}

const inputClass =
  'w-full rounded-lg border border-[var(--omni-border)] bg-white px-3 py-2 text-sm text-[var(--omni-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';
const labelClass = 'text-sm font-medium text-[var(--omni-text-primary)]';

/** How this number sends marketing templates, and which Messaging account Meta charges. */
export function WhatsappSendingCard({ channel }: { channel: ChannelDetail }) {
  const { t } = useTranslation();
  const [state, setState] = useState(channel.channel_details.marketing_api as MarketingApi);
  const [route, setRoute] = useState(state.route);
  const [account, setAccount] = useState(String(channel.channel_details.messaging_account_id ?? ''));
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);

  async function save() {
    const id = account.trim();
    const wrong = id !== '' && !/^\d{5,30}$/.test(id);
    setInvalid(wrong);
    if (wrong) {
      document.getElementById('wa-messaging-account')?.focus();
      return;
    }
    const pushToast = useUiStore.getState().pushToast;
    setSaving(true);
    try {
      const { channel: saved } = await useAuthStore.getState().api.updateChannel(channel.id, {
        marketing_route: route,
        messaging_account_id: id,
      });
      setState(saved.channel_details.marketing_api as MarketingApi);
      pushToast({ type: 'success', title: t('channels.savedToast') });
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof ApiError ? err.message : t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <OmniCard>
      <form
        noValidate
        data-testid="whatsapp-sending"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="mb-4 flex items-center gap-1.5">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('waMarketing.title')}</h2>
          <InfoTip testId="wa-marketing-info" text={t('waMarketing.info')} />
        </div>
        <p className="text-sm text-[var(--omni-text-primary)]" data-testid="wa-marketing-used">
          {t('waMarketing.used')}:{' '}
          <bdi className="font-medium">
            {t(`waMarketing.routes.${state.address === 'messages' ? 'cloud_api' : 'marketing_messages'}`)}
          </bdi>
        </p>
        {state.missing && (
          <p className="mt-1 flex items-start gap-1.5 text-sm text-[var(--omni-text-primary)]" data-testid="wa-marketing-missing">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--omni-warning)]" aria-hidden="true" />
            <span>{t(`waMarketing.missing.${state.missing}`)}</span>
          </p>
        )}
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <label htmlFor="wa-marketing-route" className={`mb-1 block ${labelClass}`}>
              {t('waMarketing.route')}
            </label>
            <select
              id="wa-marketing-route"
              className={inputClass}
              value={route}
              onChange={(e) => setRoute(e.target.value as MarketingApi['route'])}
            >
              {ROUTES.map((key) => (
                <option key={key} value={key}>
                  {t(`waMarketing.routes.${key}`)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="mb-1 flex items-center gap-1.5">
              <label htmlFor="wa-messaging-account" className={labelClass}>
                {t('waMarketing.account')}
              </label>
              <InfoTip testId="wa-account-info" text={t('waMarketing.accountInfo')} />
            </div>
            <input
              id="wa-messaging-account"
              dir="ltr"
              inputMode="numeric"
              className={inputClass}
              value={account}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? 'wa-messaging-account-error' : undefined}
              onChange={(e) => setAccount(e.target.value)}
            />
            <FieldError id="wa-messaging-account-error" message={invalid ? t('automation.invalidValue') : null} />
          </div>
        </div>
        <div className="mt-4 flex justify-end">
          <OmniButton type="submit" disabled={saving}>
            {t('common.save')}
          </OmniButton>
        </div>
      </form>
    </OmniCard>
  );
}
