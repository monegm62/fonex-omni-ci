import { useTranslation } from 'react-i18next';
import { SwitchField } from '@/design-system/SwitchField';

/** The satisfaction survey, and the way back to an agent after a bad rating: Admin only, both Off by default. */
export function CsatSurveySetting({
  checked,
  agentRequest,
  disabled,
  onChange,
  onAgentRequestChange,
}: {
  checked: boolean;
  agentRequest: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  onAgentRequestChange: (next: boolean) => void;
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
      <SwitchField
        layout="row"
        label={t('csat.agentRequest')}
        info={t('csat.agentRequestInfo')}
        testId="toggle-csat-agent-request"
        checked={agentRequest}
        disabled={disabled || !checked}
        onChange={onAgentRequestChange}
      />
    </section>
  );
}
