import { useTranslation } from 'react-i18next';
import { useInboxStore } from '@/stores/inbox.store';

/** Breached or due soon only; shown while SLA policies are On. */
export function SlaListFilter({ onChange }: { onChange: () => void }) {
  const { t } = useTranslation();
  const value = useInboxStore((s) => s.slaFilter);
  return (
    <select
      data-testid="inbox-sla-filter"
      aria-label={t('sla.short')}
      value={value}
      className="w-full h-8 px-2 rounded-lg border border-[var(--omni-border)] bg-white text-[11px] font-medium text-[var(--omni-text-secondary)] focus:outline-none focus:border-[var(--omni-primary)]"
      onChange={(e) => {
        useInboxStore.setState({ slaFilter: e.target.value as typeof value, page: 1 });
        onChange();
      }}
    >
      <option value="">{t('sla.filterAll')}</option>
      <option value="late">{t('sla.badge.late')}</option>
      <option value="due_soon">{t('sla.badge.dueSoon')}</option>
    </select>
  );
}
