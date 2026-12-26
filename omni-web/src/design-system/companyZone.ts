/** Apart from timezones.ts: every page needs these two, only the zone picker needs the list of the world's zones. */
export const DEFAULT_TIMEZONE = 'Africa/Cairo';

export function resolveWorkspaceTimezone(value?: string | null): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || DEFAULT_TIMEZONE;
}
