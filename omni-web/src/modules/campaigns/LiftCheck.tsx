import { useTranslation } from 'react-i18next';

/** The admin's word that Meta lifted a restriction. Offered only when the server says it takes it. */
export function LiftCheck({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <p>{t('campaigns.restriction.body')}</p>
      <label className="flex items-start gap-3 rounded-lg border border-[var(--omni-danger)] p-3 text-[var(--omni-text-primary)]">
        <input type="checkbox" className="mt-1 h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>{t('campaigns.restriction.check')}</span>
      </label>
    </>
  );
}
