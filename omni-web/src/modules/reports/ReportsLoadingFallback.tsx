import { useTranslation } from 'react-i18next';

export function ReportsLoadingFallback() {
  const { t } = useTranslation();
  return <div className="p-6 text-sm text-[#6B7280]">{t('common.loading')}</div>;
}
