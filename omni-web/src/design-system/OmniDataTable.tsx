import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';

export interface DataTableColumn {
  key: string;
  label: string;
  align?: 'start' | 'center' | 'end';
}

export interface OmniDataTableProps {
  columns: DataTableColumn[];
  rows: Record<string, unknown>[];
  emptyText?: string;
  getRowKey?: (row: Record<string, unknown>, index: number) => string | number;
  renderCell?: (colKey: string, row: Record<string, unknown>, value: unknown) => ReactNode;
}

export function OmniDataTable({
  columns,
  rows,
  emptyText,
  getRowKey,
  renderCell,
}: OmniDataTableProps) {
  const { t } = useTranslation();

  return (
    <div className="w-full overflow-x-auto rounded-[var(--omni-radius-table)] border border-[var(--omni-border)] bg-white">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-[var(--omni-table-header)] text-[var(--omni-text-primary)]">
            {columns.map((col) => (
              <th
                key={col.key}
                className={clsx(
                  'px-4 py-3.5 font-semibold text-xs tracking-wide first:rounded-ss-[var(--omni-radius-table)] last:rounded-se-[var(--omni-radius-table)]',
                  {
                    'text-start': !col.align || col.align === 'start',
                    'text-center': col.align === 'center',
                    'text-end': col.align === 'end',
                  }
                )}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        {rows.length > 0 ? (
          <tbody className="divide-y divide-[var(--omni-border)]">
            {rows.map((row, idx) => {
              const rowKey =
                getRowKey?.(row, idx) ??
                (typeof row.id === 'string' || typeof row.id === 'number'
                  ? row.id
                  : JSON.stringify(row));
              return (
                <tr key={rowKey} className="hover:bg-[#F9FAFB] transition-colors">
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={clsx('px-4 py-3.5 text-[var(--omni-text-primary)]', {
                        'text-start': !col.align || col.align === 'start',
                        'text-center': col.align === 'center',
                        'text-end': col.align === 'end',
                      })}
                    >
                      {renderCell
                        ? renderCell(col.key, row, row[col.key])
                        : String(row[col.key] ?? '')}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        ) : (
          <tbody>
            <tr>
              <td
                colSpan={columns.length}
                className="px-6 py-10 text-center text-[var(--omni-text-secondary)]"
              >
                {emptyText || t('app.noData')}
              </td>
            </tr>
          </tbody>
        )}
      </table>
    </div>
  );
}
