import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import { useReportsStore } from '@/stores/reports.store';
import type { HistoricalPerformanceReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportTabPanel, ReportTabs, type ReportTabDef } from './components/ReportTabs';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import type { ReportChartPoint, ReportSeriesDef } from './components/reportChart';
import { ReportExportContext } from './components/reportExport';
import { isAgentFilterHidden } from './components/reportFilterValues';
import {
  CONVERSATION_SERIES,
  METRICS_SERIES,
  breakdownPoints,
  detailTableRows,
  formatCount,
  formatMinutes,
  metricsPoints,
} from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';
import { durationScalar, formatDurationSec } from './formatDuration';
import { SlaReportPanel } from '@/modules/sla/SlaReportPanel';

// Reference tabs (02-historical.md), in order.
const TABS: ReportTabDef[] = [
  { key: 'overall', labelKey: 'reports.tabs.overallSessions' },
  { key: 'routed', labelKey: 'reports.tabs.routed' },
  { key: 'misses', labelKey: 'reports.tabs.misses' },
  { key: 'transfers', labelKey: 'reports.tabs.transfers' },
  { key: 'manual_joined', labelKey: 'reports.tabs.manualJoined' },
  { key: 'abandoned', labelKey: 'reports.tabs.abandoned' },
  { key: 'metrics', labelKey: 'reports.tabs.metricsPerformance' },
];

const SLUG = 'historical-performance';

const ABANDONED_SERIES: ReportSeriesDef[] = [
  { key: 'abandoned', nameKey: 'abandonedConversations', color: '#FE7312' },
];

function trendPoints(
  rows: Array<{ bucket: string; total: number; routed?: number; resolved: number }> | undefined
): ReportChartPoint[] {
  return (rows ?? []).map((row) => ({
    label: row.bucket,
    total: row.total,
    routed: row.routed ?? 0,
    resolved: row.resolved,
  }));
}

function abandonedPoints(
  rows: Array<{ bucket: string; abandoned: number }> | undefined
): ReportChartPoint[] {
  return (rows ?? []).map((row) => ({ label: row.bucket, abandoned: row.abandoned }));
}

export function HistoricalPerformanceReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);
  const tabs = options?.sla_enabled ? [...TABS, { key: 'sla', labelKey: 'sla.short' }] : TABS;

  const [tab, setTab] = useState('overall');
  // R8 F4: independent pages for the Assigned table (`page`) and the
  // Handled table (`handled_page`) of the Routed tab.
  const [assignedPage, setAssignedPage] = useState(1);
  const [handledPage, setHandledPage] = useState(1);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [data, setData] = useState<HistoricalPerformanceReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  function resetPages(): void {
    setAssignedPage(1);
    setHandledPage(1);
  }

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  // R8 F3: a filter the tab hides (Agent on Transfers / Abandoned) is
  // not sent with the request or the export.
  const agentFilterHidden = isAgentFilterHidden(tab);
  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      tab,
      from: filters.from || undefined,
      to: filters.to || undefined,
      day_hour: filters.day_hour || undefined,
      platform: filters.platform || undefined,
      channel_id: filters.channel_id || undefined,
      workgroup_id: filters.workgroup_id || undefined,
      agent_id: agentFilterHidden ? undefined : filters.agent_id || undefined,
      session_id: filters.session_id || undefined,
    }),
    [tab, filters, agentFilterHidden]
  );
  const exportScope = useMemo(() => ({ slug: SLUG, params: filterParams }), [filterParams]);

  useEffect(() => {
    // The SLA tab loads its own report.
    if (filterParams.tab === 'sla') return;
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getHistoricalPerformanceReport({
          ...filterParams,
          page: assignedPage,
          handled_page: filterParams.tab === 'routed' ? handledPage : undefined,
        });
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
  }, [filterParams, assignedPage, handledPage, t]);

  const kpis = data?.kpis;
  const timezone = resolveWorkspaceTimezone(data?.timezone ?? options?.timezone);
  const detailRows = (kind: 'assigned' | 'handled' | 'event' | 'abandoned') =>
    detailTableRows(
      kind === 'handled' ? (data?.handled_rows ?? []) : (data?.rows ?? []),
      kind,
      timezone,
      { yes: t('reports.yes'), no: t('reports.no') },
      formatDurationSec
    );

  // Bind every reference card to the API series (work order R7
  // B5/B11): daily/weekly/monthly conversation lines, abandoned by
  // channel and by day/week/month, Metrics Performance by queue /
  // channel / platform / day hour / resolved month, the
  // misses/transfers/manual-joined event scalars, and the six detail
  // tables (Assigned/Handled/Missed/Transfers/Manual Joined/Abandoned,
  // R7 B12). `exportCard` is the response key the server exporter uses
  // for that card (R8 F1).
  function resolveCard(card: ReportCardDef): ReportCardData {
    const kpi = (scalar: string | null, testId?: string): ReportCardData => ({
      testId,
      scalar,
      exportCard: 'kpis',
    });

    switch (card.id) {
      case 'total-number-of-conversations':
        return kpi(formatCount(kpis?.total_conversations), 'kpi-hist-total');
      case 'total-routed-conversations-to-agent':
        return kpi(formatCount(kpis?.routed_conversations));
      case 'operational-routed-conversations-to-agent':
        return kpi(formatCount(kpis?.operational_routed_conversations));
      case 'handled-conversations-by-agents':
        return kpi(formatCount(kpis?.handled_conversations));
      case 'abandoned-conversations':
        return kpi(formatCount(kpis?.abandoned_conversations));
      case 'misses-impacted-conversations':
        return kpi(formatCount(kpis?.misses_impacted_count));
      case 'agents-misses':
        return kpi(formatCount(kpis?.misses_count));
      case 'agents-transfers':
        return kpi(formatCount(kpis?.transfers_count));
      case 'manual-joined-conversations':
        return kpi(formatCount(kpis?.manual_joined_count));
      case 'total-waiting-time-avg':
        return kpi(durationScalar(kpis?.avg_wait_sec));
      case 'operational-waiting-time-avg':
        return kpi(durationScalar(kpis?.avg_operational_wait_sec));
      case 'average-first-response-time':
        return kpi(durationScalar(kpis?.avg_first_response_sec));
      case 'average-handling-time':
        return kpi(durationScalar(kpis?.avg_handle_time_sec ?? kpis?.avg_resolution_sec));
      case 'conversations-platforms':
        return {
          points: breakdownPoints(data?.by_platform ?? [], true),
          series: CONVERSATION_SERIES,
          exportCard: 'by_platform',
        };
      case 'conversations-channels':
        return {
          points: breakdownPoints(data?.by_channel ?? []),
          series: CONVERSATION_SERIES,
          exportCard: 'by_channel',
        };
      case 'conversations-day-hour':
        return {
          points: (data?.by_day_hour ?? []).map((row) => ({
            label: `${String(row.hour).padStart(2, '0')}:00`,
            total: row.total,
            routed: row.routed,
            resolved: row.resolved,
          })),
          series: CONVERSATION_SERIES,
          exportCard: 'by_day_hour',
        };
      case 'conversations-daily':
        return {
          points: trendPoints(data?.trends?.daily ?? data?.trend),
          series: CONVERSATION_SERIES,
          exportCard: 'trends.daily',
        };
      case 'conversations-weekly':
        return {
          points: trendPoints(data?.trends?.weekly),
          series: CONVERSATION_SERIES,
          exportCard: 'trends.weekly',
        };
      case 'conversations-monthly':
        return {
          points: trendPoints(data?.trends?.monthly),
          series: CONVERSATION_SERIES,
          exportCard: 'trends.monthly',
        };
      case 'abandoned-conversations-channels':
        return {
          points: breakdownPoints(data?.by_channel ?? []),
          series: ABANDONED_SERIES,
          exportCard: 'by_channel',
        };
      case 'abandoned-conversations-daily':
        return {
          points: abandonedPoints(data?.abandoned_trends?.daily),
          series: ABANDONED_SERIES,
          exportCard: 'abandoned_trends.daily',
        };
      case 'abandoned-conversations-weekly':
        return {
          points: abandonedPoints(data?.abandoned_trends?.weekly),
          series: ABANDONED_SERIES,
          exportCard: 'abandoned_trends.weekly',
        };
      case 'abandoned-conversations-monthly':
        return {
          points: abandonedPoints(data?.abandoned_trends?.monthly),
          series: ABANDONED_SERIES,
          exportCard: 'abandoned_trends.monthly',
        };
      case 'metrics-performance-queues':
        return {
          points: metricsPoints(data?.by_workgroup ?? []),
          series: METRICS_SERIES,
          exportCard: 'by_workgroup',
        };
      case 'metrics-performance-channels':
        return {
          points: metricsPoints(data?.by_channel ?? []),
          series: METRICS_SERIES,
          exportCard: 'by_channel',
        };
      case 'metrics-performance-platforms':
        return {
          points: metricsPoints(data?.by_platform ?? []),
          series: METRICS_SERIES,
          exportCard: 'by_platform',
        };
      case 'metrics-performance-day-hour':
        return {
          points: metricsPoints(data?.by_day_hour ?? []),
          series: METRICS_SERIES,
          exportCard: 'by_day_hour',
        };
      case 'metrics-performance-monthly':
        return {
          points: metricsPoints(data?.metrics_monthly ?? []),
          series: METRICS_SERIES,
          exportCard: 'metrics_monthly',
        };
      case 'agent-score-board':
        return {
          rows: (data?.by_agent ?? []).map((row) => ({
            __key: `${row.id ?? 'none'}-${row.name}`,
            agent: row.name,
            assigned: row.total,
            resolved: row.resolved,
            missed: row.missed_count ?? '-',
            transferred: row.transferred_count ?? '-',
            avgFRTMin: formatMinutes(row.avg_first_response_sec),
            avgHandlingTimeMin: formatMinutes(row.avg_handle_time_sec ?? row.avg_resolution_sec),
            avgCSAT: row.avg_csat == null ? '-' : row.avg_csat.toFixed(2),
          })),
          exportCard: 'by_agent',
        };
      case 'assigned-conversations-details':
        return {
          rows: detailRows('assigned'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      case 'handled-conversations-details':
        return {
          rows: detailRows('handled'),
          pagination: data?.handled_pagination,
          onPageChange: setHandledPage,
          exportCard: 'handled_rows',
        };
      case 'missed-conversations-details':
      case 'agents-transfers-details':
      case 'manual-joined-conversations-details':
        return {
          rows: detailRows('event'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      case 'abandoned-conversations-details':
        return {
          rows: detailRows('abandoned'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (02-historical.md), in order:
  // Date, Day Hour, Platform, Channel, Queues, Agent, Session ID.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-historical-date' },
    { key: 'day_hour', kind: 'dayHour', labelKey: 'reports.filters.dayHour', testId: 'filter-historical-hour' },
    {
      key: 'platform', kind: 'select', labelKey: 'reports.filters.platform', testId: 'filter-historical-platform',
      options: (options?.platforms ?? []).map((pl) => ({ value: pl, label: pl.replace('Channel::', '') })),
    },
    {
      key: 'channel_id', kind: 'select', labelKey: 'reports.filters.channel', testId: 'filter-historical-channel',
      options: (options?.channels ?? []).map((ch) => ({ value: String(ch.id), label: ch.name })),
    },
    {
      key: 'workgroup_id', kind: 'select', labelKey: 'reports.filters.queues', testId: 'filter-historical-workgroup',
      options: (options?.workgroups ?? []).map((wg) => ({ value: String(wg.id), label: wg.name })),
    },
    {
      key: 'agent_id', kind: 'select', labelKey: 'reports.filters.agent', testId: 'filter-historical-agent',
      options: (options?.agents ?? []).map((ag) => ({ value: String(ag.id), label: ag.name })),
    },
    { key: 'session_id', kind: 'text', labelKey: 'reports.filters.sessionId', testId: 'filter-historical-session' },
  ];

  return (
    <ReportExportContext value={tab === 'sla' ? { slug: 'sla', params: filterParams } : exportScope}>
      <div data-testid="historical-performance-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.historical-performance.title')}
          slug={tab === 'sla' ? 'sla' : SLUG}
          exportParams={filterParams}
        />

        <ReportTabs
          testId="historical-report-tabs"
          tabTestIdPrefix="historical-tab"
          tabs={tabs}
          value={tab}
          onChange={(key) => {
            setTab(key);
            resetPages();
          }}
        />

        <ReportTabPanel tabsId="historical-report-tabs" activeKey={tab} className="space-y-5">
          <ReportFilters
            testId="historical-report-filters"
            className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 flex flex-wrap items-center gap-2.5"
            defs={
              // The SLA report has dates, workgroup and agent. R7 C7: no Agent filter on Transfers/Abandoned.
              tab === 'sla'
                ? filterDefs.filter((def) => ['date', 'workgroup_id', 'agent_id'].includes(def.key))
                : agentFilterHidden ? filterDefs.filter((def) => def.key !== 'agent_id') : filterDefs
            }
            values={filters}
            onChange={(key, value) => {
              setFilters((prev) => ({ ...prev, [key]: value }));
              resetPages();
            }}
          />

          {loadError && (
            <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
              {loadError}
            </div>
          )}

          {/* Every reference card of this tab, from the structure (R7 B4) */}
          {tab === 'sla' ? (
            <SlaReportPanel params={filterParams} />
          ) : (
            <ReportStructureCards
              dashboard="historical"
              tab={tab}
              gridTestId="historical-report-grid"
              loading={loading}
              resolve={resolveCard}
            />
          )}
        </ReportTabPanel>
      </div>
    </ReportExportContext>
  );
}
