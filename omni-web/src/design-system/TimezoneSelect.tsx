import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAllTimezones, resolveSupportedZoneId } from './timezones';

export interface TimezoneSelectProps {
  value: string;
  onChange: (nextZone: string) => void;
  id?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Shared worldwide IANA timezone selector (Phase 11 F10 + G6).
 * Uses platform `Intl.supportedValuesOf('timeZone')` with tzdb `zone1970.tab`
 * country search (EN & AR), alias normalization, and no overlapping icon in RTL.
 */
export function TimezoneSelect({
  value,
  onChange,
  id,
  testId = 'timezone-select',
  disabled = false,
  className = '',
}: TimezoneSelectProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');

  const allOptions = useMemo(() => getAllTimezones(), []);
  const resolvedValue = useMemo(() => resolveSupportedZoneId(value, allOptions), [value, allOptions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allOptions;
    const matches = allOptions.filter((opt) => opt.searchText.includes(q));
    if (resolvedValue && !matches.some((m) => m.id === resolvedValue)) {
      const current = allOptions.find((m) => m.id === resolvedValue);
      return current ? [current, ...matches] : matches;
    }
    return matches;
  }, [allOptions, query, resolvedValue]);

  return (
    <div className={`space-y-1.5 ${className}`} data-testid={`${testId}-wrapper`}>
      <div className="relative">
        <Search
          className="h-3.5 w-3.5 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-2.5 pointer-events-none"
          aria-hidden="true"
        />
        <input
          type="search"
          disabled={disabled}
          value={query}
          data-testid={`${testId}-search`}
          aria-label={t('common.searchTimezone')}
          placeholder={t('common.searchTimezone')}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full h-9 ps-8 pe-2.5 rounded-md border border-[#D0D5DD] bg-white text-xs text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)] disabled:opacity-60"
        />
      </div>
      <select
        id={id}
        dir="ltr"
        disabled={disabled}
        data-testid={testId}
        value={resolvedValue}
        onChange={(e) => onChange(e.target.value)}
        className="w-full h-10 px-3 rounded-md border border-[#D0D5DD] bg-white text-sm text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)] disabled:opacity-60"
      >
        {!allOptions.some((o) => o.id === resolvedValue) && resolvedValue && (
          <option value={resolvedValue}>{resolvedValue}</option>
        )}
        {filtered.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
