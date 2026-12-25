import { useTranslation } from 'react-i18next';
import { SwitchField } from '@/design-system/SwitchField';

/** The satisfaction survey switch of the workspace: Admin only, Off by default. */
export function CsatSurveySetting({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs grid grid-cols-1 md:grid-cols-2 gap-x-10">
      <SwitchField
        layout="row"
        label={t('csat.setting')}
        info={t('csat.settingInfo')}
        testId="toggle-csat-survey"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </section>
  );
}
