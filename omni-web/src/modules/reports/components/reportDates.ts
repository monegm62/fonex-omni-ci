/** Date text-input validation for the report filters (work order R8 F8). */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True only for a real calendar date written as YYYY-MM-DD. */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export type DateInputError = 'invalidDate' | 'order';

/** A single optional date: empty is allowed, anything else must be real. */
export function dateError(value: string): DateInputError | null {
  const trimmed = value.trim();
  return trimmed === '' || isValidIsoDate(trimmed) ? null : 'invalidDate';
}

/**
 * A from/to pair: each side is optional but must be a real date, and
 * when both are given `from` must not be after `to`.
 */
export function dateRangeError(from: string, to: string): DateInputError | null {
  const start = from.trim();
  const end = to.trim();
  if ((start !== '' && !isValidIsoDate(start)) || (end !== '' && !isValidIsoDate(end))) {
    return 'invalidDate';
  }
  return start !== '' && end !== '' && start > end ? 'order' : null;
}

/** i18n key of the inline error for a date input error. */
export function dateErrorKey(error: DateInputError): string {
  return error === 'order' ? 'reports.filters.errorDateOrder' : 'reports.filters.errorInvalidDate';
}
