import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type ChannelKind, type InactivitySettings } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const MAX_MINUTES = 1440;
const MAX_TEXT = 1000;
const inputClass =
  'w-full rounded-lg border border-[var(--omni-border)] bg-white px-3 py-2 text-sm text-[var(--omni-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';
const labelClass = 'mb-1 block text-sm font-medium text-[var(--omni-text-primary)]';

const inRange = (value: string) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= MAX_MINUTES;

/** B6: what a customer who stops answering the bot gets, per channel. */
export function InactivityCard({
  channelId,
  kind,
  settings,
}: {
  channelId: number;
  kind: ChannelKind;
  settings: InactivitySettings;
}) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(settings.enabled === true);
  const [form, setForm] = useState({
    warning_after_minutes: String(settings.warning_after_minutes ?? ''),
    warning_text: settings.warning_text ?? '',
    close_after_minutes: String(settings.close_after_minutes ?? ''),
    closing_text: settings.closing_text ?? '',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof form, string>>>({});
  const [saving, setSaving] = useState(false);

  async function save() {
    const { warning_after_minutes: warning, close_after_minutes: close, warning_text } = form;
    const next: typeof errors = {};
    const invalid = t('automation.invalidValue');
    if (close ? !inRange(close) : enabled) next.close_after_minutes = invalid;
    if (warning ? !inRange(warning) : warning_text.trim()) next.warning_after_minutes = invalid;
    setErrors(next);
    const [first] = Object.keys(next);
    if (first) {
      document.getElementById(`inactivity-${first}`)?.focus();
      return;
    }
    const pushToast = useUiStore.getState().pushToast;
    setSaving(true);
    try {
      await useAuthStore.getState().api.updateChannel(channelId, {
        inactivity_settings: {
          ...form,
          enabled,
          warning_after_minutes: warning ? Number(warning) : null,
          close_after_minutes: close ? Number(close) : null,
        },
      });
      pushToast({ type: 'success', title: t('channels.savedToast') });
    } catch (err) {
      pushToast({ type: 'error', title: err instanceof ApiError ? err.message : t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  function field(key: keyof typeof form, label: string) {
    const id = `inactivity-${key}`;
    const text = key.endsWith('_text');
    const props = {
      id,
      className: inputClass,
      value: form[key],
      'aria-required': key === 'close_after_minutes' && enabled ? true : undefined,
      'aria-invalid': errors[key] ? true : undefined,
      'aria-describedby': errors[key] ? `${id}-error` : undefined,
      onChange: (e: { target: { value: string } }) => setForm((prev) => ({ ...prev, [key]: e.target.value })),
    };
    return (
      <div>
        <label htmlFor={id} className={labelClass}>
          {t(label)}
        </label>
        {text ? (
          <textarea {...props} dir="auto" rows={3} maxLength={MAX_TEXT} />
        ) : (
          <input {...props} type="number" inputMode="numeric" min={1} max={MAX_MINUTES} />
        )}
        <FieldError id={`${id}-error`} message={errors[key]} />
      </div>
    );
  }

  const note = t('channels.inactivity.info');
  return (
    <OmniCard>
      <form
        noValidate
        data-testid="channel-inactivity"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="mb-4 flex items-center gap-1.5">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('channels.inactivity.title')}</h2>
          <InfoTip
            testId="inactivity-info"
            text={kind === 'whatsapp_cloud' ? `${note} ${t('channels.inactivity.whatsappCost')}` : note}
          />
        </div>
        <SwitchField label={t('common.active')} checked={enabled} onChange={setEnabled} />
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {field('warning_after_minutes', 'channels.inactivity.warningAfter')}
          {field('close_after_minutes', 'channels.inactivity.closeAfter')}
          {field('warning_text', 'channels.inactivity.warningText')}
          {field('closing_text', 'channels.inactivity.closingText')}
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
