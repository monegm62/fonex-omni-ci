import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { formatDate, formatDateTime, formatTime, fromDateField, toDateField } from '@/lib/dates';
import { useAuthStore } from '@/stores/auth.store';

const zone = (timezone: string) =>
  useAuthStore.setState({ activeWorkspace: { id: 1, name: 'Acme', timezone } as never });

afterEach(() => setAppLocale('en'));

// The inbox joins with its own branch; the reports keep the short form of their exported files.
const OWN_WAY = /modules[\\/](inbox|reports)[\\/]/;

describe('dates', () => {
  it('are drawn by this helper only', () => {
    const others = (readdirSync('src', { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !OWN_WAY.test(file))
      .filter((file) => /dateStyle|toLocaleTimeString|\)\.toLocale(Date)?String\((i18n\.language)?\)/.test(
        // Numbers have a toLocaleString too: only what follows `new Date(…)` counts.
        (readFileSync(join('src', file), 'utf8').match(/new Date\([^)]*\)\.toLocale\w*\([^)]*\)|dateStyle/g) ?? [])
          .filter((use) => !use.includes('en-CA'))
          .join('\n')
      ));
    expect(others).toEqual([]);
  });

  it('puts the day first, in English and in Arabic, with the digits 0-9', () => {
    zone('Africa/Cairo');
    expect(formatDateTime('2026-08-06T12:00:00Z')).toBe('06/08/2026 03:00 PM');
    expect(formatDate('2026-08-06T12:00:00Z')).toBe('06/08/2026');
    expect(formatTime('2026-08-06T12:00:00Z')).toBe('03:00 PM');
    setAppLocale('ar');
    expect(formatDateTime('2026-12-18T09:05:00Z')).toBe('18/12/2026 11:05 ص');
    expect(formatTime('2026-12-18T12:05:00Z')).toBe('02:05 م');
  });

  it('uses the time zone of the company, so the day can change', () => {
    zone('Asia/Dubai');
    expect(formatDateTime('2026-12-18T21:30:00Z')).toBe('19/12/2026 01:30 AM');
    zone('Africa/Cairo');
    expect(formatDateTime('2026-12-18T21:30:00Z')).toBe('18/12/2026 11:30 PM');
    expect(formatDate('2026-12-18T21:30:00Z', 'Asia/Dubai')).toBe('19/12/2026');
  });

  it('fills a date field and reads it again on the clocks of the company, in winter and in summer', () => {
    zone('Africa/Cairo');
    expect(toDateField('2026-12-30T15:00:30Z')).toBe('2026-12-30T17:00');
    expect(fromDateField('2026-12-30T17:00')).toBe('2026-12-30T15:00:00.000Z');
    expect(fromDateField('2026-08-06T15:00')).toBe('2026-08-06T12:00:00.000Z');
    expect(fromDateField('2026-08-06')).toBe('2026-08-05T21:00:00.000Z');
    zone('America/New_York');
    // Both sides of the hour that is skipped there in March.
    expect(fromDateField('2026-03-08T01:30')).toBe('2026-03-08T06:30:00.000Z');
    expect(fromDateField('2026-03-08T03:30')).toBe('2026-03-08T07:30:00.000Z');
    for (const nothing of ['', 'soon']) expect(fromDateField(nothing)).toBeNull();
    expect(toDateField(null)).toBe('');
  });

  it('keeps a day without a time the same day in every zone', () => {
    zone('America/New_York');
    expect(formatDate('2027-01-31')).toBe('31/01/2027');
  });

  it('writes midnight and noon as 12', () => {
    expect(formatTime('2026-12-18T00:24:00Z', 'UTC')).toBe('12:24 AM');
    expect(formatTime('2026-12-18T12:24:00Z', 'UTC')).toBe('12:24 PM');
  });

  it('shows a line for no date, and does not break on a zone the browser does not know', () => {
    for (const nothing of [null, undefined, '', 'not-a-date']) expect(formatDateTime(nothing)).toBe('—');
    expect(formatDate('2026-12-18T12:00:00Z', 'Moon/Base')).toBe('18/12/2026');
  });
});
