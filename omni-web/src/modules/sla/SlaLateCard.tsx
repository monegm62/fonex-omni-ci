import { TimerOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';

/** Realtime Monitor: conversations past an SLA due time. Rendered only while SLA policies are On. */
export function SlaLateCard({ count }: { count: number | string }) {
  const { t } = useTranslation();
  return (
    <div data-testid="overview-card-late" className="bg-white rounded-[12px] border border-[#E5E7EB] px-4 py-3.5">
      <div className="flex items-center gap-3 mb-2.5">
        <span className="h-9 w-9 rounded-full inline-flex items-center justify-center shrink-0 bg-red-50 text-red-700">
          <TimerOff className="h-[18px] w-[18px]" />
        </span>
        <span data-testid="overview-count-late" className="text-[22px] font-bold text-[#1A1D24] leading-none tabular-nums">
          {count}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-[13px] font-medium text-[#1A1D24] truncate">{t('sla.breachedConversations')}</span>
        <InfoTip text={t('sla.lateInfo')} testId="overview-info-late" />
      </div>
    </div>
  );
}
