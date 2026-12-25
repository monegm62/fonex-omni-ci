import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { TimezoneSelect } from '@/design-system/TimezoneSelect';
import { formatUtcOffset, getAllTimezones } from '@/design-system/timezones';
import { getAllCountries } from '@/design-system/countries';

describe('Phase 11 F10 — Worldwide Timezone & Country Selectors', () => {
  beforeEach(() => {
    void i18n.changeLanguage('en');
  });

  it('offers all platform IANA time zones and handles Egypt DST winter vs summer offsets', () => {
    const winter = formatUtcOffset('Africa/Cairo', new Date('2026-04-20T12:00:00Z'));
    const summer = formatUtcOffset('Africa/Cairo', new Date('2026-05-04T12:00:00Z'));
    expect(winter).toBe('UTC+02:00');
    expect(summer).toBe('UTC+03:00');

    const zones = getAllTimezones();
    expect(zones.length).toBeGreaterThan(100);
    expect(zones.some((z) => z.id === 'Africa/Cairo')).toBe(true);
    expect(zones.some((z) => z.id === 'Asia/Tokyo')).toBe(true);
  });

  it('filters timezones by city, Arabic country name, and offset', async () => {
    const user = userEvent.setup();
    let selected = 'Africa/Cairo';
    render(
      <I18nextProvider i18n={i18n}>
        <TimezoneSelect value={selected} onChange={(z) => { selected = z; }} testId="tz-test" />
      </I18nextProvider>
    );

    const search = screen.getByTestId('tz-test-search');
    await user.type(search, 'ماليزيا');
    const select = screen.getByTestId('tz-test') as HTMLSelectElement;
    const optionValues = Array.from(select.options).map((o) => o.value);
    expect(optionValues.some((v) => v === 'Asia/Kuching' || v === 'Asia/Singapore')).toBe(true);

    await user.clear(search);
    await user.type(search, 'Kenya');
    const kenyaOptions = Array.from(select.options).map((o) => o.value);
    expect(kenyaOptions).toContain('Africa/Nairobi');
  });

  it('G6: every country in countries.ts finds at least one timezone by English and Arabic name, and aliases match', () => {
    const zones = getAllTimezones();
    const enCountries = getAllCountries('en');
    const arCountries = getAllCountries('ar');

    const missingEn = enCountries.filter(
      (c) => !zones.some((z) => z.searchText.includes(c.name.toLowerCase()))
    );
    const missingAr = arCountries.filter(
      (c) => !zones.some((z) => z.searchText.includes(c.name.toLowerCase()))
    );
    expect(missingEn.map((c) => c.code)).toEqual([]);
    expect(missingAr.map((c) => c.code)).toEqual([]);

    // Alias matching: Asia/Calcutta and Asia/Kolkata resolve to the supported option.
    render(
      <I18nextProvider i18n={i18n}>
        <TimezoneSelect value="Asia/Kolkata" onChange={() => undefined} testId="tz-alias" />
      </I18nextProvider>
    );
    const aliasSelect = screen.getByTestId('tz-alias') as HTMLSelectElement;
    expect(['Asia/Kolkata', 'Asia/Calcutta']).toContain(aliasSelect.value);
  });

  it('lists all world countries localized to active language with Egypt first', () => {
    const en = getAllCountries('en');
    expect(en.length).toBeGreaterThan(150);
    expect(en[0].code).toBe('EG');
    expect(en[0].name).toBe('Egypt');

    const ar = getAllCountries('ar');
    expect(ar[0].code).toBe('EG');
    expect(ar[0].name).toBe('مصر');
  });
});
