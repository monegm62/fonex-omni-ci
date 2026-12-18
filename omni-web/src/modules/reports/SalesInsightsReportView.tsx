import { useEffect, useId, useMemo, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { useUiStore } from '@/stores/ui.store';
import type { ReportQueryParams, SalesInsightsReportResponse } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import { ReportExportContext } from './components/reportExport';
import { listParam } from './components/reportFilterValues';
import { formatCount, formatDateTime, platformName } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';

const SLUG = 'sales-insights';

export function SalesInsightsReportView() {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const options = useReportsStore((s) => s.options);
  const pushToast = useUiStore((s) => s.pushToast);

  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const rotateTitleId = useId();
  const [data, setData] = useState<SalesInsightsReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  // Root Cause is free text: sent as repeated `root_cause[]=` params,
  // never comma-joined (R8 B3).
  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      from: filters.from || undefined,
      to: filters.to || undefined,
      type: filters.type || undefined,
      root_cause: listParam(filters.root_cause),
      lead_score: filters.lead_score || undefined,
      platform: filters.platform || undefined,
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
          .api.getSalesInsightsReport({ ...filterParams, page });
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

  // R8 F13: rotating the key invalidates the current one, so it is
  // confirmed first; a failure is reported instead of silently dropped.
  async function handleRotateKey(): Promise<void> {
    setRotating(true);
    try {
      const res = await useAuthStore.getState().api.rotateSalesApiKey();
      setGeneratedKey(res.api_key);
      setRotateConfirmOpen(false);
      void useReportsStore.getState().fetchCatalog();
    } catch {
      pushToast({ type: 'error', title: t('reports.rotateSalesApiKeyFailed') });
    } finally {
      setRotating(false);
    }
  }

  const kpis = data?.kpis;
  const currency = kpis?.currency ?? data?.orders[0]?.currency ?? undefined;
  const money = (cents: number | null | undefined): string | null =>
    cents == null
      ? null
      : `${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}${currency ? ` ${currency}` : ''}`;

  // Every reference card binds the unified UNION source the API returns
  // (R7 B7): omni.conversation_insights (Phase 7 AI extraction) UNION
  // sales_orders (confirmed sales). Empty series render "No results!".
  const dailyPoints = (
    rows: Array<{ date: string; value: number }> | undefined,
    moneyValue: boolean,
  ) =>
    (rows ?? []).map((row) => ({
      label: row.date,
      value: moneyValue ? row.value / 100 : row.value,
    }));
  const donutSlices = (rows: Array<{ label: string; count: number }> | undefined) =>
    (rows ?? []).map((row) => ({ name: row.label, value: row.count }));

  function resolveCard(card: ReportCardDef): ReportCardData {
    switch (card.id) {
      case 'minimum-sales-value-in-currency':
        return {
          ...(currency
            ? { titleParams: { currency } }
            : { titleKeyOverride: 'minimumSalesValue' }),
          scalar: money(kpis?.minimum_sales_value_cents),
          exportCard: 'kpis',
        };
      case 'conversations-classification':
        return { slices: donutSlices(data?.classification), exportCard: 'classification' };
      case 'abandoned-order-cause':
        return { slices: donutSlices(data?.root_causes), exportCard: 'root_causes' };
      case 'conversations':
        return {
          scalar:
            kpis && kpis.total_orders > 0 ? formatCount(kpis.total_conversations) : null,
          exportCard: 'kpis',
        };
      case 'sales-report-confirmed-sales':
        return {
          points: dailyPoints(data?.confirmed_sales_daily, false),
          series: [{ key: 'value', nameKey: 'count' }],
          exportCard: 'confirmed_sales_daily',
        };
      case 'sales-report-sales-volume-by-queue':
        return {
          points: (data?.by_queue ?? []).map((row) => ({
            label: row.queue,
            value: row.value_cents / 100,
          })),
          series: [{ key: 'value', nameKey: 'salesValue' }],
          exportCard: 'by_queue',
        };
      case 'sales-report-sales-timeline':
        return {
          points: dailyPoints(data?.sales_timeline, true),
          series: [{ key: 'value', nameKey: 'salesValue' }],
          exportCard: 'sales_timeline',
        };
      case 'average-sales-value':
        return {
          testId: 'kpi-sales-aov',
          scalar: money(kpis?.average_sales_value_cents ?? null),
          exportCard: 'kpis',
        };
      case 'average-daily-sales-value':
        return {
          points: dailyPoints(data?.average_daily_sales, true),
          series: [{ key: 'value', nameKey: 'salesValue' }],
          exportCard: 'average_daily_sales',
        };
      case 'sales-report-conversations':
        return {
          testId: 'sales-orders-table',
          rows: (data?.orders ?? []).map((row) => ({
            __key: `${row.source ?? 'order'}-${row.id}`,
            sessionId: row.session_id != null ? `#${row.session_id}` : '-',
            date: formatDateTime(row.ordered_at, data?.timezone),
            platform: platformName(row.platform ?? row.source_platform),
            channel: row.channel_name ?? '-',
            agentName: row.agent_name ?? '-',
            status: row.classification ?? row.status,
            // The real amount for every status (work order R8 B4), not only confirmed sales.
            amount:
              row.amount_cents != null
                ? `${(row.amount_cents / 100).toFixed(2)} ${row.currency ?? ''}`.trim()
                : '-',
            link: row.conversation_id ?? '-',
          })),
          pagination: data?.pagination,
          onPageChange: setPage,
        };
      default:
        return {};
    }
  }

  // Reference filters (06-sales-insights.md), in order:
  // Date, Type, Root Cause, Lead Score, Platforms.
  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-sales-date' },
    {
      key: 'type', kind: 'select', labelKey: 'reports.filters.type', testId: 'filter-sales-type',
      options: (options?.sales_types ?? []).map((value) => ({ value, label: value })),
    },
    {
      key: 'root_cause', kind: 'select', freeText: true,
      labelKey: 'reports.filters.rootCause', testId: 'filter-sales-root-cause',
      options: (options?.sales_root_causes ?? []).map((value) => ({ value, label: value })),
    },
    {
      key: 'lead_score', kind: 'select', labelKey: 'reports.filters.leadScore', testId: 'filter-sales-lead-score',
      options: (options?.sales_lead_scores ?? []).map((value) => ({ value, label: value })),
    },
    {
      key: 'platform', kind: 'select', labelKey: 'reports.filters.platforms', testId: 'filter-sales-platform',
      options: (options?.platforms ?? []).map((pl) => ({ value: pl, label: pl.replace('Channel::', '') })),
    },
  ];

  function handleFilterChange(key: string, value: string): void {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="sales-insights-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.sales-insights.title')}
          slug={SLUG}
          exportParams={filterParams}
          actions={
            role === 'admin' ? (
              <button
                type="button"
                data-testid="btn-rotate-sales-api-key"
                onClick={() => setRotateConfirmOpen(true)}
                className="h-9 px-3 rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-xs font-medium text-[#374151] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('reports.rotateSalesApiKey')}</span>
              </button>
            ) : null
          }
        />

        {generatedKey && (
          <div
            role="status"
            data-testid="sales-api-key-banner"
            className="rounded-lg bg-[#E0F2F5] border border-[var(--omni-primary)]/30 px-4 py-3 text-xs text-[#0B464B] space-y-1"
          >
            <div className="font-semibold">{t('reports.salesApiKeyCopied')}</div>
            <code className="block font-mono bg-white px-2.5 py-1.5 rounded border border-[#D1D5DB] select-all" dir="ltr">
              {generatedKey}
            </code>
          </div>
        )}

        <ReportFilters
          testId="sales-report-filters"
          className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 flex flex-wrap items-center gap-2.5"
          defs={filterDefs}
          values={filters}
          onChange={handleFilterChange}
        >
          {options?.sales_api_key_prefix && (
            <span data-testid="sales-api-key-prefix" className="ms-auto text-xs text-[#4B5563]">
              {t('reports.salesApiKeyLabel')}{' '}
              <bdi dir="ltr">{options.sales_api_key_prefix}…</bdi>
            </span>
          )}
        </ReportFilters>

        {loadError && (
          <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
            {loadError}
          </div>
        )}

        {/* Every reference card, from the structure (R7 B4) */}
        <ReportStructureCards
          dashboard="sales"
          tab="main"
          gridTestId="sales-report-grid"
          loading={loading}
          resolve={resolveCard}
        />

        <Modal
          open={rotateConfirmOpen}
          onClose={() => setRotateConfirmOpen(false)}
          testId="sales-api-key-confirm"
          ariaLabelledBy={rotateTitleId}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[#E5E7EB] p-6"
        >
          <h3 id={rotateTitleId} className="text-base font-semibold text-[#1A1D24]">
            {t('reports.rotateSalesApiKeyConfirmTitle')}
          </h3>
          <p className="mt-2 text-[13px] leading-relaxed text-[#4B5563]">
            {t('reports.rotateSalesApiKeyConfirmBody')}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              data-testid="sales-api-key-confirm-cancel"
              onClick={() => setRotateConfirmOpen(false)}
              className="h-9 px-4 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] font-medium text-[#374151] hover:bg-[#F9FAFB] cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="sales-api-key-confirm-submit"
              disabled={rotating}
              onClick={() => void handleRotateKey()}
              className="h-9 px-4 rounded-[6px] bg-[var(--omni-primary)] text-[13px] font-semibold text-white disabled:opacity-50 cursor-pointer"
            >
              {t('reports.rotateSalesApiKeyConfirmAction')}
            </button>
          </div>
        </Modal>
      </div>
    </ReportExportContext>
  );
}
