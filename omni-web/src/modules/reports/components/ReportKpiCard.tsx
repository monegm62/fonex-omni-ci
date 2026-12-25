import clsx from 'clsx';
import { Tooltip } from '@/components/shared/Tooltip';
import { ReportCardMenu } from './ReportCardMenu';
import { ReportEmptyState } from './ReportEmptyState';

export interface ReportKpiCardProps {
  label: string;
  /** null/undefined = no data: the empty state is shown, never a `0`. */
  value: string | number | null | undefined;
  tooltip: string;
  testId?: string;
  featured?: boolean;
  /** Card width in 24-column grid units (R7 C2 value sizing). */
  width?: number;
  className?: string;
  /** No value yet: illustration + "No results!" instead of a number (R7 C7). */
  empty?: boolean;
  /** Response key the server exporter uses for this KPI group (R8 F1). */
  exportCard?: string | null;
  /** Dim the card while its dashboard is reloading (R8 F11). */
  loading?: boolean;
}

export function ReportKpiCard({
  label,
  value,
  tooltip,
  testId,
  featured = false,
  width,
  className,
  empty = false,
  exportCard,
  loading = false,
}: ReportKpiCardProps) {
  const gridWidth = width ?? (featured ? 24 : 6);
  // R7 C2: 64px on a full-width (24) card, 48px at 8/12, 36px at 6.
  const valueSize = gridWidth >= 24 ? 'text-[64px]' : gridWidth >= 8 ? 'text-[48px]' : 'text-[36px]';
  const noData = empty || value == null || value === '';

  return (
    <div
      data-testid={testId}
      aria-busy={loading || undefined}
      className={clsx(
        'bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] p-5 flex flex-col justify-between transition-opacity',
        gridWidth >= 24 ? 'min-h-[160px]' : 'min-h-[112px]',
        loading && 'opacity-60',
        className
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#374151] leading-snug">{label}</span>
        <div className="flex items-start gap-1">
          <Tooltip
            content={tooltip}
            testId={testId ? `${testId}-info` : undefined}
            tooltipTestId={testId ? `${testId}-tooltip` : undefined}
            panelClassName="pointer-events-none absolute z-40 end-0 top-[calc(100%+6px)] w-64 rounded-lg bg-[#1A1D24] text-white text-[11.5px] leading-relaxed px-3 py-2 shadow-lg"
          />
          <ReportCardMenu
            title={label}
            rows={[{ metric: label, value: noData ? '' : (value as string | number) }]}
            exportCard={exportCard}
            testId={testId}
          />
        </div>
      </div>

      {noData ? (
        <ReportEmptyState testId={testId ? `${testId}-empty` : undefined} />
      ) : (
        <div
          className={clsx(
            'font-bold text-[#2E353B] tabular-nums leading-none mt-3 text-center my-3',
            valueSize
          )}
        >
          {value}
        </div>
      )}
    </div>
  );
}
