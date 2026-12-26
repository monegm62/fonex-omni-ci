import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface ReportTabDef {
  key: string;
  labelKey: string;
}

interface ReportTabsProps {
  tabs: ReportTabDef[];
  value: string;
  onChange: (key: string) => void;
  testId: string;
  tabTestIdPrefix: string;
}

function tabDomId(tabsId: string, key: string): string {
  return `${tabsId}-tab-${key}`;
}

function panelDomId(tabsId: string): string {
  return `${tabsId}-panel`;
}

/**
 * Reference dashboard tab bar (work order R7 B2 + C4): same tab names
 * in the same order as the structure files, single line; when tabs
 * overflow, horizontal scroll with a chevron button at the right edge
 * (like [33]). Active tab: blue text + 2px underline.
 *
 * R8 F7: WAI-ARIA tabs — role="tablist"/"tab", aria-selected,
 * aria-controls pointing at the ReportTabPanel, and a roving tabindex
 * moved with ArrowLeft/ArrowRight (mirrored in RTL), Home and End.
 * Arrow keys move focus only; Enter/Space activates the focused tab, so
 * walking the bar does not fire one report request per tab.
 */
export function ReportTabs({ tabs, value, onChange, testId, tabTestIdPrefix }: ReportTabsProps) {
  const { t, i18n } = useTranslation();
  const rtl = i18n.dir() === 'rtl';
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [atEnd, setAtEnd] = useState(false);
  // Roving tabindex: the tab that currently holds tabIndex 0.
  const [focusKey, setFocusKey] = useState(value);
  const [lastValue, setLastValue] = useState(value);
  if (lastValue !== value) {
    setLastValue(value);
    setFocusKey(value);
  }

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setOverflowing(el.scrollWidth > el.clientWidth + 1);
    // scrollLeft is negative in RTL.
    setAtEnd(Math.abs(el.scrollLeft) + el.clientWidth >= el.scrollWidth - 1);
  }, []);

  // Tab label widths change with the language, so re-measure when the
  // rendered labels change as well as on resize (R8 F9).
  const labels = tabs.map((tab) => t(tab.labelKey)).join('\n');
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure, labels]);

  function scrollForward() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(160, el.clientWidth / 2);
    el.scrollBy({ left: rtl ? -distance : distance, behavior: 'smooth' });
  }

  function focusTab(key: string) {
    setFocusKey(key);
    document.getElementById(tabDomId(testId, key))?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
    let next: number | null = null;
    if (event.key === forward) next = index === last ? 0 : index + 1;
    else if (event.key === backward) next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    focusTab(tabs[next].key);
  }

  const rovingKey = tabs.some((tab) => tab.key === focusKey) ? focusKey : value;

  return (
    <div className="relative border-b border-[#E5E7EB]">
      <div
        ref={scrollRef}
        role="tablist"
        data-testid={testId}
        onScroll={measure}
        className="flex items-center gap-5 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.key}
            id={tabDomId(testId, tab.key)}
            type="button"
            role="tab"
            aria-selected={value === tab.key}
            aria-controls={panelDomId(testId)}
            tabIndex={rovingKey === tab.key ? 0 : -1}
            data-testid={`${tabTestIdPrefix}-${tab.key}`}
            onClick={() => onChange(tab.key)}
            onFocus={() => setFocusKey(tab.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`whitespace-nowrap pb-2 -mb-[9px] text-[13px] font-medium border-b-2 transition-colors cursor-pointer ${
              value === tab.key
                ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
                : 'border-transparent text-[#4B5563] hover:text-[#1A1D24]'
            }`}
          >
            {t(tab.labelKey)}
          </button>
        ))}
      </div>
      {overflowing && !atEnd && (
        <button
          type="button"
          aria-label={t('reports.moreTabs')}
          data-testid={`${testId}-scroll-chevron`}
          onClick={scrollForward}
          className="absolute end-0 top-0 flex h-full w-8 items-center justify-center bg-gradient-to-l from-white via-white/90 to-transparent text-[#4B5563] hover:text-[#1A1D24] cursor-pointer rtl:bg-gradient-to-r"
        >
          <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

interface ReportTabPanelProps {
  /** The `testId` of the ReportTabs bar this panel belongs to. */
  tabsId: string;
  /** Key of the selected tab, which labels the panel. */
  activeKey: string;
  className?: string;
  children: ReactNode;
}

/** The tab panel of a ReportTabs bar (R8 F7): the content of the selected tab. */
export function ReportTabPanel({ tabsId, activeKey, className, children }: ReportTabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={panelDomId(tabsId)}
      aria-labelledby={tabDomId(tabsId, activeKey)}
      data-testid={panelDomId(tabsId)}
      className={className}
    >
      {children}
    </div>
  );
}
