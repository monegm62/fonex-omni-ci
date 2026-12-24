import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ReportFilterPill, type ReportFilterPillIcon } from './ReportFilterPill';
import { dateError, dateErrorKey, dateRangeError } from './reportDates';
import { decodeFilterList, encodeFilterList } from './reportFilterValues';

export interface ReportFilterOption {
  value: string;
  label: string;
}

export type ReportFilterKind = 'date' | 'dateRange' | 'dayHour' | 'select' | 'text';

/**
 * One declarative filter of a reference dashboard (work order R7 B1).
 * `key` is the API query parameter name, except `dateRange`, which reads
 * and writes the `from` / `to` parameters. The visible name comes from
 * `labelKey` and matches the reference dashboard filter name and order.
 * Rendered as a reference filter pill (R7 C1): select filters are
 * multi-select checkbox lists whose value is the comma-separated list
 * the backend accepts, Day Hour is a "between" hour range, and Date
 * offers the reference presets plus a custom range.
 *
 * `freeText` marks a multi-select whose options are free text
 * (Dissatisfaction Reason, Root Cause): its value is a JSON array
 * string (see reportFilterValues) so an option containing a comma is
 * never split (R8 B3).
 */
export interface ReportFilterDef {
  key: string;
  kind: ReportFilterKind;
  labelKey: string;
  testId: string;
  options?: ReportFilterOption[];
  freeText?: boolean;
  placeholderKey?: string;
  inputClassName?: string;
}

interface ReportFiltersProps {
  defs: ReportFilterDef[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  testId?: string;
  className?: string;
  children?: ReactNode;
}

const POPOVER_INPUT_CLASS =
  'h-9 w-full rounded-[6px] border border-[#D1D5DB] bg-white px-2.5 text-[13px] text-[#374151]';
const APPLY_CLASS =
  'h-9 w-full rounded-[6px] bg-[var(--omni-primary)] text-[13px] font-semibold text-white cursor-pointer disabled:opacity-50';
const PRESET_CLASS =
  'block w-full cursor-pointer rounded-[6px] px-2.5 py-2 text-start text-[13px] text-[#374151] hover:bg-[#F3F4F6]';
const ERROR_CLASS = 'text-[12px] font-medium text-[#B91C1C]';

function isoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

interface DatePreset {
  key: string;
  labelKey: string;
  range: (today: Date) => { from: string; to: string };
}

const DATE_PRESETS: DatePreset[] = [
  { key: 'today', labelKey: 'reports.filters.presetToday', range: (today) => ({ from: isoDate(today), to: isoDate(today) }) },
  {
    key: 'yesterday',
    labelKey: 'reports.filters.presetYesterday',
    range: (today) => ({ from: isoDate(addDays(today, -1)), to: isoDate(addDays(today, -1)) }),
  },
  { key: 'last7', labelKey: 'reports.filters.presetLast7', range: (today) => ({ from: isoDate(addDays(today, -6)), to: isoDate(today) }) },
  { key: 'last30', labelKey: 'reports.filters.presetLast30', range: (today) => ({ from: isoDate(addDays(today, -29)), to: isoDate(today) }) },
  {
    key: 'thisMonth',
    labelKey: 'reports.filters.presetThisMonth',
    range: (today) => ({ from: isoDate(new Date(today.getFullYear(), today.getMonth(), 1)), to: isoDate(today) }),
  },
  {
    key: 'lastMonth',
    labelKey: 'reports.filters.presetLastMonth',
    range: (today) => ({
      from: isoDate(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
      to: isoDate(new Date(today.getFullYear(), today.getMonth(), 0)),
    }),
  },
];

function pillIcon(def: ReportFilterDef): ReportFilterPillIcon {
  if (def.kind === 'date' || def.kind === 'dateRange') return 'calendar';
  if (def.kind === 'dayHour') return 'grid';
  return 'text';
}

export function ReportFilters({ defs, values, onChange, testId, className, children }: ReportFiltersProps) {
  const { t } = useTranslation();

  function renderDef(def: ReportFilterDef): ReactNode {
    const label = t(def.labelKey);
    if (def.kind === 'dateRange') {
      const from = values.from ?? '';
      const to = values.to ?? '';
      return (
        <ReportFilterPill
          key={def.key}
          label={label}
          icon="calendar"
          testId={def.testId}
          valueLabel={from || to ? `${from || '…'} → ${to || '…'}` : null}
          onClear={() => {
            onChange('from', '');
            onChange('to', '');
          }}
        >
          {(close) => (
            <DateRangePopover
              def={def}
              from={from}
              to={to}
              onApply={(nextFrom, nextTo) => {
                onChange('from', nextFrom);
                onChange('to', nextTo);
                close();
              }}
            />
          )}
        </ReportFilterPill>
      );
    }
    if (def.kind === 'date') {
      const value = values[def.key] ?? '';
      return (
        <ReportFilterPill
          key={def.key}
          label={label}
          icon="calendar"
          testId={def.testId}
          valueLabel={value || null}
          onClear={() => onChange(def.key, '')}
        >
          {(close) => (
            <SingleDatePopover
              def={def}
              value={value}
              onApply={(next) => {
                onChange(def.key, next);
                close();
              }}
            />
          )}
        </ReportFilterPill>
      );
    }
    if (def.kind === 'dayHour') {
      const value = values[def.key] ?? '';
      const [low, high] = value.split('-');
      const valueLabel = value
        ? `${String(Number(low)).padStart(2, '0')}:00${high ? ` – ${String(Number(high)).padStart(2, '0')}:00` : ''}`
        : null;
      return (
        <ReportFilterPill
          key={def.key}
          label={label}
          icon="grid"
          testId={def.testId}
          valueLabel={valueLabel}
          onClear={() => onChange(def.key, '')}
        >
          {(close) => (
            <DayHourPopover
              def={def}
              value={value}
              onApply={(next) => {
                onChange(def.key, next);
                close();
              }}
            />
          )}
        </ReportFilterPill>
      );
    }
    if (def.kind === 'text') {
      const value = values[def.key] ?? '';
      return (
        <ReportFilterPill
          key={def.key}
          label={label}
          icon="text"
          testId={def.testId}
          valueLabel={value || null}
          onClear={() => onChange(def.key, '')}
        >
          {(close) => (
            <TextPopover
              def={def}
              value={value}
              onApply={(next) => {
                onChange(def.key, next);
                close();
              }}
            />
          )}
        </ReportFilterPill>
      );
    }
    const options = def.options ?? [];
    const selected = def.freeText
      ? decodeFilterList(values[def.key])
      : (values[def.key] ?? '').split(',').filter(Boolean);
    const valueLabel =
      selected.length === 0
        ? null
        : selected.length === 1
          ? (options.find((opt) => opt.value === selected[0])?.label ?? selected[0])
          : t('reports.filters.selectedCount', { count: selected.length });
    return (
      <ReportFilterPill
        key={def.key}
        label={label}
        icon={pillIcon(def)}
        testId={def.testId}
        valueLabel={valueLabel}
        onClear={() => onChange(def.key, '')}
      >
        {(close) => (
          <SelectPopover
            def={def}
            options={options}
            selected={selected}
            onApply={(next) => {
              onChange(def.key, def.freeText ? encodeFilterList(next) : next.join(','));
              close();
            }}
          />
        )}
      </ReportFilterPill>
    );
  }

  return (
    <div data-testid={testId} className={className ?? 'flex flex-wrap items-center gap-2'}>
      {defs.map(renderDef)}
      {children}
    </div>
  );
}

function DateRangePopover({
  def,
  from,
  to,
  onApply,
}: {
  def: ReportFilterDef;
  from: string;
  to: string;
  onApply: (from: string, to: string) => void;
}) {
  const { t } = useTranslation();
  const [customFrom, setCustomFrom] = useState(from);
  const [customTo, setCustomTo] = useState(to);
  const [customOpen, setCustomOpen] = useState(false);
  const errorId = useId();
  // R8 F8: real dates only and from <= to; otherwise Apply is disabled.
  const error = dateRangeError(customFrom, customTo);

  return (
    <div className="space-y-1">
      {DATE_PRESETS.map((preset) => (
        <button
          key={preset.key}
          type="button"
          data-testid={`${def.testId}-preset-${preset.key}`}
          onClick={() => {
            const range = preset.range(new Date());
            onApply(range.from, range.to);
          }}
          className={PRESET_CLASS}
        >
          {t(preset.labelKey)}
        </button>
      ))}
      <button
        type="button"
        data-testid={`${def.testId}-preset-custom`}
        aria-expanded={customOpen}
        onClick={() => setCustomOpen((value) => !value)}
        className={PRESET_CLASS}
      >
        {t('reports.filters.presetCustom')}
      </button>
      {customOpen && (
        <div className="space-y-2 pt-1">
          <input
            type="text"
            inputMode="numeric"
            placeholder="YYYY-MM-DD"
            aria-label={t('reports.filters.from')}
            data-testid={`${def.testId}-from`}
            value={customFrom}
            aria-invalid={error != null}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setCustomFrom(e.target.value)}
            className={POPOVER_INPUT_CLASS}
          />
          <input
            type="text"
            inputMode="numeric"
            placeholder="YYYY-MM-DD"
            aria-label={t('reports.filters.to')}
            data-testid={`${def.testId}-to`}
            value={customTo}
            aria-invalid={error != null}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setCustomTo(e.target.value)}
            className={POPOVER_INPUT_CLASS}
          />
          {error && (
            <p id={errorId} role="alert" data-testid={`${def.testId}-error`} className={ERROR_CLASS}>
              {t(dateErrorKey(error))}
            </p>
          )}
          <button
            type="button"
            data-testid={`${def.testId}-apply`}
            disabled={error != null}
            onClick={() => onApply(customFrom.trim(), customTo.trim())}
            className={APPLY_CLASS}
          >
            {t('reports.filters.apply')}
          </button>
        </div>
      )}
    </div>
  );
}

function SingleDatePopover({
  def,
  value,
  onApply,
}: {
  def: ReportFilterDef;
  value: string;
  onApply: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(value);
  const [customOpen, setCustomOpen] = useState(false);
  const presets = DATE_PRESETS.slice(0, 2);
  const errorId = useId();
  // R8 F8: a real date only; otherwise Apply is disabled.
  const error = dateError(custom);

  return (
    <div className="space-y-1">
      {presets.map((preset) => (
        <button
          key={preset.key}
          type="button"
          data-testid={`${def.testId}-preset-${preset.key}`}
          onClick={() => onApply(preset.range(new Date()).from)}
          className={PRESET_CLASS}
        >
          {t(preset.labelKey)}
        </button>
      ))}
      <button
        type="button"
        data-testid={`${def.testId}-preset-custom`}
        aria-expanded={customOpen}
        onClick={() => setCustomOpen((open) => !open)}
        className={PRESET_CLASS}
      >
        {t('reports.filters.presetCustom')}
      </button>
      {customOpen && (
        <div className="space-y-2 pt-1">
          <input
            type="text"
            inputMode="numeric"
            placeholder="YYYY-MM-DD"
            aria-label={t(def.labelKey)}
            data-testid={`${def.testId}-custom`}
            value={custom}
            aria-invalid={error != null}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setCustom(e.target.value)}
            className={POPOVER_INPUT_CLASS}
          />
          {error && (
            <p id={errorId} role="alert" data-testid={`${def.testId}-error`} className={ERROR_CLASS}>
              {t(dateErrorKey(error))}
            </p>
          )}
          <button
            type="button"
            data-testid={`${def.testId}-apply`}
            disabled={error != null}
            onClick={() => onApply(custom.trim())}
            className={APPLY_CLASS}
          >
            {t('reports.filters.apply')}
          </button>
        </div>
      )}
    </div>
  );
}

function DayHourPopover({
  def,
  value,
  onApply,
}: {
  def: ReportFilterDef;
  value: string;
  onApply: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [initialLow, initialHigh] = value.split('-');
  const [low, setLow] = useState(initialLow ?? '');
  const [high, setHigh] = useState(initialHigh ?? initialLow ?? '');

  function clampHour(raw: string): number | null {
    if (raw.trim() === '') return null;
    const parsed = Number(raw);
    if (Number.isNaN(parsed)) return null;
    return Math.min(23, Math.max(0, Math.trunc(parsed)));
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-[#374151]">{t('reports.filters.between')}</span>
        <input
          type="number"
          min={0}
          max={23}
          aria-label={t('reports.filters.from')}
          data-testid={`${def.testId}-from`}
          value={low}
          onChange={(e) => setLow(e.target.value)}
          className={POPOVER_INPUT_CLASS}
        />
        <span className="text-[13px] text-[#6B7280]">–</span>
        <input
          type="number"
          min={0}
          max={23}
          aria-label={t('reports.filters.to')}
          data-testid={`${def.testId}-to`}
          value={high}
          onChange={(e) => setHigh(e.target.value)}
          className={POPOVER_INPUT_CLASS}
        />
      </div>
      <button
        type="button"
        data-testid={`${def.testId}-apply`}
        onClick={() => {
          const lowHour = clampHour(low);
          const highHour = clampHour(high);
          if (lowHour == null && highHour == null) {
            onApply('');
          } else if (lowHour != null && highHour != null && lowHour !== highHour) {
            onApply(`${Math.min(lowHour, highHour)}-${Math.max(lowHour, highHour)}`);
          } else {
            onApply(String(lowHour ?? highHour));
          }
        }}
        className={APPLY_CLASS}
      >
        {t('reports.filters.apply')}
      </button>
    </div>
  );
}

function TextPopover({
  def,
  value,
  onApply,
}: {
  def: ReportFilterDef;
  value: string;
  onApply: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);

  return (
    <div className="space-y-2">
      <input
        type="text"
        aria-label={t(def.labelKey)}
        data-testid={`${def.testId}-input`}
        placeholder={t(def.placeholderKey ?? def.labelKey)}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          // Applying moves focus back to the pill; without this the same
          // key press would then activate the pill and reopen the popover.
          e.preventDefault();
          onApply(draft);
        }}
        className={POPOVER_INPUT_CLASS}
      />
      <button
        type="button"
        data-testid={`${def.testId}-apply`}
        onClick={() => onApply(draft)}
        className={APPLY_CLASS}
      >
        {t('reports.filters.apply')}
      </button>
    </div>
  );
}

function SelectPopover({
  def,
  options,
  selected,
  onApply,
}: {
  def: ReportFilterDef;
  options: ReportFilterOption[];
  selected: string[];
  onApply: (values: string[]) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<string[]>(selected);
  const visible = options.filter((opt) =>
    opt.label.toLowerCase().includes(search.trim().toLowerCase())
  );

  function toggle(value: string) {
    setDraft((current) =>
      current.includes(value) ? current.filter((item) => item !== value) : [...current, value]
    );
  }

  return (
    <div className="space-y-2">
      <input
        type="text"
        aria-label={t('reports.filters.search')}
        data-testid={`${def.testId}-search`}
        placeholder={t('reports.filters.search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className={POPOVER_INPUT_CLASS}
      />
      <div className="max-h-56 space-y-0.5 overflow-y-auto">
        {visible.map((opt) => (
          <label
            key={opt.value}
            className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[13px] text-[#374151] hover:bg-[#F3F4F6]"
          >
            <input
              type="checkbox"
              data-testid={`${def.testId}-option-${opt.value}`}
              checked={draft.includes(opt.value)}
              onChange={() => toggle(opt.value)}
              className="h-4 w-4 accent-[var(--omni-primary)]"
            />
            <span className="truncate">{opt.label}</span>
          </label>
        ))}
        {visible.length === 0 && (
          <p className="px-2 py-3 text-center text-[13px] text-[#6B7280]">{t('reports.noData')}</p>
        )}
      </div>
      <button
        type="button"
        data-testid={`${def.testId}-apply`}
        onClick={() => onApply(draft)}
        className={APPLY_CLASS}
      >
        {t('reports.filters.apply')}
      </button>
    </div>
  );
}
