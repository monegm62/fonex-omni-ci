import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { CsatReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportTabPanel, ReportTabs, type ReportTabDef } from './components/ReportTabs';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import type { ReportChartPoint, ReportSeriesDef } from './components/reportChart';
import { ReportExportContext } from './components/reportExport';
import { listParam } from './components/reportFilterValues';
import { formatCount, formatDateTime, formatPct, platformName } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';

// Reference tabs (03-csat.md), in order.
const TABS: ReportTabDef[] = [
  { key: 'overall', labelKey: 'reports.tabs.csatOverall' },
  { key: 'agents', labelKey: 'reports.tabs.csatAgents' },
];

const SLUG = 'csat';
const DEFAULT_CSAT_GOAL_PCT = 80;
const CSAT_PCT_SERIES: ReportSeriesDef[] = [{ key: 'csatPct', nameKey: 'csatPct' }];

function breakdownPoints(
  rows: Array<{ name: string; csat_score_pct: number }> | undefined,
  stripPlatformPrefix = false
): ReportChartPoint[] {
  return (rows ?? []).map((row) => ({
    label: stripPlatformPrefix ? platformName(row.name) : row.name,
    csatPct: row.csat_score_pct,
  }));
}

function trendPoints(
  rows: Array<{ bucket: string; csat_score_pct: number }> | undefined
): ReportChartPoint[] {
  return (rows ?? []).map((row) => ({ label: row.bucket, csatPct: row.csat_score_pct }));
}

export function CsatReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [tab, setTab] = useState('overall');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CsatReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  // Dissatisfaction Reason is free text: sent as repeated
  // `dissatisfaction_reason[]=` params, never comma-joined (R8 B3).
  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      tab,
      from: filters.from || undefined,
      to: filters.to || undefined,
      platform: filters.platform || undefined,
      channel_id: filters.channel_id || undefined,
      agent_id: filters.agent_id || undefined,
      dissatisfaction_reason: listParam(filters.dissatisfaction_reason),
      session_id: filters.session_id || undefined,
    }),
    [tab, filters]
  );
  const exportScope = useMemo(() => ({ slug: SLUG, params: filterParams }), [filterParams]);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getCsatReport({ ...filterParams, page });
        if (!cancelled) setData(res);
      } catch (err) {
        if (!cancelled) {
          // R8 F11: never leave the previous numbers under an error.
          setData(null);
          setLoadError(err instanceof Error ? err.message : t('reports.loadError'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [filterParams, page, t]);

  const kpis = data?.kpis;
  const goal = data?.csat_goal_pct ?? DEFAULT_CSAT_GOAL_PCT;

  // CSATs = satisfied responses (rating >= 4), DSATs = the rest, from the
  // rating distribution the API already returns.
  const distribution = data?.distribution ?? [];
  const csats = data
    ? distribution.filter((row) => row.rating >= 4).reduce((sum, row) => sum + row.count, 0)
    : null;
  const dsats = data
    ? distribution.filter((row) => row.rating <= 3).reduce((sum, row) => sum + row.count, 0)
    : null;

  // Bind every reference card to the API series (work order R7 B5):
  // gauge, Dissatisfaction Reason donut, CSAT % by platform / channel /
  // day / week / month, and tab 2 CSAT % + Satisfaction Score by agent
  // with the Survey Responses table. CSAT % charts use a fixed 0-100
  // axis so the dashed Goal line is always visible (R8 F5).
  function resolveCard(card: ReportCardDef): ReportCardData {
    const pctChart = (points: ReportChartPoint[], exportCard: string): ReportCardData => ({
      points,
      series: CSAT_PCT_SERIES,
      goalValue: goal,
      percentScale: true,
      exportCard,
    });

    switch (card.id) {
      case 'surveys-sent':
        return { scalar: formatCount(kpis?.surveys_sent), exportCard: 'kpis' };
      case 'responses-received':
        return {
          testId: 'kpi-csat-responses',
          scalar: formatCount(kpis?.total_responses),
          exportCard: 'kpis',
        };
      case 'response-rate':
        return {
          testId: 'kpi-csat-response-rate',
          scalar: formatPct(kpis?.response_rate_pct),
          exportCard: 'kpis',
        };
      case 'csats':
        return { scalar: formatCount(csats), exportCard: 'distribution' };
      case 'dsats':
        return { scalar: formatCount(dsats), exportCard: 'distribution' };
      case 'csat-percentage':
        return {
          testId: 'kpi-csat-score',
          gaugeValue: kpis?.csat_score_pct ?? null,
          exportCard: 'kpis',
        };
      case 'dissatisfaction-reason':
        return {
          slices: (data?.dissatisfaction_reasons ?? []).map((row) => ({
            name: row.reason,
            value: row.count,
          })),
          exportCard: 'dissatisfaction_reasons',
        };
      case 'csat-platform':
        return pctChart(breakdownPoints(data?.by_platform, true), 'by_platform');
      case 'csat-channel':
        return pctChart(breakdownPoints(data?.by_channel), 'by_channel');
      case 'csat-daily':
        return pctChart(trendPoints(data?.trends?.daily ?? data?.trend), 'trends.daily');
      case 'csat-weekly':
        return pctChart(trendPoints(data?.trends?.weekly), 'trends.weekly');
      case 'csat-monthly':
        return pctChart(trendPoints(data?.trends?.monthly), 'trends.monthly');
      case 'csat-agent':
        return pctChart(breakdownPoints(data?.by_agent), 'by_agent');
      case 'satisfaction-score-agent':
        return {
          points: (data?.by_agent ?? []).map((row) => ({
            label: row.name,
            csats: row.csats,
            dsats: row.dsats,
          })),
          series: [
            { key: 'csats', nameKey: 'csats', color: '#12805C' },
            { key: 'dsats', nameKey: 'dsats', color: '#DC2626' },
          ],
          exportCard: 'by_agent',
        };
      case 'survey-responses-details':
        return {
          testId: 'csat-responses-table',
          rows: (data?.responses ?? []).map((row) => ({
            __key: row.id,
            sessionID: `#${row.session_id}`,
            sentDate: formatDateTime(row.sent_at, data?.timezone),
            responseDate: formatDateTime(row.created_at, data?.timezone),
            queueName: row.workgroup_name ?? '-',
            platform: platformName(row.platform),
            channel: row.channel_name ?? '-',
            agentName: row.agent_name ?? '-',
            satisfactionScore: row.rating,
            dissatisfactionReason: row.dissatisfaction_reason ?? '-',
            feedbackDetails: row.feedback_message ?? '-',
            link: row.conversation_id,
          })),
          pagination: data?.pagination,
          onPageChange: setPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (03-csat.md), in order:
  // Date, Platform, Channel, Agent, Dissatisfaction Reason, Session ID.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-csat-date' },
    {
      key: 'platform', kind: 'select', labelKey: 'reports.filters.platform', testId: 'filter-csat-platform',
      options: (options?.platforms ?? []).map((pl) => ({ value: pl, label: pl.replace('Channel::', '') })),
    },
    {
      key: 'channel_id', kind: 'select', labelKey: 'reports.filters.channel', testId: 'filter-csat-channel',
      options: (options?.channels ?? []).map((ch) => ({ value: String(ch.id), label: ch.name })),
    },
    {
      key: 'agent_id', kind: 'select', labelKey: 'reports.filters.agent', testId: 'filter-csat-agent',
      options: (options?.agents ?? []).map((ag) => ({ value: String(ag.id), label: ag.name })),
    },
    {
      key: 'dissatisfaction_reason', kind: 'select', freeText: true,
      labelKey: 'reports.filters.dissatisfactionReason',
      testId: 'filter-csat-dissatisfaction-reason',
      options: (options?.dissatisfaction_reasons ?? []).map((reason) => ({ value: reason, label: reason })),
    },
    { key: 'session_id', kind: 'text', labelKey: 'reports.filters.sessionId', testId: 'filter-csat-session' },
  ];

  function handleFilterChange(key: string, value: string): void {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="csat-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.csat.title')}
          slug={SLUG}
          exportParams={filterParams}
        />

        <ReportTabs
          testId="csat-report-tabs"
          tabTestIdPrefix="csat-tab"
          tabs={TABS}
          value={tab}
          onChange={(key) => {
            setTab(key);
            setPage(1);
          }}
        />

        <ReportTabPanel tabsId="csat-report-tabs" activeKey={tab} className="space-y-5">
          <ReportFilters
            testId="csat-report-filters"
            className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 flex flex-wrap items-center gap-2.5"
            defs={filterDefs}
            values={filters}
            onChange={handleFilterChange}
          />

          {loadError && (
            <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
              {loadError}
            </div>
          )}

          {/* Every reference card of this tab, from the structure (R7 B4) */}
          <ReportStructureCards
            dashboard="csat"
            tab={tab}
            gridTestId="csat-report-grid"
            loading={loading}
            resolve={resolveCard}
          />
        </ReportTabPanel>
      </div>
    </ReportExportContext>
  );
}
