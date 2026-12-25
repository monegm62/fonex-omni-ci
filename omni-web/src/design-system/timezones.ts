import { ZONE_COUNTRIES } from './zone1970';

export const DEFAULT_TIMEZONE = 'Africa/Cairo';

export function resolveWorkspaceTimezone(value?: string | null): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || DEFAULT_TIMEZONE;
}

export interface TimezoneOption {
  id: string;
  offset: string;
  label: string;
  searchText: string;
}

/**
 * Bidirectional canonical IANA aliases between Ruby TZInfo and browser Intl lists (G6).
 * For example, browsers may expose `Asia/Calcutta` while Ruby stores `Asia/Kolkata`.
 */
const ALIAS_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Asia/Calcutta', 'Asia/Kolkata'],
  ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
  ['Asia/Katmandu', 'Asia/Kathmandu'],
  ['Asia/Rangoon', 'Asia/Yangon'],
  ['Europe/Kiev', 'Europe/Kyiv'],
  ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
  ['America/Godthab', 'America/Nuuk'],
  ['Pacific/Ponape', 'Pacific/Pohnpei'],
  ['Pacific/Truk', 'Pacific/Chuuk'],
  ['Atlantic/Faeroe', 'Atlantic/Faroe'],
];

const ALIAS_MAP: Record<string, string> = {};
for (const [a, b] of ALIAS_PAIRS) {
  ALIAS_MAP[a] = b;
  ALIAS_MAP[b] = a;
}

export function resolveSupportedZoneId(value: string, options: readonly TimezoneOption[]): string {
  if (!value) return value;
  if (options.some((o) => o.id === value)) return value;
  const alias = ALIAS_MAP[value];
  if (alias && options.some((o) => o.id === alias)) return alias;
  return value;
}

const FALLBACK_ZONES = [
  'Africa/Cairo',
  'UTC',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Europe/London',
  'America/New_York',
  'Asia/Tokyo',
];

export function formatUtcOffset(timeZone: string, at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
    }).formatToParts(at);
    const raw = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    if (raw === 'GMT' || raw === 'UTC') return 'UTC+00:00';
    const match = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(raw);
    if (!match) return raw.replace('GMT', 'UTC');
    const sign = match[1];
    const hh = match[2].padStart(2, '0');
    const mm = (match[3] ?? '00').padStart(2, '0');
    return `UTC${sign}${hh}:${mm}`;
  } catch {
    return 'UTC+00:00';
  }
}

export function getAllTimezones(at: Date = new Date()): TimezoneOption[] {
  const supported =
    typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : FALLBACK_ZONES;

  const list = supported.includes('UTC') ? supported : ['UTC', ...supported];
  const enRegion =
    typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
  const arRegion =
    typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['ar'], { type: 'region' }) : null;

  return list.map((id) => {
    const offset = formatUtcOffset(id, at);
    const alias = ALIAS_MAP[id];
    const regions = ZONE_COUNTRIES[id] ?? (alias ? ZONE_COUNTRIES[alias] : undefined) ?? [];
    const countryNames: string[] = [];
    for (const code of regions) {
      const en = enRegion?.of(code);
      const ar = arRegion?.of(code);
      if (en) countryNames.push(en);
      if (ar) countryNames.push(ar);
    }
    const city = id.split('/').slice(1).join(' ').replace(/_/g, ' ');
    const label = `${id} (${offset})`;
    const searchText = `${id} ${alias ?? ''} ${city} ${offset} ${countryNames.join(' ')}`.toLowerCase();
    return { id, offset, label, searchText };
  });
}
