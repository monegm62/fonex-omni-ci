/**
 * Filter value helpers shared by the report views.
 *
 * Id filters (queue, channel, agent, platform ...) keep the
 * comma-separated string the backend accepts. Free-text multi-select
 * filters (Dissatisfaction Reason, Root Cause) hold a JSON array string
 * instead, because a value may itself contain a comma; they are sent as
 * repeated `key[]=` params (work order R8 B3).
 */

export function encodeFilterList(values: string[]): string {
  return values.length > 0 ? JSON.stringify(values) : '';
}

export function decodeFilterList(value: string | undefined | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item !== '');
    }
  } catch {
    // Not a JSON list: a single plain value.
  }
  return [value];
}

/** Request param of a free-text multi filter: the list, or undefined when empty. */
export function listParam(value: string | undefined | null): string[] | undefined {
  const list = decodeFilterList(value);
  return list.length > 0 ? list : undefined;
}

/**
 * Tabs whose reference filter bar has no Agent filter (R7 C7). The
 * hidden filter is also left out of the request and the export (R8 F3).
 */
export function isAgentFilterHidden(tab: string): boolean {
  return tab === 'transfers' || tab === 'abandoned';
}
