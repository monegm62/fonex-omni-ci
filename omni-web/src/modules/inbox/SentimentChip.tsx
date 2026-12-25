import { useEffect, useRef, useState } from 'react';
import { Frown, Meh, Smile } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { ConversationSentiment, SentimentOverrideValue } from '@/app/api';

export interface SentimentChipProps {
  sentiment?: ConversationSentiment | null;
  interactive?: boolean;
  compact?: boolean;
  canEdit?: boolean;
  onCorrect?: (value: SentimentOverrideValue) => Promise<void> | void;
}

const META: Record<
  SentimentOverrideValue,
  { Icon: typeof Smile; className: string; labelKey: string }
> = {
  positive: {
    Icon: Smile,
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    labelKey: 'inbox.sentiment.positive',
  },
  neutral: {
    Icon: Meh,
    className: 'bg-slate-100 text-slate-700 border-slate-200',
    labelKey: 'inbox.sentiment.neutral',
  },
  negative: {
    Icon: Frown,
    className: 'bg-rose-50 text-rose-700 border-rose-200',
    labelKey: 'inbox.sentiment.negative',
  },
};

const VALUES: SentimentOverrideValue[] = ['negative', 'neutral', 'positive'];

export function SentimentChip({
  sentiment,
  interactive = false,
  compact = false,
  canEdit = false,
  onCorrect,
}: SentimentChipProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    function onClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  if (!sentiment || sentiment.value === 'unknown') return null;

  const value = sentiment.value as SentimentOverrideValue;
  const meta = META[value];
  if (!meta) return null;
  const { Icon } = meta;

  const chipClasses = clsx(
    'inline-flex items-center gap-1 rounded-full border font-medium whitespace-nowrap',
    compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]',
    meta.className
  );

  if (!interactive) {
    return (
      <span data-testid="sentiment-chip" className={chipClasses}>
        <Icon className={compact ? 'h-2.5 w-2.5 shrink-0' : 'h-3 w-3 shrink-0'} aria-hidden="true" />
        <span>{t(meta.labelKey)}</span>
      </span>
    );
  }

  async function handleSelect(next: SentimentOverrideValue) {
    if (!onCorrect || saving) return;
    setSaving(true);
    try {
      await onCorrect(next);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div ref={rootRef} className="relative inline-block shrink-0">
      <button
        type="button"
        data-testid="sentiment-chip"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={clsx(chipClasses, 'cursor-pointer hover:brightness-95 focus:outline-none focus:ring-2 focus:ring-[var(--omni-primary)]/30')}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon className={compact ? 'h-2.5 w-2.5 shrink-0' : 'h-3 w-3 shrink-0'} aria-hidden="true" />
        <span>{t(meta.labelKey)}</span>
      </button>

      {open && (
        <div
          role="dialog"
          data-testid="sentiment-popover"
          aria-label={t('inbox.sentiment.title')}
          className="absolute start-0 mt-1.5 w-72 max-w-[85vw] rounded-xl border border-[var(--omni-border)] bg-white p-3 shadow-lg z-50 text-start"
        >
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-xs font-semibold text-[var(--omni-text-primary)] whitespace-nowrap">
              {t('inbox.sentiment.title')}
            </span>
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-gray-100 text-[var(--omni-text-secondary)] whitespace-nowrap shrink-0">
              {sentiment.source === 'human'
                ? t('inbox.sentiment.sourceHuman')
                : t('inbox.sentiment.sourceAi')}
            </span>
          </div>

          <div className="mb-2.5">
            <p className="text-[11px] font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.sentiment.evidence')}
            </p>
            {sentiment.evidence.length > 0 ? (
              <ul className="space-y-1">
                {sentiment.evidence.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-lg bg-[#F8FAFC] border border-[var(--omni-border)] px-2.5 py-1.5 text-xs text-[var(--omni-text-primary)] break-words"
                  >
                    {item.content}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[var(--omni-text-muted)]">
                {t('inbox.sentiment.noEvidence')}
              </p>
            )}
          </div>

          {canEdit && onCorrect && (
            <div className="pt-2 border-t border-[var(--omni-border)]">
              <p className="text-[11px] font-medium text-[var(--omni-text-secondary)] mb-1.5">
                {t('inbox.sentiment.correct')}
              </p>
              <div className="flex items-center gap-1.5 flex-wrap">
                {VALUES.map((option) => {
                  const OptionIcon = META[option].Icon;
                  const active = value === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      disabled={saving}
                      data-testid={`sentiment-override-${option}`}
                      className={clsx(
                        'inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50',
                        active
                          ? META[option].className
                          : 'bg-white border-[var(--omni-border)] text-[var(--omni-text-secondary)] hover:bg-gray-50'
                      )}
                      onClick={() => void handleSelect(option)}
                    >
                      <OptionIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t(META[option].labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
