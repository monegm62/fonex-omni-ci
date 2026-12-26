import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { SwitchField } from '@/design-system/SwitchField';
import type { StoreChannel, StoreRule } from './api';

const FIELD = 'min-h-9 w-full rounded-lg border border-[var(--omni-border)] bg-white px-2 text-sm';
const BUTTON = 'min-h-9 rounded-lg border border-[var(--omni-border)] px-3 text-sm font-medium cursor-pointer';

interface Props {
  rule: StoreRule;
  channels: StoreChannel[];
  values: string[];
  /** Meta wants permission before order updates: ask where customers give it. */
  askConsent: boolean;
  onSave: (rule: StoreRule) => void;
  onTest?: () => void;
}

/** One event: whether it sends, which approved template, what fills it and when. */
export function StoreRuleCard({ rule, channels, values, askConsent, onSave, onTest }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(rule);
  const set = (changes: Partial<StoreRule>) => setDraft((current) => ({ ...current, ...changes }));

  const channel = channels.find((item) => item.id === draft.channel_config_id);
  // Only templates of the event's category are offered; the server refuses the others too.
  const templates = (channel?.templates ?? []).filter((item) => item.category === draft.category);
  const template = templates.find(
    (item) => item.name === draft.template_name && item.language === draft.template_language
  );
  const id = (name: string) => `${draft.event_type}-${name}`;

  const valueSelect = (name: string, label: string, value: string, onChange: (next: string) => void) => (
    <div key={name}>
      <label htmlFor={id(name)} className="text-sm">
        {label}
      </label>
      <select id={id(name)} className={FIELD} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">-</option>
        {values.map((item) => (
          <option key={item} value={item}>
            {t(`storeMessages.values.${item}`)}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <li data-testid={`store-rule-${draft.event_type}`} className="rounded-[12px] border border-[#E5E7EB] bg-white p-4">
      <div className="flex items-center gap-1.5">
        <h3 className="text-[15px] font-semibold">{t(`storeMessages.events.${draft.event_type}`)}</h3>
        <InfoTip text={t(draft.category === 'MARKETING' ? 'storeMessages.marketingInfo' : 'storeMessages.serviceInfo')} />
      </div>
      <SwitchField
        testId={`toggle-rule-${draft.event_type}`}
        label={t('storeMessages.enable')}
        checked={draft.enabled}
        onChange={(enabled) => set({ enabled })}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={id('channel')} className="text-sm">
            {t('storeMessages.channel')}
          </label>
          <select
            id={id('channel')}
            className={FIELD}
            value={draft.channel_config_id ?? ''}
            onChange={(e) =>
              set({ channel_config_id: Number(e.target.value) || null, template_name: null, template_language: null })
            }
          >
            <option value="">-</option>
            {channels.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={id('template')} className="text-sm">
            {t('storeMessages.template')}
          </label>
          <select
            id={id('template')}
            className={FIELD}
            value={template ? `${template.name}|${template.language}` : ''}
            onChange={(e) => {
              const [name, language] = e.target.value.split('|');
              set({ template_name: name || null, template_language: language || null, variables: [] });
            }}
          >
            <option value="">-</option>
            {templates.map((item) => (
              <option key={`${item.name}|${item.language}`} value={`${item.name}|${item.language}`}>
                {item.name} ({item.language})
              </option>
            ))}
          </select>
        </div>
        {template && (
          <p className="whitespace-pre-wrap rounded-lg bg-[#F8FAFC] p-2 text-sm sm:col-span-2" dir="auto">
            {template.body}
          </p>
        )}
        {template?.variables.map((variable, index) =>
          valueSelect(`var${index}`, `{${variable}}`, draft.variables[index] ?? '', (next) =>
            set({ variables: template.variables.map((_, i) => (i === index ? next : (draft.variables[i] ?? ''))) })
          )
        )}
        {template?.button &&
          valueSelect('button', t('storeMessages.buttonValue'), draft.button_value ?? '', (next) =>
            set({ button_value: next || null })
          )}
        {template?.media_header && (
          <div>
            <label htmlFor={id('media')} className="text-sm">
              {t('storeMessages.mediaLink')}
            </label>
            <input
              id={id('media')}
              className={FIELD}
              dir="ltr"
              value={draft.header_media_url ?? ''}
              onChange={(e) => set({ header_media_url: e.target.value || null })}
            />
          </div>
        )}
        <div>
          <label htmlFor={id('wait')} className="text-sm">
            {t('storeMessages.sendAfter')}
          </label>
          <input
            id={id('wait')}
            type="number"
            min={0}
            className={FIELD}
            value={draft.wait_minutes}
            onChange={(e) => set({ wait_minutes: Number(e.target.value) })}
          />
        </div>
        <div>
          <label htmlFor={id('age')} className="text-sm">
            {t('storeMessages.maxAge')}
          </label>
          <input
            id={id('age')}
            type="number"
            min={1}
            className={FIELD}
            value={draft.max_age_minutes}
            onChange={(e) => set({ max_age_minutes: Number(e.target.value) })}
          />
        </div>
      </div>
      {askConsent && draft.category === 'UTILITY' && draft.enabled && !rule.enabled && (
        <div className="mt-3">
          <div className="flex items-center gap-1 text-sm">
            <label htmlFor={id('consent')}>{t('metaSafety.orderConsent')}</label>
            <InfoTip text={t('metaSafety.orderConsentInfo')} />
          </div>
          <input
            id={id('consent')}
            className={FIELD}
            maxLength={500}
            value={draft.consent_statement ?? ''}
            onChange={(e) => set({ consent_statement: e.target.value })}
          />
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" data-testid={`save-rule-${draft.event_type}`} className={BUTTON} onClick={() => onSave(draft)}>
          {t('common.save')}
        </button>
        {onTest && (
          <button type="button" data-testid={`test-rule-${draft.event_type}`} className={BUTTON} onClick={onTest}>
            {t('storeMessages.sendTest')}
          </button>
        )}
      </div>
    </li>
  );
}
