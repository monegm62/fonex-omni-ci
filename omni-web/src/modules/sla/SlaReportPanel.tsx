import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReportQueryParams, SlaReportResponse, SlaReportRow } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { ReportDataTable } from '@/modules/reports/components/ReportDataTable';
import { ReportKpiCard } from '@/modules/reports/components/ReportKpiCard';

/** Targets met and breached per policy, workgroup and agent. */
export function SlaReportPanel({ params }: { params: ReportQueryParams }) {
  const { t } = useTranslation();
  const [data, setData] = useState<SlaReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    useAuthStore
      .getState()
      .api.getSlaReport({ from: params.from, to: params.to, workgroup_id: params.workgroup_id, agent_id: params.agent_id })
      .then((res) => !cancelled && setData(res))
      .catch(() => {
        if (cancelled) return;
        setData(null);
        setError(true);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [params.from, params.to, params.workgroup_id, params.agent_id]);

  const rate = (value: number | null | undefined) => (value == null ? '-' : `${value}%`);
  const table = (testId: string, header: string, rows: SlaReportRow[]) => (
    <ReportDataTable
      title={header}
      testId={testId}
      loading={loading}
      rows={rows}
      rowKey={(r) => r.id}
      columns={[
        { key: 'name', header, render: (r) => r.name },
        { key: 'met', header: t('sla.met'), align: 'end', render: (r) => r.met },
        { key: 'missed', header: t('sla.badge.late'), align: 'end', render: (r) => r.missed },
        { key: 'rate', header: t('sla.hitRate'), align: 'end', render: (r) => rate(r.hit_rate) },
      ]}
    />
  );

  return (
    <div data-testid="sla-report" className="space-y-5">
      {error && (
        <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
          {t('reports.loadError')}
        </div>
      )}
      <h2 className="text-base font-bold">{t('sla.report')}</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <ReportKpiCard testId="kpi-sla-rate" label={t('sla.hitRate')} tooltip={t('sla.hitRateInfo')} value={data ? rate(data.kpis.hit_rate) : undefined} loading={loading} />
        <ReportKpiCard testId="kpi-sla-breached" label={t('sla.breachedConversations')} tooltip={t('sla.reportLateInfo')} value={data?.kpis.breached_conversations} loading={loading} />
      </div>
      {table('sla-by-policy', t('sla.policy'), data?.policies ?? [])}
      {table('sla-by-workgroup', t('sla.workgroup'), data?.workgroups ?? [])}
      {table('sla-by-agent', t('reports.filters.agent'), data?.agents ?? [])}
    </div>
  );
}
