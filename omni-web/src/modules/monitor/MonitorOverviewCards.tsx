import {
  AlarmClock,
  Bot,
  CheckCheck,
  Hourglass,
  Inbox,
  MessagesSquare,
  UserCheck,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/components/shared/Tooltip';
import type { MonitorOverviewCounts, MonitorStatusKey } from '@/app/api';
import { OVERVIEW_ALL_STYLE, STATUS_VISUAL_STYLES } from './monitorFormatters';
import { SlaLateCard } from '@/modules/sla/SlaLateCard';

export interface MonitorOverviewCardsProps {
  overview: MonitorOverviewCounts;
  activeStatus?: MonitorStatusKey | '';
  onSelectStatus: (status: MonitorStatusKey | '') => void;
}

interface CardDef {
  key: 'all' | MonitorStatusKey;
  statusFilter: MonitorStatusKey | '';
  iconBg: string;
  iconColor: string;
}

const CARDS: CardDef[] = [
  { key: 'all', statusFilter: '', ...OVERVIEW_ALL_STYLE },
  { key: 'with_operator', statusFilter: 'with_operator', ...STATUS_VISUAL_STYLES.with_operator },
  { key: 'queued', statusFilter: 'queued', ...STATUS_VISUAL_STYLES.queued },
  { key: 'pending', statusFilter: 'pending', ...STATUS_VISUAL_STYLES.pending },
  { key: 'active', statusFilter: 'active', ...STATUS_VISUAL_STYLES.active },
  { key: 'snoozed', statusFilter: 'snoozed', ...STATUS_VISUAL_STYLES.snoozed },
  { key: 'resolved', statusFilter: 'resolved', ...STATUS_VISUAL_STYLES.resolved },
];

function CardIcon({ cardKey }: { cardKey: CardDef['key'] }) {
  if (cardKey === 'all') return <MessagesSquare className="h-[18px] w-[18px]" />;
  if (cardKey === 'with_operator') return <Bot className="h-[18px] w-[18px]" />;
  if (cardKey === 'queued') return <Inbox className="h-[18px] w-[18px]" />;
  if (cardKey === 'pending') return <Hourglass className="h-[18px] w-[18px]" />;
  if (cardKey === 'active') return <UserCheck className="h-[18px] w-[18px]" />;
  if (cardKey === 'snoozed') return <AlarmClock className="h-[18px] w-[18px]" />;
  return <CheckCheck className="h-[18px] w-[18px]" />;
}

export function MonitorOverviewCards({
  overview,
  activeStatus = '',
  onSelectStatus,
}: MonitorOverviewCardsProps) {
  const { t } = useTranslation();

  return (
    <div
      data-testid="monitor-overview-cards"
      className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3"
    >
      {overview.late !== undefined && <SlaLateCard count={overview.late} />}
      {CARDS.map((card) => (
        <div
          key={card.key}
          data-testid={`overview-card-${card.key}`}
          className={clsx(
            'relative bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_4px_rgba(0,0,0,0.03)] px-4 py-3.5 transition-all hover:border-[var(--omni-primary)]/40',
            activeStatus === card.statusFilter &&
              card.key !== 'all' &&
              'ring-1 ring-[var(--omni-primary)] border-[var(--omni-primary)]'
          )}
        >
          <div className="flex items-center gap-3 mb-2.5">
            <span
              className={clsx(
                'h-9 w-9 rounded-full inline-flex items-center justify-center shrink-0',
                card.iconBg,
                card.iconColor
              )}
            >
              <CardIcon cardKey={card.key} />
            </span>
            <span
              data-testid={`overview-count-${card.key}`}
              className="text-[22px] font-bold text-[#1A1D24] leading-none tabular-nums"
            >
              {overview[card.key] ?? 0}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid={`overview-link-${card.key}`}
              className="text-[13px] font-medium text-[#1A1D24] underline underline-offset-2 decoration-[#1A1D24]/70 hover:text-[var(--omni-primary)] hover:decoration-[var(--omni-primary)] truncate cursor-pointer text-start"
              onClick={() => onSelectStatus(card.statusFilter)}
            >
              {t(`monitor.cards.${card.key}`)}
            </button>

            <Tooltip
              content={t(`monitor.tooltips.${card.key}`)}
              testId={`overview-info-${card.key}`}
              tooltipTestId={`overview-tooltip-${card.key}`}
              triggerClassName="text-[#6B7280] hover:text-[var(--omni-primary)] shrink-0 cursor-pointer"
              panelClassName="absolute z-30 start-0 top-[calc(100%+6px)] w-64 rounded-lg bg-[#1A1D24] text-white text-[11.5px] leading-relaxed px-3 py-2 shadow-lg pointer-events-none"
            />
          </div>
        </div>
      ))}
    </div>
  );
}
