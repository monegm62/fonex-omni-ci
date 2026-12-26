import { useId, useMemo, useState, type ReactNode } from 'react';
import { Plus, Search, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { OmniBadge } from '@/design-system/OmniBadge';
import { useDismissable } from '@/modules/reports/components/useDismissable';
import { FIELD_CLASS, FieldError, InfoTip } from './AgenticAiParts';

/** The secondary "+ Add" button of a capability block (same look as OmniButton secondary). */
export const ADD_BUTTON_CLASS =
  'omni-btn inline-flex items-center justify-center gap-2 px-3 cursor-pointer bg-white text-[var(--omni-primary)] border border-[#D0D5DD] hover:bg-[#F9FAFB] disabled:opacity-50 disabled:cursor-not-allowed';

export interface PickerOption {
  id: number;
  label: string;
  inactive?: boolean;
  /** Shown instead of a checkable box (e.g. the agent would create a loop). */
  disabledReason?: string;
}

export interface ItemPickerProps {
  /** Accessible name of the "+ Add" button and of the popover, e.g. "Add skills". */
  title: string;
  searchPlaceholder: string;
  emptyText: string;
  options: PickerOption[];
  selected: number[];
  onChange: (next: number[]) => void;
  testId?: string;
}

/** "+ Add" popover with a search box and a checkbox per option (multi-select). */
export function ItemPicker({
  title,
  searchPlaceholder,
  emptyText,
  options,
  selected,
  onChange,
  testId,
}: ItemPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const panelId = useId();
  const searchId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(open, () =>
    setOpen(false)
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  }, [options, query]);

  function toggle(id: number): void {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  }

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={title}
        data-testid={testId}
        className={ADD_BUTTON_CLASS}
        onClick={() => {
          setQuery('');
          setOpen((value) => !value);
        }}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        <span>{t('common.add')}</span>
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={title}
          data-testid={testId ? `${testId}-panel` : undefined}
          className="absolute end-0 top-[calc(100%+6px)] z-40 w-72 rounded-[10px] border border-[var(--omni-border)] bg-white p-3 shadow-lg"
        >
          <label htmlFor={searchId} className="sr-only">
            {searchPlaceholder}
          </label>
          <div className="relative mb-2">
            <Search
              className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
              aria-hidden="true"
            />
            {/* The popover opens on request, so focusing its search box is expected. */}
            <input
              id={searchId}
              type="search"
              autoFocus
              value={query}
              placeholder={searchPlaceholder}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // The picker sits inside the agent form: Enter filters, it never saves the form.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
              }}
              className={`${FIELD_CLASS} h-10 ps-9 border-[var(--omni-border-input)]`}
              data-testid={testId ? `${testId}-search` : undefined}
            />
          </div>
          {visible.length === 0 ? (
            <p className="px-1 py-3 text-sm text-[var(--omni-text-secondary)]">{emptyText}</p>
          ) : (
            <ul className="max-h-60 overflow-y-auto">
              {visible.map((option) => {
                const checkboxId = `${panelId}-${option.id}`;
                const reasonId = `${checkboxId}-reason`;
                const disabled = Boolean(option.disabledReason);
                return (
                  <li key={option.id}>
                    <label
                      htmlFor={checkboxId}
                      className={clsx(
                        'flex min-h-11 items-center gap-3 rounded-md px-2 text-sm',
                        disabled
                          ? 'text-[var(--omni-text-secondary)] cursor-not-allowed'
                          : 'text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer'
                      )}
                    >
                      <input
                        id={checkboxId}
                        type="checkbox"
                        checked={selected.includes(option.id)}
                        disabled={disabled}
                        aria-describedby={disabled ? reasonId : undefined}
                        onChange={() => toggle(option.id)}
                        data-testid={testId ? `${testId}-option-${option.id}` : undefined}
                        className="h-4 w-4 accent-[var(--omni-primary)] cursor-pointer disabled:cursor-not-allowed"
                      />
                      <span className="min-w-0 flex-1 truncate" dir="auto">
                        {option.label}
                      </span>
                      {option.inactive && <OmniBadge tone="neutral">{t('common.inactive')}</OmniBadge>}
                      {disabled && (
                        <span id={reasonId} className="shrink-0 text-[11.5px] text-[#B54708]">
                          {option.disabledReason}
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export interface CapabilityChip {
  id: number;
  label: string;
}

export interface CapabilitySectionProps {
  title: string;
  info: string;
  /** Shows a count badge next to the title (Sources, Tools). */
  count?: number;
  /** Extra badge after the title (e.g. "Coming soon"). */
  badge?: ReactNode;
  action: ReactNode;
  emptyText: string;
  chips: CapabilityChip[];
  onRemove?: (id: number) => void;
  /** Field-level error (e.g. a refused sub-agent), shown in the section and linked to it. */
  error?: string;
  errorId?: string;
  testId?: string;
  children?: ReactNode;
}

/** One block of the Capabilities card: title + (i) + "+ Add", chips or an empty line. */
export function CapabilitySection({
  title,
  info,
  count,
  badge,
  action,
  emptyText,
  chips,
  onRemove,
  error,
  errorId,
  testId,
  children,
}: CapabilitySectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const fallbackErrorId = useId();
  const errorElementId = errorId ?? fallbackErrorId;
  return (
    <section
      aria-labelledby={headingId}
      aria-describedby={error ? errorElementId : undefined}
      data-testid={testId}
      className="py-5 first:pt-0 last:pb-0 border-b last:border-b-0 border-[var(--omni-border)]"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-[var(--omni-text-primary)]">
            {title}
          </h3>
          {count !== undefined && <OmniBadge tone="neutral">{count}</OmniBadge>}
          {badge}
          <InfoTip text={info} />
        </div>
        {action}
      </div>
      {chips.length === 0 ? (
        <p className="rounded-[8px] border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2.5 text-[13px] text-[var(--omni-text-secondary)]">
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {chips.map((chip) => (
            <li
              key={chip.id}
              className="inline-flex max-w-full items-center gap-1 rounded-[8px] border border-[var(--omni-border-input)] bg-white ps-3 pe-1 text-[13px] text-[var(--omni-text-primary)]"
            >
              <span className="truncate py-1.5" dir="auto">
                {chip.label}
              </span>
              {onRemove && (
                <button
                  type="button"
                  aria-label={t('agenticAi.common.removeItem', { name: chip.label })}
                  onClick={() => onRemove(chip.id)}
                  className="h-8 w-8 inline-flex items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-danger-dark)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <FieldError id={errorElementId} message={error} testId={testId ? `${testId}-error` : undefined} />
      {children}
    </section>
  );
}
