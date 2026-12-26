import { useEffect, useMemo, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import { useReportsStore } from '@/stores/reports.store';
import type { LivePerformanceReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportTabPanel, ReportTabs, type ReportTabDef } from './components/ReportTabs';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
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

// Reference tabs (01-live-performance.md), in order.
const TABS: ReportTabDef[] = [
  { key: 'overall', labelKey: 'reports.tabs.overallConversations' },
  { key: 'routed', labelKey: 'reports.tabs.routed' },
  { key: 'misses', labelKey: 'reports.tabs.misses' },
  { key: 'transfers', labelKey: 'reports.tabs.transfers' },
  { key: 'manual_joined', labelKey: 'reports.tabs.manualJoined' },
  { key: 'abandoned', labelKey: 'reports.tabs.abandoned' },
  { key: 'metrics', labelKey: 'reports.tabs.metricsPerformance' },
];

type LiveTab = 'overall' | 'routed' | 'misses' | 'transfers' | 'manual_joined' | 'abandoned' | 'metrics';

const SLUG = 'live-performance';

export function LivePerformanceReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [tab, setTab] = useState<LiveTab>('overall');
  const [date, setDate] = useState('');
  const [dayHour, setDayHour] = useState('');
  const [workgroupId, setWorkgroupId] = useState('');
  const [platform, setPlatform] = useState('');
  const [channelId, setChannelId] = useState('');
  const [agentId, setAgentId] = useState('');
  const [sessionIdInput, setSessionIdInput] = useState('');
  const [sessionId, setSessionId] = useState('');
  // R8 F4: the Routed tab has two tables, each with its own page. The
  // Assigned table (and the single detail table of every other tab) is
  // sent as `page`, the Handled table as `handled_page`.
  const [assignedPage, setAssignedPage] = useState(1);
  const [handledPage, setHandledPage] = useState(1);

  const [data, setData] = useState<LivePerformanceReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  function resetPages(): void {
    setAssignedPage(1);
    setHandledPage(1);
  }

  // The pages go back to 1 only when the typed Session ID really changes,
  // not on the first render (R8 review: the mount run reset a page the user
  // had just picked).
  const appliedSessionId = useRef('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = sessionIdInput.trim();
      if (next === appliedSessionId.current) return;
      appliedSessionId.current = next;
      setSessionId(next);
      setAssignedPage(1);
      setHandledPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [sessionIdInput]);

  useEffect(() => {
    if (!useReportsStore.getState().options) {
      void useReportsStore.getState().fetchCatalog();
    }
  }, []);

  // R8 F3: a filter the tab hides (Agent on Transfers / Abandoned) is
  // not sent with the request or the export.
  const agentFilterHidden = isAgentFilterHidden(tab);
  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      tab,
      date: date || undefined,
      day_hour: dayHour || undefined,
      workgroup_id: workgroupId || undefined,
      platform: platform || undefined,
      channel_id: channelId || undefined,
      agent_id: agentFilterHidden ? undefined : agentId || undefined,
      session_id: sessionId || undefined,
    }),
    [tab, date, dayHour, workgroupId, platform, channelId, agentId, agentFilterHidden, sessionId]
  );
  const exportScope = useMemo(() => ({ slug: SLUG, params: filterParams }), [filterParams]);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getLivePerformanceReport({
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

  // Bind the API data to each structure card (R7 B4/B5/B9): KPIs
  // including total/operational waiting and misses-impacted, the
  // Conversations platform/channel bars, Conversations/Abandoned by
  // Day Hour lines, the Metrics Performance bars, the two text notes,
  // the Agent Score Board, and the detail tables (Assigned/Handled/
  // Missed/Transfers/Manual Joined/Abandoned, R7 B10). `exportCard` is
  // the response key the server exporter uses for that card (R8 F1).
  function resolveCard(card: ReportCardDef): ReportCardData {
    const rows = data?.rows ?? [];
    const detailRows = (kind: 'assigned' | 'event' | 'abandoned') =>
      detailTableRows(rows, kind, timezone, { yes: t('reports.yes'), no: t('reports.no') }, formatDurationSec);
    const kpi = (scalar: string | null, testId?: string): ReportCardData => ({
      testId,
      scalar,
      exportCard: 'kpis',
    });

    switch (card.id) {
      case 'note-0-0':
        return { titleParams: { tz: timezone } };
      case 'total-number-of-conversations':
        return kpi(formatCount(kpis?.total_conversations), 'kpi-live-total');
      case 'total-routed-conversations-to-agent':
        return kpi(formatCount(kpis?.routed_conversations), 'kpi-live-routed');
      case 'handled-conversations-by-agents':
        return kpi(formatCount(kpis?.handled_conversations), 'kpi-live-handled');
      case 'abandoned-conversations':
        return kpi(formatCount(kpis?.abandoned_conversations), 'kpi-live-abandoned');
      case 'agents-misses':
        return kpi(formatCount(kpis?.misses_count), 'kpi-live-misses');
      case 'missed-impacted-conversations':
        return kpi(formatCount(kpis?.misses_impacted_count));
      case 'operational-routed-conversations-to-agent':
        return kpi(formatCount(kpis?.operational_routed_conversations));
      case 'total-waiting-time-avg':
        return kpi(durationScalar(kpis?.avg_wait_sec));
      case 'operational-waiting-time-avg':
        return kpi(durationScalar(kpis?.avg_operational_wait_sec));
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
      case 'agents-transfers':
        return kpi(formatCount(kpis?.transfers_count), 'kpi-live-transfers');
      case 'manual-joined-conversations':
        return kpi(formatCount(kpis?.manual_joined_count), 'kpi-live-manual-joined');
      case 'average-first-response-time':
        return kpi(durationScalar(kpis?.avg_first_response_sec), 'kpi-live-frt');
      case 'average-handling-time':
        return kpi(
          durationScalar(kpis?.avg_handle_time_sec ?? kpis?.avg_resolution_sec),
          'kpi-live-aht'
        );
      case 'conversations-day-hour':
        return {
          points: (data?.series ?? []).map((point) => ({
            label: point.label,
            total: point.total,
            routed: point.routed,
            handled: point.handled,
          })),
          series: [
            { key: 'total', nameKey: 'allConversations' },
            { key: 'routed', nameKey: 'routedConversations' },
            { key: 'handled', nameKey: 'handledConversations' },
          ],
          exportCard: 'series',
        };
      case 'abandoned-conversations-day-hour':
        return {
          points: (data?.series ?? []).map((point) => ({
            label: point.label,
            abandoned: point.abandoned,
          })),
          series: [{ key: 'abandoned', nameKey: 'abandonedConversations', color: '#FE7312' }],
          exportCard: 'series',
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
      case 'handled-conversations-details':
        return {
          rows: detailTableRows(data?.handled_rows ?? [], 'handled', timezone,
            { yes: t('reports.yes'), no: t('reports.no') }, formatDurationSec),
          pagination: data?.handled_pagination,
          onPageChange: setHandledPage,
          exportCard: 'handled_rows',
        };
      case 'assigned-conversations-details':
        return {
          testId: 'live-report-table',
          rows: detailRows('assigned'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      case 'missed-conversations-details':
      case 'agents-transfers-details':
      case 'manual-joined-conversations-details':
        return {
          testId: 'live-report-table',
          rows: detailRows('event'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      case 'abandoned-conversations-details':
        return {
          testId: 'live-report-table',
          rows: detailRows('abandoned'),
          pagination: data?.pagination,
          onPageChange: setAssignedPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (01-live-performance.md), in order:
  // Date, Day Hour, Queues, Platform, Channel, Agents, Session ID.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'date', labelKey: 'reports.filters.date', testId: 'filter-live-date' },
    { key: 'day_hour', kind: 'dayHour', labelKey: 'reports.filters.dayHour', testId: 'filter-live-hour' },
    {
      key: 'workgroup_id', kind: 'select', labelKey: 'reports.filters.queues', testId: 'filter-live-workgroup',
      options: (options?.workgroups ?? []).map((wg) => ({ value: String(wg.id), label: wg.name })),
    },
    {
      key: 'platform', kind: 'select', labelKey: 'reports.filters.platform', testId: 'filter-live-platform',
      options: (options?.platforms ?? []).map((pl) => ({ value: pl, label: pl.replace('Channel::', '') })),
    },
    {
      key: 'channel_id', kind: 'select', labelKey: 'reports.filters.channel', testId: 'filter-live-channel',
      options: (options?.channels ?? []).map((ch) => ({ value: String(ch.id), label: ch.name })),
    },
    {
      key: 'agent_id', kind: 'select', labelKey: 'reports.filters.agents', testId: 'filter-live-agent',
      options: (options?.agents ?? []).map((ag) => ({ value: String(ag.id), label: ag.name })),
    },
    { key: 'session_id', kind: 'text', labelKey: 'reports.filters.sessionId', testId: 'filter-live-session' },
  ];

  function handleFilterChange(key: string, value: string): void {
    if (key === 'session_id') {
      setSessionIdInput(value);
      return;
    }
    if (key === 'date') setDate(value);
    else if (key === 'day_hour') setDayHour(value);
    else if (key === 'workgroup_id') setWorkgroupId(value);
    else if (key === 'platform') setPlatform(value);
    else if (key === 'channel_id') setChannelId(value);
    else if (key === 'agent_id') setAgentId(value);
    resetPages();
  }

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="live-performance-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.live-performance.title')}
          slug={SLUG}
          exportParams={filterParams}
        />

        <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-6 space-y-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
          {loadError && (
            <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
              {loadError}
            </div>
          )}

          <ReportTabs
            testId="live-report-tabs"
            tabTestIdPrefix="live-tab"
            tabs={TABS}
            value={tab}
            onChange={(key) => {
              setTab(key as LiveTab);
              resetPages();
            }}
          />

          <ReportTabPanel tabsId="live-report-tabs" activeKey={tab} className="space-y-5">
            {/* Reference filters, in order (R7 B1) */}
            <ReportFilters
              testId="live-report-filters"
              defs={
                // R7 C7 filters per tab: no Agent filter on Transfers/Abandoned.
                agentFilterHidden ? filterDefs.filter((def) => def.key !== 'agent_id') : filterDefs
              }
              values={{
                date,
                day_hour: dayHour,
                workgroup_id: workgroupId,
                platform,
                channel_id: channelId,
                agent_id: agentId,
                session_id: sessionIdInput,
              }}
              onChange={handleFilterChange}
            />

            {/* Every reference card of this tab, from the structure (R7 B4) */}
            <ReportStructureCards
              dashboard="live"
              tab={tab}
              gridTestId="live-report-grid"
              loading={loading}
              resolve={resolveCard}
            />
          </ReportTabPanel>
        </div>
      </div>
    </ReportExportContext>
  );
}
