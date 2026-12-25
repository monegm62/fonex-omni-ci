import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type SlaPolicy, type SlaSettings } from '@/app/api';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { SwitchField } from '@/design-system/SwitchField';
import { useAuthStore } from '@/stores/auth.store';

export type PolicyDraft = Omit<SlaPolicy, 'id'> & { id?: number };

export const EMPTY_POLICY: PolicyDraft = {
  name: '',
  business_hours: false,
  first_response_min: null,
  next_response_min: null,
  resolution_min: null,
  warn_before_min: 15,
  notify_warning: true,
  notify_breach: true,
  inbox_ids: [],
  workgroup_ids: [],
  priorities: [],
  contact_tags: [],
};

const TARGETS = [
  ['first_response_min', 'sla.firstResponse'],
  ['next_response_min', 'sla.nextResponse'],
  ['resolution_min', 'sla.resolution'],
] as const;

const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
const FIELD = 'h-9 rounded-lg border border-[var(--omni-border)] bg-white px-2.5 text-sm';

function Choices<T extends string | number>({
  testId,
  label,
  options,
  value,
  onChange,
}: {
  testId: string;
  label: string;
  options: { id: T; name: string }[];
  value: T[];
  onChange: (next: T[]) => void;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset data-testid={testId}>
      <legend className="text-xs font-semibold text-[var(--omni-text-secondary)] mb-1">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((option) => (
          <label key={option.id} className="inline-flex items-center gap-1.5 text-sm min-h-7">
            <input
              type="checkbox"
              checked={value.includes(option.id)}
              onChange={(e) =>
                onChange(e.target.checked ? [...value, option.id] : value.filter((v) => v !== option.id))
              }
            />
            {option.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function SlaPolicyForm({
  initial,
  options,
  onClose,
  onSaved,
}: {
  initial: PolicyDraft;
  options: SlaSettings['options'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<PolicyDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<PolicyDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const minutes = (raw: string) => (raw.trim() === '' ? null : Number(raw));
  const complete = draft.name.trim() !== '' && TARGETS.some(([key]) => draft[key]);

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    const { id, ...policy } = draft;
    try {
      await useAuthStore.getState().api.saveSlaPolicy(policy, id);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('sla.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} ariaLabel={t('sla.add')} testId="sla-policy-form">
      <div className="space-y-3 p-5 w-[min(560px,92vw)] max-h-[85vh] overflow-y-auto">
        <label className="block text-xs font-semibold text-[var(--omni-text-secondary)]">
          {t('sla.name')}
          <input data-testid="sla-name" className={`${FIELD} mt-1 w-full`} maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {TARGETS.map(([key, labelKey]) => (
            <label key={key} className="block text-xs font-semibold text-[var(--omni-text-secondary)]">
              {t('sla.minutesOf', { target: t(labelKey) })}
              <input data-testid={`sla-${key}`} type="number" min={1} className={`${FIELD} mt-1 w-full`} value={draft[key] ?? ''} onChange={(e) => set({ [key]: minutes(e.target.value) })} />
            </label>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block text-xs font-semibold text-[var(--omni-text-secondary)]">
            {t('sla.clock')}
            <select data-testid="sla-clock" className={`${FIELD} mt-1 w-full`} value={draft.business_hours ? 'business' : 'calendar'} onChange={(e) => set({ business_hours: e.target.value === 'business' })}>
              <option value="calendar">{t('sla.calendarHours')}</option>
              <option value="business">{t('sla.businessHours')}</option>
            </select>
          </label>
          <label className="block text-xs font-semibold text-[var(--omni-text-secondary)]">
            {t('sla.minutesOf', { target: t('sla.warnBefore') })}
            <input type="number" min={1} data-testid="sla-warn-before" className={`${FIELD} mt-1 w-full`} value={draft.warn_before_min} onChange={(e) => set({ warn_before_min: Number(e.target.value) })} />
          </label>
        </div>
        <SwitchField testId="sla-notify-warning" label={t('sla.notifyWarning')} checked={draft.notify_warning} onChange={(v) => set({ notify_warning: v })} />
        <SwitchField testId="sla-notify-breach" label={t('sla.notifyBreach')} checked={draft.notify_breach} onChange={(v) => set({ notify_breach: v })} />
        <p className="text-sm font-semibold">{t('sla.applyTo')}</p>
        <Choices testId="sla-channels" label={t('sla.channels')} options={options.channels} value={draft.inbox_ids} onChange={(inbox_ids) => set({ inbox_ids })} />
        <Choices testId="sla-workgroups" label={t('sla.workgroup')} options={options.workgroups} value={draft.workgroup_ids} onChange={(workgroup_ids) => set({ workgroup_ids })} />
        <Choices
          testId="sla-priorities"
          label={t('sla.priority')}
          options={PRIORITIES.map((p) => ({ id: p as string, name: t(`inbox.priorities.${p}`) }))}
          value={draft.priorities}
          onChange={(priorities) => set({ priorities })}
        />
        <Choices testId="sla-tags" label={t('sla.contactTags')} options={options.contact_tags.map((tag) => ({ id: tag, name: tag }))} value={draft.contact_tags} onChange={(contact_tags) => set({ contact_tags })} />
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton data-testid="sla-save" disabled={!complete || saving} onClick={() => void save()}>
            {t('common.save')}
          </OmniButton>
        </div>
      </div>
    </Modal>
  );
}
