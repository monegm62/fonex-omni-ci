import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { companyZone } from '@/lib/dates';

/** Beside a field where a time is typed: on whose clocks it is read. */
export function ZoneTip() {
  const { t } = useTranslation();
  return <InfoTip text={`${t('installation.timeZone')}: \u2068${companyZone()}\u2069`} />;
}
