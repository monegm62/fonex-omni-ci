import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Calendar, ChevronDown, LayoutGrid, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDismissable } from './useDismissable';

export type ReportFilterPillIcon = 'calendar' | 'grid' | 'text' | 'none';

interface ReportFilterPillProps {
  /** Reference filter name shown when nothing is selected. */
  label: string;
  /** Selected value label; null/undefined shows the filter name. */
  valueLabel?: string | null;
  icon?: ReportFilterPillIcon;
  testId?: string;
  onClear?: () => void;
  /** Popover content; receives a close callback for Apply buttons. */
  children: (close: () => void) => ReactNode;
}

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), button:not([disabled])';

/**
 * Reference filter pill (work order R7 C1): white pill, 1px #D1D5DB
 * border, 6px radius, 36px height, 13px #374151 text, left icon
 * (calendar for Date, grid for Day Hour, "T" for text filters),
 * chevron-down on the right. Click opens a 280px white popover with
 * shadow and 8px radius. A selected pill shows its value (or
 * "N selected") and an "x" that clears it.
 *
 * R8 F7: outside click and Escape close it through the shared
 * useDismissable hook (Escape closes only this popover and returns
 * focus to the pill); the pill's accessible name includes its value.
 */
export function ReportFilterPill({
  label,
  valueLabel,
  icon = 'none',
  testId,
  onClear,
  children,
}: ReportFilterPillProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const popoverId = useId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { containerRef, triggerRef } = useDismissable<HTMLSpanElement, HTMLButtonElement>(
    open,
    () => setOpen(false)
  );

  // Move focus into the popover when it opens (keyboard users land on
  // its first control instead of tabbing through the rest of the bar).
  useEffect(() => {
    if (!open) return;
    popoverRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, [open]);

  const selected = valueLabel != null && valueLabel !== '';
  const accessibleName = selected
    ? t('reports.filters.pillWithValue', { label, value: valueLabel })
    : label;

  function close(): void {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <span ref={containerRef} className="relative inline-flex">
      <span
        className={`inline-flex h-9 items-center gap-2 rounded-[6px] border bg-white px-3 text-[13px] text-[#374151] ${
          selected ? 'border-[#9CA3AF] font-medium' : 'border-[#D1D5DB]'
        }`}
      >
        <button
          ref={triggerRef}
          type="button"
          data-testid={testId}
          aria-label={accessibleName}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex cursor-pointer items-center gap-2"
        >
          {icon === 'calendar' && <Calendar className="h-3.5 w-3.5 text-[#6B7280]" aria-hidden="true" />}
          {icon === 'grid' && <LayoutGrid className="h-3.5 w-3.5 text-[#6B7280]" aria-hidden="true" />}
          {icon === 'text' && (
            <span aria-hidden className="text-[13px] font-semibold leading-none text-[#6B7280]">
              T
            </span>
          )}
          <span className="whitespace-nowrap">{selected ? valueLabel : label}</span>
          <ChevronDown className="h-3.5 w-3.5 text-[#6B7280]" aria-hidden="true" />
        </button>
        {selected && onClear && (
          <button
            type="button"
            data-testid={testId ? `${testId}-clear` : undefined}
            aria-label={t('reports.filters.clearFilter', { label })}
            onClick={onClear}
            className="cursor-pointer text-[#6B7280] hover:text-[#1A1D24]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </span>
      {open && (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={label}
          data-testid={testId ? `${testId}-popover` : undefined}
          className="absolute start-0 top-[calc(100%+6px)] z-50 w-[280px] rounded-[8px] border border-[#E5E7EB] bg-white p-3 shadow-lg"
        >
          {children(close)}
        </div>
      )}
    </span>
  );
}
