import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { ConversationsLabelsReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import { ReportExportContext } from './components/reportExport';
import { formatDateTime, labelsByPlatformPoints, platformName } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';

const SLUG = 'conversations-labels';

export function ConversationsLabelsReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ConversationsLabelsReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      from: filters.from || undefined,
      to: filters.to || undefined,
      day_hour: filters.day_hour || undefined,
      platform: filters.platform || undefined,
      channel_id: filters.channel_id || undefined,
      agent_id: filters.agent_id || undefined,
      session_id: filters.session_id || undefined,
    }),
    [filters]
  );
  const exportScope = useMemo(() => ({ slug: SLUG, params: filterParams }), [filterParams]);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore
          .getState()
          .api.getConversationsLabelsReport({ ...filterParams, page });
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

  // Bind every reference card (work order R7 B5): Labels Distribution,
  // Labels Distribution by Platform (one series per platform), and the
  // Labels per Session Details table.
  function resolveCard(card: ReportCardDef): ReportCardData {
    switch (card.id) {
      case 'labels-distribution':
        return {
          points: (data?.labels ?? []).map((row) => ({
            label: row.title,
            count: row.conversations_count,
          })),
          series: [{ key: 'count', nameKey: 'count' }],
          exportCard: 'labels',
        };
      case 'labels-distribution-platforms': {
        const rows = data?.labels_by_platform ?? [];
        const platforms = [...new Set(rows.map((row) => platformName(row.platform)))].slice(0, 8);
        const titles = [...new Set(rows.map((row) => row.title))].slice(0, 20);
        return {
          points: labelsByPlatformPoints(rows, platforms, titles),
          series: platforms.map((platform) => ({ key: platform, name: platform })),
          exportCard: 'labels_by_platform',
        };
      }
      case 'labels-per-session-details':
        return {
          rows: (data?.sessions ?? []).map((row) => ({
            __key: row.id,
            sessionId: `#${row.session_id}`,
            date: formatDateTime(row.created_at, data?.timezone),
            agentName: row.agent_name ?? '-',
            queue: row.workgroup_name ?? '-',
            platform: platformName(row.platform),
            channel: row.channel_name ?? '-',
            label: row.label,
            link: row.conversation_id,
          })),
          pagination: data?.pagination,
          onPageChange: setPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (07-labels.md), in order:
  // Date, Day Hour, Platform, Channel, Agent, Session ID.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-labels-date' },
    { key: 'day_hour', kind: 'dayHour', labelKey: 'reports.filters.dayHour', testId: 'filter-labels-hour' },
    {
      key: 'platform', kind: 'select', labelKey: 'reports.filters.platform', testId: 'filter-labels-platform',
      options: (options?.platforms ?? []).map((pl) => ({ value: pl, label: pl.replace('Channel::', '') })),
    },
    {
      key: 'channel_id', kind: 'select', labelKey: 'reports.filters.channel', testId: 'filter-labels-channel',
      options: (options?.channels ?? []).map((ch) => ({ value: String(ch.id), label: ch.name })),
    },
    {
      key: 'agent_id', kind: 'select', labelKey: 'reports.filters.agent', testId: 'filter-labels-agent',
      options: (options?.agents ?? []).map((ag) => ({ value: String(ag.id), label: ag.name })),
    },
    { key: 'session_id', kind: 'text', labelKey: 'reports.filters.sessionId', testId: 'filter-labels-session' },
  ];

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="conversations-labels-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.conversations-labels.title')}
          slug={SLUG}
          exportParams={filterParams}
        />

        <ReportFilters
          testId="labels-report-filters"
          className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 flex flex-wrap items-center gap-2.5"
          defs={filterDefs}
          values={filters}
          onChange={(key, value) => { setFilters((prev) => ({ ...prev, [key]: value })); setPage(1); }}
        />

        {loadError && (
          <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
            {loadError}
          </div>
        )}

        {/* Every reference card, from the structure (R7 B4) */}
        <ReportStructureCards
          dashboard="labels"
          tab="main"
          gridTestId="labels-report-grid"
          loading={loading}
          resolve={resolveCard}
        />
      </div>
    </ReportExportContext>
  );
}
