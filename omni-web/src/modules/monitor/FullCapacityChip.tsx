import { useTranslation } from 'react-i18next';
import type { MonitorMemberRow } from '@/app/api';

/**
 * Phase 11 B2: "Full Capacity" chip (reference-exact label).
 * Always driven by the server's live `full_capacity` boolean — never counted in the browser.
 */
export function FullCapacityChip({ member }: { member: MonitorMemberRow }) {
  const { t } = useTranslation();
  if (member.full_capacity !== true) return null;

  return (
    <span
      data-testid={`member-full-capacity-${member.user_id}`}
      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FEF3C7] text-[#B45309] border border-[#FCD34D] shrink-0"
    >
      {t('capacity.fullCapacity')}
    </span>
  );
}
