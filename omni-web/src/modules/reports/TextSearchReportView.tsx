import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import type { ReportQueryParams, TextSearchReportResponse } from '@/app/api';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import { ReportExportContext } from './components/reportExport';
import { formatDateTime } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';

const SLUG = 'text-search';

export function TextSearchReportView() {
  const { t } = useTranslation();

  // R8 F10: Apply / Enter inside the Text pill runs the search; there is
  // no second Apply button and no separate draft query.
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);

  const [data, setData] = useState<TextSearchReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const filterParams = useMemo<ReportQueryParams>(
    () => ({
      q: query || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
      session_id: filters.session_id || undefined,
    }),
    [query, filters]
  );
  const exportScope = useMemo(() => ({ slug: SLUG, params: filterParams }), [filterParams]);
  const hasCriteria = Boolean(filterParams.q) || Boolean(filterParams.session_id);

  useEffect(() => {
    if (!hasCriteria) {
      setData(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await useAuthStore.getState().api.getTextSearchReport({ ...filterParams, page });
        if (!cancelled) setData(res);
      } catch (err) {
        if (!cancelled) {
          // R8 F11: never leave the previous results under an error.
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
  }, [hasCriteria, filterParams, page, t]);

  // Reference filters (05-text-search.md), in order: Text, Date, Session ID.
  const filterDefs: ReportFilterDef[] = [
    {
      key: 'text', kind: 'text', labelKey: 'reports.filters.text', placeholderKey: 'reports.filters.keyword',
      testId: 'text-search-input',
    },
    { key: 'date', kind: 'dateRange', labelKey: 'reports.filters.date', testId: 'filter-text-search-date' },
    { key: 'session_id', kind: 'text', labelKey: 'reports.filters.sessionId', testId: 'filter-text-search-session' },
  ];

  function handleFilterChange(key: string, value: string): void {
    if (key === 'text') setQuery(value.trim());
    else setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }

  // The reference dashboard is one filter bar + the Search Output Details
  // table (05-text-search.md); bind the matching messages to it (R7 B4).
  function resolveCard(card: ReportCardDef): ReportCardData {
    if (card.id !== 'search-output-details') return {};
    return {
      testId: 'text-search-results-table',
      rows: (data?.results ?? []).map((row) => ({
        __key: row.message_id,
        date: formatDateTime(row.created_at, data?.timezone),
        sessionID: `#${row.session_id}`,
        text: row.snippet || row.content,
        queue: row.workgroup_name ?? '-',
        channel: row.channel_name ?? '-',
        type: t(
          row.message_type === 'incoming' ? 'reports.filters.incoming' : 'reports.filters.outgoing'
        ),
        source:
          (row.message_type === 'incoming' ? row.contact_name : row.agent_name) ?? '-',
        link: row.conversation_id,
      })),
      pagination: data?.pagination,
      onPageChange: setPage,
    };
  }

  return (
    <ReportExportContext value={exportScope}>
      <div data-testid="text-search-report-view" className="space-y-5">
        <ReportHeaderBar
          title={t('reports.cards.text-search.title')}
          slug={SLUG}
          exportParams={filterParams}
        />

        <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-5">
          <ReportFilters
            testId="text-search-report-filters"
            defs={filterDefs}
            values={{ text: query, ...filters }}
            onChange={handleFilterChange}
          />
        </div>

        {loadError && (
          <div role="alert" data-testid="report-error-banner" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
            {loadError}
          </div>
        )}

        {/* The single reference card, from the structure (R7 B4) */}
        <ReportStructureCards
          dashboard="textSearch"
          tab="main"
          gridTestId="text-search-report-grid"
          loading={loading}
          resolve={resolveCard}
        />
      </div>
    </ReportExportContext>
  );
}
