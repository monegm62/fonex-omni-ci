import { useEffect } from 'react';
import { ArrowRight, CalendarClock, ChartColumn, Megaphone, Radio, Search, ShoppingCart, Smile, Tags, Users, type LucideIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { useReportsStore } from '@/stores/reports.store';

interface ReportCardDef {
  slug: string;
  route: string;
  Icon: LucideIcon;
}

const PRIMARY_CARDS: ReportCardDef[] = [
  { slug: 'live-performance', route: '/supervisor/reports/live-performance', Icon: Radio },
  { slug: 'historical-performance', route: '/supervisor/reports/historical-performance', Icon: ChartColumn },
  { slug: 'csat', route: '/supervisor/reports/csat', Icon: Smile },
  { slug: 'agents-adherence', route: '/supervisor/reports/agents-adherence', Icon: CalendarClock },
  { slug: 'text-search', route: '/supervisor/reports/text-search', Icon: Search },
  { slug: 'sales-insights', route: '/supervisor/reports/sales-insights', Icon: ShoppingCart },
  { slug: 'conversations-labels', route: '/supervisor/reports/conversations-labels', Icon: Tags },
  { slug: 'ads', route: '/supervisor/reports/ads', Icon: Megaphone },
];

const AGENT_CARDS: ReportCardDef[] = [
  { slug: 'agents-activity', route: '/supervisor/reports/agents/activity', Icon: Users },
  { slug: 'agents-performance', route: '/supervisor/reports/agents/performance', Icon: Users },
];

/** Reports hub [07] (R7 C5): breadcrumb shows only "Reports"; card descriptions #6B7280; "VIEW →" kept. */
export function ReportsHubView() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  useEffect(() => {
    void useReportsStore.getState().fetchCatalog();
  }, []);

  return (
    <div data-testid="reports-hub-view" className="space-y-6">
      <OmniBreadcrumbCard
        items={[{ label: t('reports.title') }]}
      />

      <div
        data-testid="reports-primary-grid"
        className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5"
      >
        {PRIMARY_CARDS.map((card) => (
          <button
            key={card.slug}
            type="button"
            data-testid={`report-card-${card.slug}`}
            onClick={() => void navigate(card.route)}
            className="group text-start bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] hover:border-[var(--omni-primary)] hover:shadow-md transition-all p-6 flex flex-col justify-between min-h-[210px] cursor-pointer"
          >
            <div>
              <div className="h-10 w-10 rounded-[8px] bg-[#F3F4F6] text-[#4B5563] group-hover:bg-[var(--omni-tint-strong)] group-hover:text-[var(--omni-primary)] inline-flex items-center justify-center mb-5 transition-colors">
                <card.Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-[16px] font-semibold text-[#1A1D24] mb-2">
                {t(`reports.cards.${card.slug}.title`)}
              </h2>
              <p className="text-[13px] text-[#6B7280] leading-relaxed">
                {t(`reports.cards.${card.slug}.description`)}
              </p>
            </div>

            <div className="mt-5 inline-flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--omni-primary)]">
              <span>{t('reports.view')}</span>
              <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180 transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>
        ))}
      </div>

      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-[#374151]">
          {t('reports.agentReportsHeading')}
        </h2>
        <div
          data-testid="reports-agents-grid"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5"
        >
          {AGENT_CARDS.map((card) => (
            <button
              key={card.slug}
              type="button"
              data-testid={`report-card-${card.slug}`}
              onClick={() => void navigate(card.route)}
              className="group text-start bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] hover:border-[var(--omni-primary)] hover:shadow-md transition-all p-6 flex flex-col justify-between min-h-[180px] cursor-pointer"
            >
              <div>
                <div className="h-10 w-10 rounded-[8px] bg-[#F3F4F6] text-[#4B5563] group-hover:bg-[var(--omni-tint-strong)] group-hover:text-[var(--omni-primary)] inline-flex items-center justify-center mb-4 transition-colors">
                  <card.Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h3 className="text-[16px] font-semibold text-[#1A1D24] mb-2">
                  {t(`reports.cards.${card.slug}.title`)}
                </h3>
                <p className="text-[13px] text-[#6B7280] leading-relaxed">
                  {t(`reports.cards.${card.slug}.description`)}
                </p>
              </div>

              <div className="mt-4 inline-flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--omni-primary)]">
                <span>{t('reports.view')}</span>
                <ArrowRight className="h-3.5 w-3.5 rtl:rotate-180" />
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
