import type { ReactNode } from 'react';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import type { ReportChartPoint, ReportSeriesDef } from './reportChart';

/**
 * Pure formatters and API-row -> card-data mappers shared by the report
 * views (work order R8 G3: moved out of ReportStructureCards.tsx so that
 * file only exports components).
 */

/** 1234 -> "1,234" (locale grouping), null/undefined stays empty. */
export function formatCount(value: number | null | undefined): string | null {
  return value == null ? null : value.toLocaleString();
}

/** 92.5 -> "92.5%" */
export function formatPct(value: number | null | undefined): string | null {
  return value == null ? null : `${value}%`;
}

/** Seconds -> minutes with one decimal, for "(min)" columns/series. */
export function formatMinutes(sec: number | null | undefined): string {
  return sec == null ? '-' : (sec / 60).toFixed(1);
}

export function minutesValue(sec: number | null | undefined): number {
  return sec == null ? 0 : Math.round((sec / 60) * 100) / 100;
}

/** Platform display name without the channel class prefix. */
export function platformName(platform: string | null | undefined): string {
  return platform ? platform.replace('Channel::', '') : '-';
}

/** ISO timestamp -> "2026-12-16 09:00" in the workspace timezone. */
export function formatDateTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: resolveWorkspaceTimezone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

/** Hour of day (0-23) of an ISO timestamp in the workspace timezone. */
export function hourInTimezone(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: resolveWorkspaceTimezone(timeZone),
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

/** Series of the Conversations breakdown bars/lines (all/routed/resolved). */
export const CONVERSATION_SERIES: ReportSeriesDef[] = [
  { key: 'total', nameKey: 'allConversations' },
  { key: 'routed', nameKey: 'routedConversations' },
  { key: 'resolved', nameKey: 'resolvedConversations' },
];

/** Series of the Metrics Performance bars (minutes). */
export const METRICS_SERIES: ReportSeriesDef[] = [
  { key: 'waitMin', nameKey: 'totalWaitingTimeAvg' },
  { key: 'operationalWaitMin', nameKey: 'operationalWaitingTimeAvg' },
  { key: 'frtMin', nameKey: 'avgFrt' },
  { key: 'ahtMin', nameKey: 'avgHandlingTime' },
];

export interface BreakdownPointRow {
  name: string;
  total: number;
  routed?: number;
  resolved: number;
  abandoned?: number;
}

/** Breakdown rows -> Conversations bar points (platform prefix stripped). */
export function breakdownPoints(
  rows: BreakdownPointRow[],
  stripPlatformPrefix = false
): ReportChartPoint[] {
  return rows.map((row) => ({
    label: stripPlatformPrefix ? platformName(row.name) : row.name,
    total: row.total,
    routed: row.routed ?? 0,
    resolved: row.resolved,
    abandoned: row.abandoned ?? 0,
  }));
}

export interface MetricsPointRow {
  name?: string;
  bucket?: string;
  hour?: number;
  avg_wait_sec?: number;
  avg_operational_wait_sec?: number;
  avg_first_response_sec: number;
  avg_handle_time_sec?: number;
  avg_resolution_sec?: number;
}

/** Breakdown/day-hour/month rows -> Metrics Performance bar points (minutes). */
export function metricsPoints(rows: MetricsPointRow[]): ReportChartPoint[] {
  return rows.map((row) => ({
    label:
      (row.name ? platformName(row.name) : undefined) ??
      row.bucket ??
      `${String(row.hour ?? 0).padStart(2, '0')}:00`,
    waitMin: minutesValue(row.avg_wait_sec),
    operationalWaitMin: minutesValue(row.avg_operational_wait_sec),
    frtMin: minutesValue(row.avg_first_response_sec),
    ahtMin: minutesValue(row.avg_handle_time_sec ?? row.avg_resolution_sec),
  }));
}

export interface LabelPlatformRow {
  title: string;
  platform: string | null;
  conversations_count: number;
}

/**
 * Labels Distribution by Platform: one chart point per label title with
 * one numeric series per platform (label x platform counts pivoted).
 */
export function labelsByPlatformPoints(
  rows: LabelPlatformRow[],
  platforms: string[],
  titles: string[]
): ReportChartPoint[] {
  return titles.map((title) => {
    const point: ReportChartPoint = { label: title };
    for (const platform of platforms) {
      point[platform] =
        rows.find((row) => row.title === title && platformName(row.platform) === platform)
          ?.conversations_count ?? 0;
    }
    return point;
  });
}

export type DetailRowKind = 'assigned' | 'handled' | 'event' | 'abandoned';

/**
 * API detail rows -> structure-table cells for the Live/Historical
 * detail tables (R7 B10/B12). `labels` carries the localized Yes/No for
 * the WH Queued column; durations are formatted by the caller-shared
 * formatter passed in to avoid a circular import.
 */
export function detailTableRows(
  rows: Array<Record<string, unknown>>,
  kind: DetailRowKind,
  timezone: string,
  labels: { yes: string; no: string },
  formatDuration: (sec: number) => string
): Array<Record<string, ReactNode>> {
  return rows.map((r) => {
    const occurred = (r.occurred_at ?? r.created_at) as string | undefined;
    const base: Record<string, ReactNode> = {
      __key: String(r.id ?? r.conversation_id ?? ''),
      sessionId: `#${String(r.session_id ?? '')}`,
      dayHour: hourInTimezone(occurred, timezone),
      queue: String(r.workgroup_name ?? '-'),
      platform: platformName(r.platform as string | null),
      channel: String(r.channel_name ?? '-'),
      link: typeof r.conversation_id === 'number' ? r.conversation_id : '-',
    };
    if (kind === 'assigned') {
      return {
        ...base,
        assignTime: formatDateTime(r.assigned_at as string | undefined, timezone),
        assignRoutingPathAgents: String(r.routing_path_agents ?? '-'),
        assignCounts: typeof r.assign_count === 'number' ? r.assign_count : '-',
      };
    }
    if (kind === 'handled') {
      const dur = (v: unknown) => (typeof v === 'number' ? formatDuration(v) : '-');
      return {
        ...base,
        queuedTime: formatDateTime(r.enqueued_at as string | undefined, timezone),
        assignTime: formatDateTime(r.assigned_at as string | undefined, timezone),
        agentFRT: dur(r.agent_frt_sec),
        resolveTime: formatDateTime(r.resolved_at as string | undefined, timezone),
        agent: String(r.agent_name ?? '-'),
        whQueued: r.wh_queued ? labels.yes : labels.no,
        waitingTime: dur(r.wait_sec),
        frt: dur(r.first_response_sec),
        handlingTime: dur(r.handle_time_sec),
        snoozeTime: dur(r.snooze_sec),
        csatScore: typeof r.csat_score === 'number' ? r.csat_score : '-',
      };
    }
    if (kind === 'abandoned') {
      return { ...base, date: formatDateTime(occurred, timezone) };
    }
    return {
      ...base,
      date: formatDateTime(occurred, timezone),
      missedRoutingPathAgents: String(r.missed_routing_path_agents ?? '-'),
      misses: typeof r.misses_count === 'number' ? r.misses_count : '-',
      agents: String(r.agent_name ?? '-'),
      agent: String(r.agent_name ?? '-'),
      manualJoinByAgent: String(r.agent_name ?? '-'),
    };
  });
}
