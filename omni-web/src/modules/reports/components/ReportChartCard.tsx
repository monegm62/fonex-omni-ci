import { useTranslation } from 'react-i18next';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { InfoTip } from '@/design-system/InfoTip';
import { ReportCardMenu } from './ReportCardMenu';
import { ReportEmptyState } from './ReportEmptyState';
import type { CardExportRow } from './cardExport';
import {
  REPORT_CHART_COLORS,
  chartYDomain,
  formatPercentValue,
  readableLabelColor,
  seriesColor,
  summarizeChart,
  toStackedPercentPoints,
  withLinearTrend,
  type ReportChartPoint,
  type ReportChartType,
  type ReportDonutSlice,
  type ReportSeriesDef,
} from './reportChart';

interface ReportChartCardProps {
  /** bar = vertical grouped bars, row = horizontal bars, line, pie = donut, gauge. */
  type: ReportChartType;
  title: string;
  tooltip: string;
  testId?: string;
  points?: ReportChartPoint[];
  series?: ReportSeriesDef[];
  slices?: ReportDonutSlice[];
  /** Gauge value 0-100 (percent); null/undefined shows the empty state. */
  gaugeValue?: number | null;
  /** Dashed trend line of the first series (R7 C7 daily/weekly/monthly). */
  trendLine?: boolean;
  /** Dashed horizontal Goal line value (R7 C7 CSAT % charts). */
  goalValue?: number | null;
  /** Series key drawn against a second y-axis on the right (R7 C7). */
  dualAxisSeriesKey?: string;
  /** 100% stacked bars with counts inside segments (R7 C7). */
  stacked100?: boolean;
  /** Values are percentages: y-axis fixed to 0-100, tooltips "x.x%" (R8 F5/F15). */
  percentScale?: boolean;
  /** Response key the server exporter uses for this card (R8 F1). */
  exportCard?: string | null;
  /** Dim the card while its dashboard is reloading (R8 F11). */
  loading?: boolean;
}

/** Half-circle gauge, 0-100%, needle at the value, value in the center. */
function ReportGauge({ value }: { value: number }) {
  const clamped = Math.min(100, Math.max(0, value));
  const cx = 100;
  const cy = 105;
  const radius = 80;
  const angle = Math.PI - (clamped / 100) * Math.PI;
  const needleX = cx + (radius - 18) * Math.cos(angle);
  const needleY = cy - (radius - 18) * Math.sin(angle);
  return (
    <svg viewBox="0 0 200 125" className="h-full max-h-[220px] w-full" aria-hidden="true">
      {/* R7 C7 gauge bands: red 0-50, yellow 50-80, green 80-100. */}
      {[
        { from: 0, to: 50, color: '#DC2626' },
        { from: 50, to: 80, color: '#F59E0B' },
        { from: 80, to: 100, color: '#16A34A' },
      ].map((band) => {
        const startAngle = Math.PI - (band.from / 100) * Math.PI;
        const endAngle = Math.PI - (band.to / 100) * Math.PI;
        const x1 = cx + radius * Math.cos(startAngle);
        const y1 = cy - radius * Math.sin(startAngle);
        const x2 = cx + radius * Math.cos(endAngle);
        const y2 = cy - radius * Math.sin(endAngle);
        return (
          <path
            key={band.color}
            d={`M ${x1} ${y1} A ${radius} ${radius} 0 0 1 ${x2} ${y2}`}
            fill="none"
            stroke={band.color}
            strokeWidth="16"
          />
        );
      })}
      <line x1={cx} y1={cy} x2={needleX} y2={needleY} stroke="#1A1D24" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="5" fill="#1A1D24" />
      <text x={cx - radius} y={cy + 18} textAnchor="middle" fontSize="11" fill="#4B5563">
        0%
      </text>
      <text x={cx + radius} y={cy + 18} textAnchor="middle" fontSize="11" fill="#4B5563">
        100%
      </text>
      <text x={cx} y={cy - 22} textAnchor="middle" fontSize="26" fontWeight="700" fill="#1A1D24">
        {`${clamped}%`}
      </text>
    </svg>
  );
}

/** The colour is in the small mark; the word itself is always dark enough to read. */
const legendText = (name: string) => <span className="text-[var(--omni-text-primary)]">{name}</span>;

/**
 * Shared chart card for every reference chart type (work order R7 B4).
 * Multi-metric cards render every series with a legend. A card with no
 * data yet shows the honest "No results!" empty state in place.
 *
 * R8 F15: the chart is exposed to assistive technology as one
 * role="img" whose aria-label summarises it; in-fill data labels pick
 * the text colour with the best contrast against the fill; percent
 * tooltips are rounded to one decimal; the legend names the series that
 * uses the right-hand axis.
 */
export function ReportChartCard({
  type,
  title,
  tooltip,
  testId,
  points = [],
  series = [],
  slices = [],
  gaugeValue,
  trendLine = false,
  goalValue,
  dualAxisSeriesKey,
  stacked100 = false,
  percentScale = false,
  exportCard,
  loading = false,
}: ReportChartCardProps) {
  const { t } = useTranslation();
  const seriesName = (s: ReportSeriesDef): string => {
    const name = s.name ?? t(`reports.structure.series.${s.nameKey}`);
    return dualAxisSeriesKey === s.key ? t('reports.chart.rightAxisSeries', { name }) : name;
  };
  // Client rows are only the fallback for a card with no server key.
  const exportRows: CardExportRow[] =
    type === 'gauge'
      ? [{ metric: title, value: gaugeValue ?? '' }]
      : type === 'pie'
        ? slices.map((slice) => ({ name: slice.name, value: slice.value }))
        : points.map((point) => {
            const row: CardExportRow = { label: point.label };
            for (const s of series) row[seriesName(s)] = point[s.key] ?? '';
            return row;
          });
  // R7 C7: 100% stacked bars keep counts for the in-segment labels.
  const chartPoints = stacked100 ? toStackedPercentPoints(points, series) : points;
  // R7 C7: dashed linear trend of the first series on time-series lines.
  const trendPoints =
    trendLine && type === 'line' && series.length > 0 && points.length > 1
      ? withLinearTrend(points, series[0].key)
      : null;
  const sliceTotal = slices.reduce((sum, slice) => sum + slice.value, 0);
  const hasData =
    type === 'gauge'
      ? gaugeValue != null
      : type === 'pie'
        ? slices.length > 0 && sliceTotal > 0
        : points.length > 0 && series.length > 0;
  const yDomain = chartYDomain({ percentScale, stacked100 });
  const percentTooltip = percentScale || stacked100;
  const tooltipFormatter = percentTooltip
    ? (value: unknown) => formatPercentValue(value)
    : undefined;
  const summary = hasData
    ? summarizeChart(
        {
          type,
          title,
          points,
          series: series.map((s) => ({ key: s.key, name: seriesName(s) })),
          slices,
          gaugeValue,
          goalValue,
          percentScale,
        },
        t
      )
    : '';
  const goalLabel = {
    value: t('reports.goal'),
    position: 'insideTopRight' as const,
    fontSize: 11,
    fill: '#B91C1C',
  };

  return (
    <div
      data-testid={testId}
      aria-busy={loading || undefined}
      className={`bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] p-5 flex flex-col transition-opacity ${
        loading ? 'opacity-60' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-semibold text-[#374151] leading-snug">{title}</span>
        <div className="flex items-start gap-1">
          <InfoTip
            text={tooltip}
            testId={testId ? `${testId}-info` : undefined}
            panelTestId={testId ? `${testId}-tooltip` : undefined}
          />
          <ReportCardMenu title={title} rows={exportRows} exportCard={exportCard} testId={testId} />
        </div>
      </div>

      {!hasData ? (
        <div className="flex-1 min-h-0 pt-3">
          <ReportEmptyState testId={testId ? `${testId}-empty` : undefined} />
        </div>
      ) : (
        <div
          role="img"
          aria-label={summary}
          data-testid={testId ? `${testId}-chart` : undefined}
          className="flex-1 min-h-0 pt-3"
        >
          {type === 'gauge' ? (
            <ReportGauge value={gaugeValue as number} />
          ) : type === 'pie' ? (
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <RechartsTooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="55%"
                  outerRadius="82%"
                  paddingAngle={2}
                >
                  {slices.map((slice, index) => (
                    <Cell
                      key={slice.name}
                      fill={slice.color ?? REPORT_CHART_COLORS[index % REPORT_CHART_COLORS.length]}
                    />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
          ) : type === 'line' ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trendPoints ?? chartPoints}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} domain={yDomain} tick={{ fontSize: 11 }} />
                <RechartsTooltip formatter={tooltipFormatter} />
                <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                {goalValue != null && (
                  <ReferenceLine y={goalValue} stroke="#DC2626" strokeDasharray="6 4" label={goalLabel} />
                )}
                {series.map((s, index) => (
                  <Line
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    name={seriesName(s)}
                    stroke={seriesColor(s, index)}
                    strokeWidth={2}
                    dot={{ r: 2.5 }}
                  >
                    <LabelList dataKey={s.key} position="top" fontSize={10} fill="#374151" />
                  </Line>
                ))}
                {trendPoints && (
                  <Line
                    type="linear"
                    dataKey="__trend"
                    name={t('reports.trend')}
                    stroke="#6B7280"
                    strokeWidth={1.5}
                    strokeDasharray="6 4"
                    dot={false}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          ) : type === 'row' ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartPoints} layout="vertical">
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                <YAxis type="category" dataKey="label" width={130} tick={{ fontSize: 11 }} />
                <RechartsTooltip formatter={tooltipFormatter} />
                <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                {series.map((s, index) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={seriesName(s)}
                    fill={seriesColor(s, index)}
                    radius={[0, 4, 4, 0]}
                  >
                    <LabelList dataKey={s.key} position="right" fontSize={10} fill="#374151" />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartPoints}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="left" allowDecimals={false} domain={yDomain} tick={{ fontSize: 11 }} />
                {dualAxisSeriesKey && (
                  <YAxis yAxisId="right" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} />
                )}
                <RechartsTooltip formatter={tooltipFormatter} />
                <Legend wrapperStyle={{ fontSize: 12 }} formatter={legendText} />
                {goalValue != null && (
                  <ReferenceLine
                    yAxisId="left"
                    y={goalValue}
                    stroke="#DC2626"
                    strokeDasharray="6 4"
                    label={goalLabel}
                  />
                )}
                {series.map((s, index) => (
                  <Bar
                    key={s.key}
                    yAxisId={dualAxisSeriesKey === s.key ? 'right' : 'left'}
                    dataKey={stacked100 ? `${s.key}Pct` : s.key}
                    name={seriesName(s)}
                    fill={seriesColor(s, index)}
                    radius={stacked100 ? [0, 0, 0, 0] : [4, 4, 0, 0]}
                    stackId={stacked100 ? 'satisfaction' : undefined}
                  >
                    <LabelList
                      dataKey={s.key}
                      position={stacked100 ? 'center' : 'top'}
                      fontSize={10}
                      fill={stacked100 ? readableLabelColor(seriesColor(s, index)) : '#374151'}
                    />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      )}
    </div>
  );
}
