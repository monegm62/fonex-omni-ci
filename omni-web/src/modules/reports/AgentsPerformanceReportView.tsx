import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { AgentsPerformanceReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportKpiCard } from './components/ReportKpiCard';
import { ReportDataTable } from './components/ReportDataTable';
import { ReportFilters } from './components/ReportFilters';
import { ReportExportContext } from './components/reportExport';
import { formatDurationSec } from './formatDuration';

export function AgentsPerformanceReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [workgroupId, setWorkgroupId] = useState('');
  const [data, setData] = useState<AgentsPerformanceReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      from: from || undefined,
      to: to || undefined,
      workgroup_id: workgroupId || undefined,
    }),
    [from, to, workgroupId]
  );
  const exportScope = useMemo(
    () => ({ slug: 'agents-performance', params: filterParams }),
    [filterParams]
  );

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getAgentsPerformanceReport(filterParams);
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
  }, [filterParams, t]);

  const kpis = data?.kpis;

  return (
    <ReportExportContext value={exportScope}>
    <div data-testid="agents-performance-report-view" className="space-y-5">
      <ReportHeaderBar
        title={t('reports.cards.agents-performance.title')}
        slug="agents-performance"
        exportParams={filterParams}
      />

      <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-5">
        <ReportFilters
          testId="filter-performance-bar"
          defs={[
            { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-performance-date' },
            {
              key: 'workgroup_id', kind: 'select', labelKey: 'reports.filters.queues',
              testId: 'filter-performance-workgroup',
              options: (options?.workgroups ?? []).map((wg) => ({ value: String(wg.id), label: wg.name })),
            },
          ]}
          values={{ from, to, workgroup_id: workgroupId }}
          onChange={(key, value) => {
            if (key === 'from') setFrom(value);
            else if (key === 'to') setTo(value);
            else if (key === 'workgroup_id') setWorkgroupId(value);
          }}
        />
      </div>

      {loadError && (
        <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
          {loadError}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* R8 F11: no data shows the empty state, never a made-up 0. */}
        <ReportKpiCard testId="kpi-perf-handled" label={t('reports.kpis.handledByAgents')} value={kpis?.total_handled} tooltip={t('reports.tooltips.handledByAgents')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-perf-resolved" label={t('reports.kpis.resolutionRate')} value={kpis?.total_resolved} tooltip={t('reports.tooltips.resolutionRate')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-perf-misses" label={t('reports.kpis.missesCount')} value={kpis?.total_misses} tooltip={t('reports.tooltips.missesCount')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-perf-tickets" label={t('reports.kpis.totalTickets')} value={kpis?.total_tickets} tooltip={t('reports.tooltips.totalTickets')} exportCard="kpis" loading={loading} />
      </div>

      <ReportDataTable
        title={t('reports.cards.agents-performance.title')}
        tooltip={t('reports.cards.agents-performance.description')}
        testId="agents-performance-table"
        loading={loading}
        rows={data?.agents ?? []}
        rowKey={(r) => r.user_id}
        columns={[
          { key: 'name', header: t('reports.filters.agents'), render: (r) => r.name },
          { key: 'handled', header: t('reports.kpis.handledByAgents'), align: 'end', render: (r) => r.handled },
          { key: 'resolved', header: t('reports.kpis.resolutionRate'), align: 'end', render: (r) => r.resolved },
          { key: 'misses', header: t('reports.kpis.missesCount'), align: 'end', render: (r) => r.misses },
          { key: 'transfers', header: t('reports.kpis.transfersCount'), align: 'end', render: (r) => r.transfers_out },
          { key: 'joins', header: t('reports.kpis.manualJoinedCount'), align: 'end', render: (r) => r.manual_joins },
          { key: 'aht', header: t('reports.kpis.avgHandleTime'), align: 'end', render: (r) => formatDurationSec(r.avg_handle_time_sec ?? r.avg_resolution_sec) },
          { key: 'csat', header: t('reports.kpis.avgRating'), align: 'end', render: (r) => (r.avg_csat != null ? `${r.avg_csat} (${r.csat_responses})` : '-') },
          { key: 'tickets', header: t('reports.kpis.totalTickets'), align: 'end', render: (r) => r.tickets_created },
        ]}
      />
    </div>
    </ReportExportContext>
  );
}
