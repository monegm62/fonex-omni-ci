/** Workspace-timezone calendar-day ranges for AI analytics. */
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDay(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** The calendar day `now` falls on in `timezone` (UTC when the zone is unknown). */
function dayInTimezone(timezone: string, now: Date): { year: number; month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return { year: get('year'), month: get('month'), day: get('day') };
  } catch {
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
  }
}

/**
 * The default analytics range: the last 7 calendar days ending today, where
 * "today" is the workspace timezone's day (not the browser's, not UTC).
 */
export function workspaceDateRange(
  timezone: string,
  now: Date = new Date(),
  days = 7
): { from: string; to: string } {
  const today = dayInTimezone(resolveWorkspaceTimezone(timezone), now);
  const end = Date.UTC(today.year, today.month - 1, today.day);
  const start = new Date(end - (days - 1) * 86_400_000);
  return {
    from: formatDay(start.getUTCFullYear(), start.getUTCMonth() + 1, start.getUTCDate()),
    to: formatDay(today.year, today.month, today.day),
  };
}

