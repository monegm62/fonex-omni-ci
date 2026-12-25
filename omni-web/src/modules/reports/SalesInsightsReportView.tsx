import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { ApiError } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { useUiStore } from '@/stores/ui.store';
import type {
  ReportQueryParams,
  SalesInsight,
  SalesInsightsReportResponse,
  SalesOutcome,
  SalesRootCause,
} from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { ReportHeaderBar } from './components/ReportHeaderBar';
import { ReportFilters, type ReportFilterDef } from './components/ReportFilters';
import { ReportStructureCards, type ReportCardData } from './components/ReportStructureCards';
import { ReportExportContext } from './components/reportExport';
import { listParam } from './components/reportFilterValues';
import { formatCount, formatDateTime, platformName } from './components/reportFormat';
import type { ReportCardDef } from './components/reportStructure';
import { rootCauseApplies, salesLabel, SALES_CAUSES, SALES_OUTCOMES } from './components/salesTaxonomy';

const SLUG = 'sales-insights';

const CORRECTION_LABEL = 'mb-1.5 block text-[13px] font-medium';
const CORRECTION_FIELD = 'h-10 rounded-[8px] border border-[#D1D5DB] bg-white px-3 text-sm';

type CorrectionEdit = { outcome?: string; rootCause?: string; evidence?: string };
type CorrectionInput = {
  classification: SalesOutcome;
  root_cause: SalesRootCause | null;
  evidence?: string;
};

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
  const [correctionEdits, setCorrectionEdits] = useState<Record<number, CorrectionEdit>>({});
  /** What the server answered for a saved correction: report rows carry none of it. */
  const [corrected, setCorrected] = useState<Record<number, SalesInsight>>({});
  const [reloadKey, setReloadKey] = useState(0);
  const [savingCorrection, setSavingCorrection] = useState<number | null>(null);
  const savingCorrectionRef = useRef<number | null>(null);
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
      // A cause is recorded only for an abandoned order (wayfinder #22).
      root_cause: rootCauseApplies(filters.type) ? listParam(filters.root_cause) : undefined,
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
  }, [filterParams, page, t, reloadKey]);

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

  async function handleSaveCorrection(conversationId: number, input: CorrectionInput): Promise<void> {
    if (savingCorrectionRef.current !== null) return;
    savingCorrectionRef.current = conversationId;
    setSavingCorrection(conversationId);
    try {
      const { insight } = await useAuthStore.getState().api.correctSalesInsight(conversationId, input);
      setCorrected((prev) => ({ ...prev, [conversationId]: insight }));
      setCorrectionEdits((prev) => {
        const rest = { ...prev };
        delete rest[conversationId];
        return rest;
      });
      // The cards and the table count the new classification.
      setReloadKey((key) => key + 1);
      pushToast({ type: 'success', title: t('reports.salesCorrection.saved') });
    } catch (err) {
      // A refusal carries a sentence in `message`; `error` alone is a code.
      const body = err instanceof ApiError && err.status < 500 ? err.body : undefined;
      const reason = (body as { message?: string } | undefined)?.message;
      pushToast({ type: 'error', title: reason || t('reports.salesCorrection.saveFailed') });
    } finally {
      savingCorrectionRef.current = null;
      setSavingCorrection(null);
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
    (rows ?? []).map((row) => ({ name: salesLabel(t, row.label), value: row.count }));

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
            status: salesLabel(t, row.classification ?? row.status),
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
      options: (options?.sales_types ?? []).map((value) => ({ value, label: salesLabel(t, value) })),
    },
    ...(rootCauseApplies(filters.type)
      ? [{
          key: 'root_cause', kind: 'select' as const, freeText: true,
          labelKey: 'reports.filters.rootCause', testId: 'filter-sales-root-cause',
          options: (options?.sales_root_causes ?? []).map((value) => ({ value, label: salesLabel(t, value) })),
        }]
      : []),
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

  // Only an AI insight can be corrected; an ingested order row has none.
  const correctable = (data?.orders ?? []).filter(
    (row) => row.source === 'insight' && row.conversation_id != null,
  );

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
            className="rounded-lg bg-[var(--omni-tint-strong)] border border-[var(--omni-primary)]/30 px-4 py-3 text-xs text-[var(--omni-primary-dark)] space-y-1"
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

        {correctable.length > 0 && (
          <section
            data-testid="sales-correction-table"
            className="bg-white rounded-[12px] border border-[#E5E7EB] p-5"
          >
            <div className="mb-4 flex items-center gap-1.5">
              <h2 className="text-base font-semibold text-[#1A1D24]">
                {t('reports.salesCorrection.title')}
              </h2>
              <InfoTip text={t('reports.salesCorrection.info')} />
            </div>
            <ul className="divide-y divide-[#E5E7EB]">
              {correctable.map((row) => {
                const conversationId = row.conversation_id as number;
                const edit = correctionEdits[conversationId];
                const outcome = edit?.outcome ?? row.classification ?? '';
                const rootCause = edit?.rootCause ?? row.root_cause ?? '';
                const evidence = edit?.evidence?.trim() ?? '';
                const abandoned = outcome === 'abandoned_order';
                // The server keeps a stored sentence; a new "other" has none yet.
                const needsEvidence = abandoned && rootCause === 'other' && row.root_cause !== 'other';
                const incomplete = !outcome || (abandoned && !rootCause) || (needsEvidence && !evidence);
                const saving = savingCorrection === conversationId;
                const stored = corrected[conversationId];
                const update = (change: CorrectionEdit) =>
                  setCorrectionEdits((prev) => ({
                    ...prev,
                    [conversationId]: { ...prev[conversationId], ...change },
                  }));
                return (
                  <li
                    key={conversationId}
                    data-testid={`sales-correction-row-${conversationId}`}
                    className="flex flex-wrap items-end gap-4 py-4 text-sm"
                  >
                    <div className="min-w-40">
                      <p className="font-medium" dir="auto">
                        {row.contact_name ?? `#${row.session_id}`}
                      </p>
                      <p className="text-xs text-[#4B5563]">
                        {t('reports.salesCorrection.conversation')} #{row.session_id}
                      </p>
                      {stored?.confidence != null && (
                        <p className="mt-1 text-xs text-[#4B5563]">
                          {t('reports.salesCorrection.confidence')}:{' '}
                          <span className="tabular-nums">{Math.round(Number(stored.confidence) * 100)}%</span>
                        </p>
                      )}
                      {stored?.evidence && (
                        <p dir="auto" className="mt-1 text-xs text-[#4B5563]">
                          {t('reports.salesCorrection.evidence')}: {stored.evidence}
                        </p>
                      )}
                      {stored?.corrected_at && (
                        <p className="mt-1 text-xs text-[#4B5563]">
                          {t('reports.salesCorrection.correctedAt', {
                            date: formatDateTime(stored.corrected_at, data?.timezone),
                          })}
                        </p>
                      )}
                    </div>
                    <div>
                      <label htmlFor={`sales-outcome-${conversationId}`} className={CORRECTION_LABEL}>
                        {t('reports.salesCorrection.outcome')}
                      </label>
                      <select
                        id={`sales-outcome-${conversationId}`}
                        value={outcome}
                        data-testid={`sales-outcome-${conversationId}`}
                        onChange={(e) => update({ outcome: e.target.value })}
                        className={CORRECTION_FIELD}
                      >
                        {!(SALES_OUTCOMES as readonly string[]).includes(outcome) && (
                          <option value={outcome}>{outcome}</option>
                        )}
                        {SALES_OUTCOMES.map((value) => (
                          <option key={value} value={value}>
                            {salesLabel(t, value)}
                          </option>
                        ))}
                      </select>
                    </div>
                    {abandoned && (
                      <div>
                        <label htmlFor={`sales-root-cause-${conversationId}`} className={CORRECTION_LABEL}>
                          {t('reports.salesCorrection.rootCause')}
                        </label>
                        <select
                          id={`sales-root-cause-${conversationId}`}
                          value={rootCause}
                          data-testid={`sales-root-cause-${conversationId}`}
                          onChange={(e) => update({ rootCause: e.target.value })}
                          className={CORRECTION_FIELD}
                        >
                          <option value="" />
                          {SALES_CAUSES.map((value) => (
                            <option key={value} value={value}>
                              {salesLabel(t, value)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {abandoned && rootCause === 'other' && (
                      <div className="min-w-60 flex-1">
                        <label htmlFor={`sales-evidence-${conversationId}`} className={CORRECTION_LABEL}>
                          {t('reports.salesCorrection.evidence')}
                        </label>
                        <input
                          id={`sales-evidence-${conversationId}`}
                          type="text"
                          dir="auto"
                          maxLength={500}
                          required={needsEvidence}
                          value={edit?.evidence ?? ''}
                          data-testid={`sales-evidence-${conversationId}`}
                          onChange={(e) => update({ evidence: e.target.value })}
                          className={`${CORRECTION_FIELD} w-full`}
                        />
                      </div>
                    )}
                    <button
                      type="button"
                      data-testid={`sales-correction-save-${conversationId}`}
                      disabled={savingCorrection !== null || !edit || incomplete}
                      aria-busy={saving || undefined}
                      onClick={() =>
                        void handleSaveCorrection(conversationId, {
                          classification: outcome as SalesOutcome,
                          root_cause: abandoned ? (rootCause as SalesRootCause) : null,
                          ...(abandoned && rootCause === 'other' && evidence ? { evidence } : {}),
                        })
                      }
                      className="h-10 px-4 rounded-[6px] bg-[var(--omni-primary)] text-[13px] font-semibold text-white disabled:opacity-50 cursor-pointer"
                    >
                      {t('reports.salesCorrection.save')}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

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
