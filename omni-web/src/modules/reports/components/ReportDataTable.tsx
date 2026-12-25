import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReportPagination } from '@/app/api';
import { Tooltip } from '@/components/shared/Tooltip';
import { ReportCardMenu } from './ReportCardMenu';
import { ReportEmptyState } from './ReportEmptyState';

/** Detail tables show at most 2,000 rows (work order R7 C7). */
export const REPORT_ROW_CAP = 2000;

export interface ReportColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: 'start' | 'end';
}

export interface ReportDataTableProps<T> {
  columns: Array<ReportColumn<T>>;
  rows: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  emptyText?: string;
  pagination?: ReportPagination | null;
  onPageChange?: (page: number) => void;
  testId?: string;
  /** Fill the grid card height and scroll rows inside the card. */
  fill?: boolean;
  /**
   * Standalone card title; renders the card header with (i) + "⋯" menu
   * (R7 C3). The menu downloads the dashboard's main table through the
   * server exporter, so it is the full data set (R8 F1).
   */
  title?: string;
  tooltip?: string;
}

export function ReportDataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  emptyText,
  pagination = null,
  onPageChange,
  testId,
  fill = false,
  title,
  tooltip,
}: ReportDataTableProps<T>) {
  const { t } = useTranslation();

  const cappedRows = rows.slice(0, REPORT_ROW_CAP);
  // Keep the current rows on screen, dimmed, while a reload is running;
  // the "Loading..." row is only for a table with nothing to show yet.
  const reloading = loading && rows.length > 0;

  return (
    <div
      data-testid={testId}
      className={`bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_2px_rgba(16,24,40,0.04)] overflow-hidden ${
        fill ? 'flex flex-col h-full' : ''
      }`}
    >
      {title && (
        <div className="flex items-start justify-between gap-2 px-5 pt-5 pb-3">
          <span className="text-[13px] font-semibold text-[#374151] leading-snug">{title}</span>
          <div className="flex items-start gap-1">
            {tooltip && (
              <Tooltip
                content={tooltip}
                testId={testId ? `${testId}-info` : undefined}
                tooltipTestId={testId ? `${testId}-tooltip` : undefined}
                panelClassName="pointer-events-none absolute z-40 end-0 top-[calc(100%+6px)] w-64 rounded-lg bg-[#1A1D24] text-white text-[11.5px] leading-relaxed px-3 py-2 shadow-lg"
              />
            )}
            <ReportCardMenu title={title} mainTable testId={testId} />
          </div>
        </div>
      )}
      <div className={fill ? 'overflow-auto flex-1 min-h-0' : 'overflow-x-auto'}>
        <table
          aria-busy={loading || undefined}
          className={`w-full text-start border-collapse transition-opacity ${reloading ? 'opacity-60' : ''}`}
        >
          <thead>
            <tr className="bg-[var(--omni-tint-strong)] text-[var(--omni-primary-dark)] text-[12px] font-semibold">
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={`px-4 py-3 whitespace-nowrap ${col.align === 'end' ? 'text-end' : 'text-start'}`}
                >
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F3F4F6] text-[13px] text-[#1A1D24]">
            {loading && rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-10 text-center text-[#6B7280]">
                  {t('common.loading')}
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-6">
                  {emptyText ? (
                    <div className="text-center text-[#6B7280]">{emptyText}</div>
                  ) : (
                    <ReportEmptyState testId={testId ? `${testId}-empty` : undefined} />
                  )}
                </td>
              </tr>
            ) : (
              cappedRows.map((row) => (
                <tr key={rowKey(row)} className="hover:bg-[#F9FAFB]">
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={`px-4 py-3 ${col.align === 'end' ? 'text-end tabular-nums' : 'text-start'}`}
                    >
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {rows.length > REPORT_ROW_CAP && (
        <div
          data-testid={testId ? `${testId}-row-cap` : undefined}
          className="px-4 py-3 border-t border-[#E5E7EB] text-xs text-[#6B7280]"
        >
          {t('reports.showingFirst2000')}
        </div>
      )}

      {pagination && pagination.total_pages > 1 && onPageChange && (
        <div className="px-4 py-3 border-t border-[#E5E7EB] flex items-center justify-between text-xs text-[#6B7280]">
          <span>
            {pagination.page} / {pagination.total_pages} ({pagination.total})
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pagination.page <= 1}
              aria-label={t('common.previous')}
              onClick={() => onPageChange(pagination.page - 1)}
              className="px-2.5 py-1 rounded border border-[#D1D5DB] disabled:opacity-40 cursor-pointer"
            >
              &larr;
            </button>
            <button
              type="button"
              disabled={pagination.page >= pagination.total_pages}
              aria-label={t('common.next')}
              onClick={() => onPageChange(pagination.page + 1)}
              className="px-2.5 py-1 rounded border border-[#D1D5DB] disabled:opacity-40 cursor-pointer"
            >
              &rarr;
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
