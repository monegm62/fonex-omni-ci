import { i18n } from '@/app/i18n';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import { useAuthStore } from '@/stores/auth.store';

/**
 * The one way the product draws a date: day first, digits 0-9 in both languages, the language of the app
 * (not of the browser) and the time zone of the company.
 *
 *   formatDateTime → 18/12/2026 11:00 AM   18/12/2026 11:00 ص
 *   formatDate     → 18/12/2026            (also tells whether two moments are on the same day)
 *   formatTime     → 11:00 AM              11:00 ص
 *
 * A second argument replaces the company's zone, for a report that names its own. A time that a person types in a
 * date field is the company's too: toDateField fills the field, fromDateField reads it, ZoneTip names the zone.
 */
export type Moment = string | number | Date | null | undefined;

const NO_DATE = '—';
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export const companyZone = (): string => resolveWorkspaceTimezone(useAuthStore.getState().activeWorkspace?.timezone);

// Making a formatter is slow, and a long conversation draws hundreds of times.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(arabic: boolean, timeZone: string): Intl.DateTimeFormat {
  const key = `${arabic} ${timeZone}`;
  let found = formatters.get(key);
  if (!found) {
    const options: Intl.DateTimeFormatOptions = {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h12',
    };
    const locale = arabic ? 'ar-EG-u-nu-latn' : 'en-GB';
    try {
      found = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      // An old browser may not know the zone.
      found = new Intl.DateTimeFormat(locale, options);
    }
    formatters.set(key, found);
  }
  return found;
}

function draw(value: Moment, timeZone: string | null | undefined, withDate: boolean, withTime: boolean): string {
  if (value === null || value === undefined || value === '') return NO_DATE;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return NO_DATE;
  // A day without a time (an end of a contract) is the same day everywhere.
  const zone = DAY_ONLY.test(String(value)) ? 'UTC' : timeZone || companyZone();
  const parts = formatter(i18n.language === 'ar', zone).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  const day = `${part('day')}/${part('month')}/${part('year')}`;
  const time = `${part('hour').padStart(2, '0')}:${part('minute')} ${part('dayPeriod').toUpperCase()}`;
  return [withDate && day, withTime && time].filter(Boolean).join(' ');
}

export const formatDateTime = (value: Moment, timeZone?: string | null): string => draw(value, timeZone, true, true);
export const formatDate = (value: Moment, timeZone?: string | null): string => draw(value, timeZone, true, false);
export const formatTime = (value: Moment, timeZone?: string | null): string => draw(value, timeZone, false, true);

/** How far the clocks of a zone are ahead of UTC at a moment, in milliseconds. */
function ahead(at: number, timeZone: string): number {
  const read = (zone?: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
    }).formatToParts(at);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = read(timeZone);
  } catch {
    parts = read();
  }
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(at / 1000) * 1000;
}

/** A moment as the value of a `datetime-local` field, on the clocks of the company. The first 10 letters are the day. */
export function toDateField(value: Moment, timeZone = companyZone()): string {
  const at = value === null || value === undefined || value === '' ? NaN : new Date(value).getTime();
  return Number.isNaN(at) ? '' : new Date(at + ahead(at, timeZone)).toISOString().slice(0, 16);
}

/** What was typed in a date field (a day, or a day and a time) as a moment, read on the clocks of the company. */
export function fromDateField(text: string, timeZone = companyZone()): string | null {
  const wall = Date.parse(`${text.length === 10 ? `${text}T00:00` : text}Z`);
  if (Number.isNaN(wall)) return null;
  // Twice: the first guess can be on the other side of a change of the clocks.
  const guess = wall - ahead(wall, timeZone);
  return new Date(wall - ahead(guess, timeZone)).toISOString();
}
