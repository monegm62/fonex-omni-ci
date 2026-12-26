import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import type { ReportQueryParams } from '@/app/api';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportDataTable, type ReportColumn } from './components/ReportDataTable';

export interface AdsReportRow {
  key: string;
  ad_id: string | null;
  title: string | null;
  url: string | null;
  conversations: number;
  resolved: number;
  orders: number;
  sales: Array<{ currency: string; amount_cents: number }>;
}

interface AdsReport {
  rows: AdsReportRow[];
  pagination: { page: number; per_page: number; total: number; total_pages: number };
}

/** Conversations from ads: per ad, with orders and sales value. No ad cost. */
export function AdsReportView() {
  const { t, i18n } = useTranslation();
  const options = useReportsStore((s) => s.options);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AdsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!useReportsStore.getState().options) void useReportsStore.getState().fetchCatalog();
  }, []);

  const params = useMemo<ReportQueryParams>(
    () => ({ from: filters.from || undefined, to: filters.to || undefined, channel_id: filters.channel_id || undefined }),
    [filters]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    const query = new URLSearchParams({ page: String(page) });
    for (const [key, value] of Object.entries(params)) if (value) query.set(key, String(value));
    useAuthStore
      .getState()
      .api.request<AdsReport>(`/reports/ads?${query.toString()}`)
      .then((res) => !cancelled && setData(res))
      .catch((err: unknown) => {
        if (cancelled) return;
        setData(null);
        setLoadError(err instanceof Error ? err.message : t('reports.loadError'));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [params, page, t]);

  const money = (row: AdsReportRow) =>
    row.sales
      .map((s) => new Intl.NumberFormat(i18n.language, { style: 'currency', currency: s.currency }).format(s.amount_cents / 100))
      .join(' + ') || '-';

  const columns: Array<ReportColumn<AdsReportRow>> = [
    {
      key: 'ad',
      header: t('adSource.columns.ad'),
      render: (row) => {
        const href = safeAttachmentHref(row.url);
        const name = <bdi>{row.title || row.ad_id || row.key || '-'}</bdi>;
        return href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--omni-primary)] underline">
            {name}
          </a>
        ) : (
          name
        );
      },
    },
    { key: 'ad_id', header: t('adSource.columns.adId'), render: (row) => <span dir="ltr">{row.ad_id || '-'}</span> },
    { key: 'conversations', header: t('adSource.columns.conversations'), align: 'end', render: (row) => row.conversations },
    { key: 'resolved', header: t('adSource.columns.resolved'), align: 'end', render: (row) => row.resolved },
    { key: 'orders', header: t('adSource.columns.orders'), align: 'end', render: (row) => row.orders },
    { key: 'sales', header: t('adSource.columns.sales'), align: 'end', render: money },
  ];

  const filterDefs: ReportFilterDef[] = [
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-ads-date' },
    {
      key: 'channel_id', kind: 'select', labelKey: 'reports.filters.channel', testId: 'filter-ads-channel',
      options: (options?.channels ?? []).map((ch) => ({ value: String(ch.id), label: ch.name })),
    },
  ];

  return (
    <div data-testid="ads-report-view" className="space-y-5">
      <ReportHeaderBar title={t('reports.cards.ads.title')} slug="ads" exportParams={params} />
      <ReportFilters
        testId="ads-report-filters"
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
      <ReportDataTable
        testId="ads-report-table"
        columns={columns}
        rows={data?.rows ?? []}
        rowKey={(row) => row.key}
        loading={loading}
        pagination={data?.pagination}
        onPageChange={setPage}
      />
    </div>
  );
}
