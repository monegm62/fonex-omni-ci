import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ReportPagination } from '@/app/api';
import { Tooltip } from '@/components/shared/Tooltip';
import { ReportChartCard } from './ReportChartCard';
import { ReportDataTable, type ReportColumn } from './ReportDataTable';
import { ReportGrid, ReportGridItem } from './ReportGrid';
import { ReportKpiCard } from './ReportKpiCard';
import { ReportCardMenu } from './ReportCardMenu';
import { ReportNoteCard } from './ReportNoteCard';
import type { ReportChartPoint, ReportDonutSlice, ReportSeriesDef } from './reportChart';
import {
  REPORT_STRUCTURE,
  type ReportCardDef,
  type ReportDashboardKey,
} from './reportStructure';

/**
 * Data a view binds to one structure card (work order R7 B4). Every field
 * is optional: a card with no data renders the honest "No results!"
 * empty state in its exact structure position instead of invented
 * numbers.
 */
export interface ReportCardData {
  testId?: string;
  /** Override the structure title key suffix (e.g. currency-less title). */
  titleKeyOverride?: string;
  /** Interpolation params for the title / note sentence. */
  titleParams?: Record<string, string | number>;
  /** Scalar value; null/undefined shows the empty state. */
  scalar?: string | number | null;
  points?: ReportChartPoint[];
  series?: ReportSeriesDef[];
  slices?: ReportDonutSlice[];
  gaugeValue?: number | null;
  /**
   * Table rows keyed by the structure column keys. A numeric `link` cell
   * is a conversation id and renders "Open", navigating to that
   * conversation in the Unified Inbox (the existing report link pattern:
   * /service-desk/inbox?conversation_id=<id>). Missing cells render '-'.
   */
  rows?: Array<Record<string, ReactNode>>;
  /** CSAT goal line value for CSAT % charts (R7 C7). */
  goalValue?: number | null;
  /** The chart values are percentages: y-axis fixed to 0-100 (R8 F5). */
  percentScale?: boolean;
  /**
   * Key of the dashboard response this card renders (dot path for
   * nested keys), sent to the server exporter as `card=<key>` (R8 F1).
   * A TABLE card without it is the active tab's main table and exports
   * with no `card` param. A chart / KPI card without it has no server
   * data and falls back to the client-side export of what it shows.
   */
  exportCard?: string;
  pagination?: ReportPagination | null;
  onPageChange?: (page: number) => void;
}

interface ReportStructureCardsProps {
  dashboard: ReportDashboardKey;
  tab: string;
  gridTestId: string;
  loading?: boolean;
  resolve: (card: ReportCardDef) => ReportCardData | undefined;
}

/**
 * Renders every card of one reference dashboard tab from
 * REPORT_STRUCTURE, in order, on the 24-column ReportGrid: scalar ->
 * ReportKpiCard, bar/row/line/pie/gauge -> ReportChartCard, table ->
 * ReportDataTable with exactly the structure columns in order, text ->
 * ReportNoteCard with the reference sentence. While the dashboard is
 * (re)loading every card is dimmed (R8 F11).
 */
export function ReportStructureCards({
  dashboard,
  tab,
  gridTestId,
  loading = false,
  resolve,
}: ReportStructureCardsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const cards = REPORT_STRUCTURE[dashboard][tab] ?? [];

  function renderCard(card: ReportCardDef): ReactNode {
    const data = resolve(card) ?? {};
    const testId = data.testId ?? `report-card-${dashboard}-${tab}-${card.id}`;

    if (card.type === 'text') {
      return (
        <ReportNoteCard
          testId={testId}
          text={t(`reports.structure.notes.${card.noteKey}`, data.titleParams)}
        />
      );
    }

    const titleKey = data.titleKeyOverride ?? card.titleKey;
    const title = t(`reports.structure.titles.${titleKey}`, data.titleParams);
    const tooltip = t(`reports.structure.tooltips.${titleKey}`);

    if (card.type === 'scalar') {
      return (
        <ReportKpiCard
          testId={testId}
          width={card.w}
          label={title}
          value={data.scalar}
          tooltip={tooltip}
          exportCard={data.exportCard}
          loading={loading}
        />
      );
    }

    if (card.type === 'table') {
      // R7 C7 in-cell bars on score-card tables, proportional to column max.
      const scoreCard = card.id === 'agent-score-board' || card.id === 'agents-adherence-score-card';
      const numericCell = (cell: ReactNode): number | null => {
        if (typeof cell === 'number') return cell;
        if (typeof cell === 'string') {
          const parsed = Number.parseFloat(cell.replace(/[^0-9.-]/g, ''));
          return Number.isNaN(parsed) ? null : parsed;
        }
        return null;
      };
      const columnMax = new Map<string, number>();
      if (scoreCard) {
        for (const columnKey of card.columns ?? []) {
          const values = (data.rows ?? [])
            .map((row) => numericCell(row[columnKey]))
            .filter((value): value is number => value != null);
          if (values.length > 0) columnMax.set(columnKey, Math.max(...values));
        }
      }
      const columns: Array<ReportColumn<Record<string, ReactNode>>> = (card.columns ?? []).map(
        (columnKey) => ({
          key: columnKey,
          header: t(`reports.structure.columns.${columnKey}`),
          align: columnKey === 'link' ? ('end' as const) : undefined,
          render: (row) => {
            const cell = row[columnKey];
            if (columnKey === 'link' && typeof cell === 'number') {
              return (
                <button
                  type="button"
                  onClick={() => void navigate(`/service-desk/inbox?conversation_id=${cell}`)}
                  className="text-[13px] font-medium text-[#2563EB] hover:underline cursor-pointer"
                >
                  {t('reports.open')}
                </button>
              );
            }
            if (scoreCard && columnKey !== 'agent' && columnKey !== 'agentName') {
              const numeric = numericCell(cell);
              const max = columnMax.get(columnKey);
              if (numeric != null && max != null && max > 0) {
                return (
                  <span className="relative block min-w-[72px]">
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 start-0 rounded bg-[var(--omni-tint-strong)]"
                      style={{ width: `${Math.min(100, (numeric / max) * 100)}%` }}
                    />
                    <span className="relative px-1 tabular-nums">{cell}</span>
                  </span>
                );
              }
            }
            return cell ?? '-';
          },
        })
      );
      return (
        <div
          data-testid={testId}
          className="bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] p-5 flex flex-col"
        >
          <div className="flex items-start justify-between gap-2 pb-3">
            <span className="text-[13px] font-semibold text-[#374151] leading-snug">{title}</span>
            <div className="flex items-start gap-1">
              <Tooltip
                content={tooltip}
                testId={`${testId}-info`}
                tooltipTestId={`${testId}-tooltip`}
                panelClassName="pointer-events-none absolute z-40 end-0 top-[calc(100%+6px)] w-64 rounded-lg bg-[#1A1D24] text-white text-[11.5px] leading-relaxed px-3 py-2 shadow-lg"
              />
              {/* R8 F1: the server exports the full table, never the page on screen. */}
              <ReportCardMenu
                title={title}
                testId={testId}
                mainTable={!data.exportCard}
                exportCard={data.exportCard}
              />
            </div>
          </div>
          <div className="flex-1 min-h-0">
            <ReportDataTable
              fill
              columns={columns}
              rows={data.rows ?? []}
              rowKey={(row) =>
                typeof row.__key === 'string' || typeof row.__key === 'number'
                  ? row.__key
                  : JSON.stringify(row)
              }
              loading={loading}
              pagination={data.pagination}
              onPageChange={data.onPageChange}
            />
          </div>
        </div>
      );
    }

    return (
      <ReportChartCard
        type={card.type}
        title={title}
        tooltip={tooltip}
        testId={testId}
        points={data.points}
        series={data.series}
        slices={data.slices}
        gaugeValue={data.gaugeValue}
        trendLine={card.type === 'line' && /(daily|weekly|monthly)/.test(card.id)}
        goalValue={data.goalValue}
        percentScale={data.percentScale}
        dualAxisSeriesKey={
          card.type === 'bar' && card.id.startsWith('metrics-performance-') ? 'ahtMin' : undefined
        }
        stacked100={card.id === 'satisfaction-score-agent'}
        exportCard={data.exportCard}
        loading={loading}
      />
    );
  }

  return (
    <ReportGrid testId={gridTestId}>
      {cards.map((card) => (
        <ReportGridItem key={card.id} card={card}>
          {renderCard(card)}
        </ReportGridItem>
      ))}
    </ReportGrid>
  );
}
