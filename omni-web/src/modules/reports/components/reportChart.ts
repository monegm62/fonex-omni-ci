import type { ReportCardType } from './reportStructure';

/**
 * Chart data types, palette and pure chart helpers shared by the report
 * cards (work order R8 G3: non-component exports live in plain .ts files).
 */
export interface ReportSeriesDef {
  /** Data key in each chart point. */
  key: string;
  /** i18n key suffix under reports.structure.series. */
  nameKey?: string;
  /** Literal series name for data-driven series (e.g. one per platform). */
  name?: string;
  color?: string;
}

export interface ReportChartPoint {
  label: string;
  [key: string]: string | number;
}

export interface ReportDonutSlice {
  name: string;
  value: number;
  color?: string;
}

export type ReportChartType = Extract<ReportCardType, 'bar' | 'row' | 'line' | 'pie' | 'gauge'>;

export const REPORT_CHART_COLORS = [
  '#0C646E',
  '#1AB296',
  '#FE7312',
  '#3B82F6',
  '#8B5CF6',
  '#EC4899',
  '#F59E0B',
  '#6B7280',
];

export function seriesColor(series: ReportSeriesDef, index: number): string {
  return series.color ?? REPORT_CHART_COLORS[index % REPORT_CHART_COLORS.length];
}

/**
 * Y-axis domain. Percent charts (CSAT %, 100% stacked) are fixed to
 * 0-100 so the dashed Goal line is always inside the plot (R8 F5).
 */
export function chartYDomain(options: {
  percentScale?: boolean;
  stacked100?: boolean;
}): [number, number] | undefined {
  return options.percentScale || options.stacked100 ? [0, 100] : undefined;
}

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const normalized = hex.replace('#', '');
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((char) => char + char)
          .join('')
      : normalized;
  const red = Number.parseInt(full.slice(0, 2), 16);
  const green = Number.parseInt(full.slice(2, 4), 16);
  const blue = Number.parseInt(full.slice(4, 6), 16);
  return (
    0.2126 * channelLuminance(red) +
    0.7152 * channelLuminance(green) +
    0.0722 * channelLuminance(blue)
  );
}

/** WCAG 2.x contrast ratio between two #RRGGBB colours. */
export function contrastRatio(first: string, second: string): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Pure black / white: for ANY fill the better of the two is >= 4.58:1,
// which a softer dark (e.g. slate) cannot guarantee on mid-tone fills.
export const CHART_LABEL_DARK = '#000000';
export const CHART_LABEL_LIGHT = '#FFFFFF';

/**
 * Text colour for a data label drawn on top of a fill (R8 F15): dark
 * text on light fills, white only where white is the better contrast.
 */
export function readableLabelColor(fill: string): string {
  return contrastRatio(fill, CHART_LABEL_DARK) >= contrastRatio(fill, CHART_LABEL_LIGHT)
    ? CHART_LABEL_DARK
    : CHART_LABEL_LIGHT;
}

/** Round to one decimal (percent tooltips, R8 F15). */
export function roundPercent(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 92.3333 -> "92.3%"; non-numeric values pass through as text. */
export function formatPercentValue(value: unknown): string {
  if (value == null || value === '') return '';
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? `${roundPercent(numeric)}%` : String(value);
}

/** 100% stacked bars: each series as a share of the point total. */
export function toStackedPercentPoints(
  points: ReportChartPoint[],
  series: ReportSeriesDef[]
): ReportChartPoint[] {
  return points.map((point) => {
    const total = series.reduce((sum, s) => sum + (Number(point[s.key]) || 0), 0);
    const row: ReportChartPoint = { ...point };
    for (const s of series) {
      row[`${s.key}Pct`] = total > 0 ? ((Number(point[s.key]) || 0) / total) * 100 : 0;
    }
    return row;
  });
}

/** Least-squares linear trend of one series, as a `__trend` key per point. */
export function withLinearTrend(points: ReportChartPoint[], key: string): ReportChartPoint[] {
  const n = points.length;
  const ys = points.map((point) => Number(point[key]) || 0);
  const meanX = (n - 1) / 2;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  const denominator = ys.reduce((sum, _y, index) => sum + (index - meanX) ** 2, 0);
  const slope =
    denominator === 0
      ? 0
      : ys.reduce((sum, y, index) => sum + (index - meanX) * (y - meanY), 0) / denominator;
  const intercept = meanY - slope * meanX;
  return points.map((point, index) => ({
    ...point,
    __trend: Math.round((intercept + slope * index) * 100) / 100,
  }));
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface ChartSummaryInput {
  type: ReportChartType;
  title: string;
  points: ReportChartPoint[];
  /** Series with their display names already resolved. */
  series: Array<{ key: string; name: string }>;
  slices: ReportDonutSlice[];
  gaugeValue?: number | null;
  goalValue?: number | null;
  percentScale?: boolean;
}

const SUMMARY_MAX_SERIES = 4;
const SUMMARY_MAX_SLICES = 6;

/**
 * One-sentence text alternative of a chart for its role="img"
 * aria-label (R8 F15): chart type, size, and the highest / lowest
 * point of each series (or every slice of a donut).
 */
export function summarizeChart(input: ChartSummaryInput, t: Translate): string {
  const type = t(`reports.chart.type.${input.type}`);
  const unit = input.percentScale ? '%' : '';
  let body: string;

  if (input.type === 'gauge') {
    body = t('reports.chart.summaryGauge', {
      title: input.title,
      type,
      value: roundPercent(Math.min(100, Math.max(0, input.gaugeValue ?? 0))),
    });
  } else if (input.type === 'pie') {
    const total = input.slices.reduce((sum, slice) => sum + slice.value, 0);
    const items = input.slices
      .slice(0, SUMMARY_MAX_SLICES)
      .map((slice) =>
        t('reports.chart.sliceItem', {
          name: slice.name,
          value: slice.value,
          pct: total > 0 ? roundPercent((slice.value / total) * 100) : 0,
        })
      )
      .join(', ');
    body = t('reports.chart.summaryPie', { title: input.title, type, items });
  } else {
    const ranges = input.series
      .slice(0, SUMMARY_MAX_SERIES)
      .map((s) => {
        let max = input.points[0];
        let min = input.points[0];
        for (const point of input.points) {
          if ((Number(point[s.key]) || 0) > (Number(max[s.key]) || 0)) max = point;
          if ((Number(point[s.key]) || 0) < (Number(min[s.key]) || 0)) min = point;
        }
        return t('reports.chart.seriesRange', {
          name: s.name,
          max: `${roundPercent(Number(max[s.key]) || 0)}${unit}`,
          maxLabel: max.label,
          min: `${roundPercent(Number(min[s.key]) || 0)}${unit}`,
          minLabel: min.label,
        });
      })
      .join('; ');
    body = t('reports.chart.summarySeries', {
      title: input.title,
      type,
      count: input.points.length,
      series: ranges,
    });
  }

  return input.goalValue != null
    ? `${body} ${t('reports.chart.goalLine', { goal: input.goalValue })}`
    : body;
}
