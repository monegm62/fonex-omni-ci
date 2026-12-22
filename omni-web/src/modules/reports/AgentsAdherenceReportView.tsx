import { useEffect, useMemo, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { AgentsAdherenceReportResponse, ReportQueryParams } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportKpiCard } from './components/ReportKpiCard';
import { ReportDataTable } from './components/ReportDataTable';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportTabPanel, ReportTabs, type ReportTabDef } from './components/ReportTabs';
import { ReportGrid, ReportGridItem } from './components/ReportGrid';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import { ReportExportContext } from './components/reportExport';
import { formatDateTime, formatPct } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';
import { durationScalar } from './formatDuration';
import { ShiftManagementModal } from './components/ShiftManagementModal';

// Reference tabs (04-adherence.md), in order, plus our scheduled-shift
// adherence as the third tab (R7 B6). The opening tab is the first
// reference tab; the scheduled-shift content stays on Schedule Adherence.
const TABS: ReportTabDef[] = [
  { key: 'adherence_performance', labelKey: 'reports.tabs.adherencePerformance' },
  { key: 'not_ready_breakdown', labelKey: 'reports.tabs.notReadyBreakdown' },
  { key: 'schedule_adherence', labelKey: 'reports.tabs.scheduleAdherence' },
];

const SLUG = 'agents-adherence';
/** Rows per page of the Details / Not Ready breakdown tables (R8 F14). */
const REFERENCE_PER_PAGE = 25;

export function AgentsAdherenceReportView() {
  const { t } = useTranslation();
  const options = useReportsStore((s) => s.options);

  const [tab, setTab] = useState('adherence_performance');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [reloadTick, setReloadTick] = useState(0);
  const [shiftModalOpen, setShiftModalOpen] = useState(false);

  const [data, setData] = useState<AgentsAdherenceReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  const referenceTab = tab !== 'schedule_adherence';
  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      tab,
      from: filters.from || undefined,
      to: filters.to || undefined,
      agent_id: filters.agent_id || undefined,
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
        // R8 F14: the reference tabs page their table on the server.
        const res = await useAuthStore.getState().api.getAgentsAdherenceReport(
          filterParams.tab === 'schedule_adherence'
            ? filterParams
            : { ...filterParams, page, per_page: REFERENCE_PER_PAGE }
        );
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
  }, [filterParams, page, reloadTick, t]);

  const kpis = data?.kpis;

  const reference = data?.reference;
  const thresholds = reference?.thresholds ?? { warning_min: 45, exceeded_min: 60 };
  const statusLabel = (status: string) =>
    t(
      `reports.structure.series.${
        status === 'within_limit' ? 'withinLimit' : status === 'warning' ? 'warning' : 'exceeded'
      }`
    );

  // Bind the reference cards (R7 B6): KPI scalars, Score Card and
  // Details tables on tab 1; status donut, threshold note (with the
  // workspace thresholds interpolated) and breakdown table on tab 2.
  // Details and the breakdown are the tab's main table, paged by the
  // server with real totals (R8 F14).
  function resolveCard(card: ReportCardDef): ReportCardData {
    switch (card.id) {
      case 'average-ready-time-agent':
        return {
          testId: 'kpi-avg-ready-time',
          scalar:
            reference?.kpis.avg_ready_min != null
              ? durationScalar(reference.kpis.avg_ready_min * 60)
              : null,
          exportCard: 'reference.kpis',
        };
      case 'average-not-ready-time-agent':
        return {
          testId: 'kpi-avg-not-ready-time',
          scalar:
            reference?.kpis.avg_not_ready_min != null
              ? durationScalar(reference.kpis.avg_not_ready_min * 60)
              : null,
          exportCard: 'reference.kpis',
        };
      case 'agents-adherence-score-card':
        return {
          testId: 'adherence-score-card-table',
          rows: (reference?.score_card ?? []).map((row) => ({
            __key: row.user_id,
            agent: row.name,
            pctShiftsWithinLimit: formatPct(row.pct_shifts_within_limit),
            pctShiftsExceeded: formatPct(row.pct_shifts_exceeded),
            avgNotReadyMinutes: row.avg_not_ready_min,
            avgNotReadyCount: row.avg_not_ready_count,
            longestNotReadyMin: row.longest_not_ready_min,
            totalLoggedHours: row.total_logged_hours,
            totalAvailableHours: row.total_available_hours,
            shiftsWorked: row.shifts_worked,
            avgShiftHours: row.avg_shift_hours,
            pctShiftsComplete: formatPct(row.pct_shifts_complete),
          })),
          exportCard: 'reference.score_card',
        };
      case 'agents-adherence-details':
        return {
          testId: 'adherence-details-table',
          rows: (reference?.details ?? []).map((row) => ({
            __key: `${row.user_id}-${row.shift_date}-${row.shift_start ?? ''}`,
            agent: row.name,
            shiftDate: row.shift_date,
            shiftStart: formatDateTime(row.shift_start, data?.timezone),
            shiftEnd: formatDateTime(row.shift_end, data?.timezone),
            totalShiftHours: row.total_shift_hours,
            totalNotReadyMinutes: row.total_not_ready_min,
            notReadyCount: row.not_ready_count,
            longestNotReadyMin: row.longest_not_ready_min,
            notReadyAdherence: statusLabel(row.not_ready_adherence),
          })),
          pagination: reference?.pagination,
          onPageChange: setPage,
        };
      case 'not-ready-status-percentage':
        return {
          testId: 'not-ready-status-donut',
          slices: (reference?.status_distribution ?? []).map((row) => ({
            name: statusLabel(row.status),
            value: row.count,
            color:
              row.status === 'within_limit'
                ? '#1AB296'
                : row.status === 'warning'
                  ? '#F59E0B'
                  : '#DC2626',
          })),
          exportCard: 'reference.status_distribution',
        };
      case 'note-5-0':
        return {
          titleParams: {
            warning: thresholds.warning_min,
            warningPlusOne: thresholds.warning_min + 1,
            exceeded: thresholds.exceeded_min,
          },
        };
      case 'not-ready-breakdown-details':
        return {
          testId: 'not-ready-breakdown-table',
          rows: (reference?.breaks ?? []).map((row) => ({
            __key: `${row.user_id}-${row.shift_date}-${row.break_number}-${row.break_start ?? ''}`,
            agentName: row.name,
            shiftDate: row.shift_date,
            breakStart: formatDateTime(row.break_start, data?.timezone),
            breakEnd: formatDateTime(row.break_end, data?.timezone),
            breakDurationMin: row.break_duration_min,
            breakNumber: row.break_number,
            breakReason: row.break_reason ?? '-',
          })),
          pagination: reference?.pagination,
          onPageChange: setPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (04-adherence.md), in order: Date, Agent Name.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-adherence-date' },
    {
      key: 'agent_id', kind: 'select', labelKey: 'reports.filters.agentName', testId: 'filter-adherence-agent',
      options: (options?.agents ?? []).map((ag) => ({ value: String(ag.id), label: ag.name })),
    },
  ];

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="agents-adherence-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.agents-adherence.title')}
          slug={SLUG}
          exportParams={filterParams}
          actions={
            <button
              type="button"
              data-testid="btn-open-shift-modal"
              onClick={() => setShiftModalOpen(true)}
              className="h-9 px-3 rounded-[6px] bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('reports.manageShifts')}</span>
            </button>
          }
        />

        <ReportTabs
          testId="adherence-report-tabs"
          tabTestIdPrefix="adherence-tab"
          tabs={TABS}
          value={tab}
          onChange={(key) => {
            setTab(key);
            setPage(1);
          }}
        />

        <ReportTabPanel tabsId="adherence-report-tabs" activeKey={tab} className="space-y-5">
          <ReportFilters
            testId="adherence-report-filters"
            className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 flex flex-wrap items-center gap-2.5"
            defs={filterDefs}
            values={filters}
            onChange={(key, value) => {
              setFilters((prev) => ({ ...prev, [key]: value }));
              setPage(1);
            }}
          />

          {loadError && (
            <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
              {loadError}
            </div>
          )}

          {/* Reference-tab cards from the structure, bound to the B6 data. */}
          {referenceTab && (
            <ReportStructureCards
              dashboard="adherence"
              tab={tab}
              gridTestId="adherence-report-grid"
              loading={loading}
              resolve={resolveCard}
            />
          )}

          {!referenceTab && (
            <ReportGrid testId="adherence-schedule-grid">
              <ReportGridItem r={0} c={0} w={5} h={3}>
                <ReportKpiCard
                  testId="kpi-adherence-avg"
                  width={5}
                  label={t('reports.kpis.avgAdherence')}
                  value={
                    kpis == null
                      ? null
                      : kpis.avg_adherence_pct != null
                        ? `${kpis.avg_adherence_pct}%`
                        : t('reports.noShift')
                  }
                  tooltip={t('reports.tooltips.avgAdherence')}
                  exportCard="kpis"
                  loading={loading}
                />
              </ReportGridItem>
              <ReportGridItem r={0} c={5} w={5} h={3}>
                <ReportKpiCard
                  testId="kpi-conformance-avg"
                  width={5}
                  label={t('reports.kpis.avgConformance')}
                  value={
                    kpis == null
                      ? null
                      : kpis.avg_conformance_pct != null
                        ? `${kpis.avg_conformance_pct}%`
                        : t('reports.noShift')
                  }
                  tooltip={t('reports.tooltips.avgConformance')}
                  exportCard="kpis"
                  loading={loading}
                />
              </ReportGridItem>
              <ReportGridItem r={0} c={10} w={5} h={3}>
                <ReportKpiCard
                  testId="kpi-late-logins"
                  width={5}
                  label={t('reports.kpis.lateLogins')}
                  value={kpis?.total_late_logins}
                  tooltip={t('reports.tooltips.lateLogins')}
                  exportCard="kpis"
                  loading={loading}
                />
              </ReportGridItem>
              <ReportGridItem r={0} c={15} w={5} h={3}>
                <ReportKpiCard
                  testId="kpi-early-logouts"
                  width={5}
                  label={t('reports.kpis.earlyLogouts')}
                  value={kpis?.total_early_logouts}
                  tooltip={t('reports.tooltips.earlyLogouts')}
                  exportCard="kpis"
                  loading={loading}
                />
              </ReportGridItem>
              <ReportGridItem r={0} c={20} w={4} h={3}>
                <ReportKpiCard
                  testId="kpi-break-overuse"
                  width={4}
                  label={t('reports.kpis.breakOveruse')}
                  value={kpis?.total_break_overuse_min}
                  tooltip={t('reports.tooltips.breakOveruse')}
                  exportCard="kpis"
                  loading={loading}
                />
              </ReportGridItem>

              <ReportGridItem r={3} c={0} w={24} h={10}>
                <div className="h-full overflow-y-auto">
                  <ReportDataTable
                    title={t('reports.cards.agents-adherence.title')}
                    tooltip={t('reports.cards.agents-adherence.description')}
                    testId="adherence-table"
                    loading={loading}
                    rows={data?.agents ?? []}
                    rowKey={(r) => r.user_id}
                    columns={[
                      { key: 'name', header: t('reports.filters.agents'), render: (r) => r.name },
                      {
                        key: 'shift',
                        header: t('reports.shifts.shift'),
                        render: (r) =>
                          r.shift_status === 'no_shift' ? (
                            <span data-testid={`no-shift-badge-${r.user_id}`} className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-xs font-medium">
                              {t('reports.noShift')}
                            </span>
                          ) : (
                            r.shift_name ?? '-'
                          ),
                      },
                      { key: 'adh', header: t('reports.kpis.avgAdherence'), align: 'end', render: (r) => (r.adherence_pct != null ? `${r.adherence_pct}%` : t('reports.noShift')) },
                      { key: 'conf', header: t('reports.kpis.avgConformance'), align: 'end', render: (r) => (r.conformance_pct != null ? `${r.conformance_pct}%` : t('reports.noShift')) },
                      { key: 'late', header: t('reports.kpis.lateLogins'), align: 'end', render: (r) => `${r.late_login_min}m (${r.late_login_count})` },
                      { key: 'early', header: t('reports.kpis.earlyLogouts'), align: 'end', render: (r) => `${r.early_logout_min}m (${r.early_logout_count})` },
                      { key: 'break', header: t('reports.kpis.breakOveruse'), align: 'end', render: (r) => `${r.break_overuse_min}m` },
                    ]}
                  />
                </div>
              </ReportGridItem>
            </ReportGrid>
          )}
        </ReportTabPanel>

        <ShiftManagementModal
          open={shiftModalOpen}
          onClose={() => setShiftModalOpen(false)}
          onChanged={() => setReloadTick((n) => n + 1)}
        />
      </div>
    </ReportExportContext>
  );
}
