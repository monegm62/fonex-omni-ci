import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useDismissable } from '@/modules/reports/components/useDismissable';
import { useInboxStore } from '@/stores/inbox.store';

const MAX_VISIBLE = 8;

export interface InboxLabelsBarProps {
  onSelectLabel: (slug: string) => void;
}

export function InboxLabelsBar({ onSelectLabel }: InboxLabelsBarProps) {
  const { t } = useTranslation();
  const labels = useInboxStore((s) => s.labels);
  const selectedLabel = useInboxStore((s) => s.selectedLabel);

  const [othersOpen, setOthersOpen] = useState(false);
  const { containerRef, triggerRef } = useDismissable(othersOpen, () => setOthersOpen(false));

  const visibleLabels = labels.slice(0, MAX_VISIBLE);
  const overflowLabels = labels.slice(MAX_VISIBLE);

  function pickOverflow(slug: string): void {
    setOthersOpen(false);
    onSelectLabel(slug);
  }

  return (
    <div
      data-testid="inbox-labels-bar"
      className="h-11 bg-white border-b border-[var(--omni-border)] px-4 flex items-center gap-1.5 shrink-0 relative"
    >
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 py-1 flex-1">
        <button
          type="button"
          data-testid="label-filter-all"
          className={clsx(
            'px-3 py-1 rounded-md text-xs font-semibold transition-colors shrink-0 cursor-pointer border',
            selectedLabel === 'all'
              ? 'bg-[var(--omni-primary)] text-white border-[var(--omni-primary)]'
              : 'bg-white text-[var(--omni-text-secondary)] border-[var(--omni-border)] hover:bg-gray-50'
          )}
          onClick={() => onSelectLabel('all')}
        >
          {t('inbox.allLabelsChip')}
        </button>

        {visibleLabels.map((lbl) => (
          <button
            key={lbl.slug}
            type="button"
            data-testid={`label-filter-${lbl.slug}`}
            className={clsx(
              'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors shrink-0 cursor-pointer border',
              selectedLabel === lbl.slug
                ? 'bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] border-[var(--omni-primary)]/50 font-semibold'
                : 'bg-white text-[var(--omni-text-secondary)] border-[var(--omni-border)] hover:bg-gray-50'
            )}
            onClick={() => onSelectLabel(lbl.slug)}
          >
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: lbl.color || '#1B2559' }}
            />
            <span>{lbl.title}</span>
          </button>
        ))}
      </div>

      {/* Others +N overflow pill */}
      {overflowLabels.length > 0 && (
        <div ref={containerRef} className="relative shrink-0">
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={othersOpen}
            data-testid="label-filter-others"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border border-[var(--omni-border)] bg-white text-[var(--omni-text-secondary)] hover:bg-gray-50 cursor-pointer"
            onClick={() => setOthersOpen((v) => !v)}
          >
            <span>{t('inbox.otherLabels')}</span>
            <span className="px-1.5 py-0.2 rounded-full bg-[var(--omni-primary)] text-white text-[10px] font-bold">
              +{overflowLabels.length}
            </span>
          </button>

          {othersOpen && (
            <div
              data-testid="label-others-popover"
              className="absolute top-[calc(100%+6px)] end-0 w-52 rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-1.5 z-40 space-y-0.5"
            >
              {overflowLabels.map((lbl) => (
                <button
                  key={lbl.slug}
                  type="button"
                  className="w-full text-start px-2.5 py-1.5 rounded hover:bg-gray-50 text-xs flex items-center gap-2 cursor-pointer"
                  onClick={() => pickOverflow(lbl.slug)}
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: lbl.color || '#1B2559' }}
                  />
                  <span className="truncate">{lbl.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
