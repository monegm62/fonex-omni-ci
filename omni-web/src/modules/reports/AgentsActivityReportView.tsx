import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { AgentsActivityReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportKpiCard } from './components/ReportKpiCard';
import { ReportDataTable } from './components/ReportDataTable';
import { ReportFilters } from './components/ReportFilters';
import { ReportExportContext } from './components/reportExport';

export function AgentsActivityReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [workgroupId, setWorkgroupId] = useState('');
  const [data, setData] = useState<AgentsActivityReportResponse | null>(null);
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
    () => ({ slug: 'agents-activity', params: filterParams }),
    [filterParams]
  );

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getAgentsActivityReport(filterParams);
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
    <div data-testid="agents-activity-report-view" className="space-y-5">
      <ReportHeaderBar
        title={t('reports.cards.agents-activity.title')}
        slug="agents-activity"
        exportParams={filterParams}
      />

      <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-5">
        <ReportFilters
          testId="filter-activity-bar"
          defs={[
            { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-activity-date' },
            {
              key: 'workgroup_id', kind: 'select', labelKey: 'reports.filters.queues',
              testId: 'filter-activity-workgroup',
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
        <ReportKpiCard testId="kpi-act-agents" label={t('reports.kpis.activeAgents')} value={kpis?.active_agents} tooltip={t('reports.tooltips.activeAgents')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-act-ready" label={t('reports.kpis.totalReadyMin')} value={kpis?.total_ready_min} tooltip={t('reports.tooltips.totalReadyMin')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-act-notready" label={t('reports.kpis.totalNotReadyMin')} value={kpis?.total_not_ready_min} tooltip={t('reports.tooltips.totalNotReadyMin')} exportCard="kpis" loading={loading} />
        <ReportKpiCard testId="kpi-act-transitions" label={t('reports.kpis.totalTransitions')} value={kpis?.total_transitions} tooltip={t('reports.tooltips.totalTransitions')} exportCard="kpis" loading={loading} />
      </div>

      <ReportDataTable
        title={t('reports.cards.agents-activity.title')}
        tooltip={t('reports.cards.agents-activity.description')}
        testId="agents-activity-table"
        loading={loading}
        rows={data?.agents ?? []}
        rowKey={(r) => r.user_id}
        columns={[
          { key: 'name', header: t('reports.filters.agents'), render: (r) => r.name },
          { key: 'ready', header: t('reports.columns.readyMin'), align: 'end', render: (r) => (r.ready_sec / 60).toFixed(1) },
          { key: 'not_ready', header: t('reports.columns.notReadyMin'), align: 'end', render: (r) => (r.not_ready_sec / 60).toFixed(1) },
          { key: 'offline', header: t('reports.columns.offlineMin'), align: 'end', render: (r) => (r.offline_sec / 60).toFixed(1) },
          { key: 'disc', header: t('reports.columns.disconnectedMin'), align: 'end', render: (r) => (r.disconnected_sec / 60).toFixed(1) },
          { key: 'trans', header: t('reports.kpis.totalTransitions'), align: 'end', render: (r) => r.transitions_count },
        ]}
      />
    </div>
    </ReportExportContext>
  );
}
