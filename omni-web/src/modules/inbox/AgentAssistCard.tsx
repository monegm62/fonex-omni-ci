import { BookOpen, CornerDownLeft, Globe, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { AssistSuggestion } from '@/app/aiApi';
import type { AssistNotice } from '@/modules/inbox/useAgentAssist';

const NOTICE_KEYS = {
  no_source: 'inbox.assist.noSourceFound',
  unavailable: 'inbox.assist.unavailable',
  error: 'agenticAi.common.loadFailed',
} as const;
const BADGE_KEYS = { none: 'inbox.assist.noSource', partial: 'inbox.assist.partialSource' } as const;

export interface AgentAssistCardProps {
  suggestion: AssistSuggestion | null;
  loading: boolean;
  notice: AssistNotice | null;
  feedback: 'up' | 'down' | null;
  onInsert: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  onFeedback: (value: 'up' | 'down') => void;
  canWebSearch?: boolean;
  onWebSearch?: () => void;
}

/**
 * Agent Assist (Phase 7 add-on, wayfinder #26): one suggested reply above the composer, with
 * its Knowledge Base sources, thumbs and Insert. Never inserted or sent on its own.
 */
export function AgentAssistCard({
  suggestion,
  loading,
  notice,
  feedback,
  onInsert,
  onRetry,
  onDismiss,
  onFeedback,
  canWebSearch = false,
  onWebSearch,
}: AgentAssistCardProps) {
  const { t } = useTranslation();

  if (!suggestion && !loading && !notice) return null;

  const thumb = (value: 'up' | 'down') => {
    const pressed = feedback === value;
    const Icon = value === 'up' ? ThumbsUp : ThumbsDown;
    return (
      <button
        type="button"
        data-testid={`assist-feedback-${value}`}
        aria-pressed={pressed}
        aria-label={t(value === 'up' ? 'inbox.assist.helpful' : 'inbox.assist.notHelpful')}
        title={t(value === 'up' ? 'inbox.assist.helpful' : 'inbox.assist.notHelpful')}
        className={clsx(
          'h-7 w-7 rounded-md inline-flex items-center justify-center cursor-pointer transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]',
          pressed
            ? 'bg-[var(--omni-primary)]/10 text-[var(--omni-primary)]'
            : 'text-[var(--omni-text-secondary)] hover:bg-gray-100'
        )}
        onClick={() => onFeedback(value)}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    );
  };

  return (
    <section
      data-testid="assist-card"
      aria-label={t('inbox.assist.title')}
      aria-live="polite"
      aria-busy={loading}
      className="mx-3 mt-3 rounded-lg border border-[var(--omni-primary)]/25 bg-[var(--omni-primary)]/5 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--omni-primary)]">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          {t('inbox.assist.title')}
        </span>
        <button
          type="button"
          data-testid="assist-dismiss"
          aria-label={t('inbox.assist.dismiss')}
          title={t('inbox.assist.dismiss')}
          className="h-7 w-7 rounded-md inline-flex items-center justify-center text-[var(--omni-text-secondary)] hover:bg-white cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
          onClick={onDismiss}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {loading && !suggestion ? (
        <div data-testid="assist-loading" className="mt-2 space-y-1.5" role="status">
          <p className="text-xs text-[var(--omni-text-secondary)]">{t('inbox.assist.loading')}</p>
          <div className="h-2.5 w-11/12 rounded bg-[var(--omni-primary)]/15 animate-pulse motion-reduce:animate-none" />
          <div className="h-2.5 w-3/5 rounded bg-[var(--omni-primary)]/15 animate-pulse motion-reduce:animate-none" />
        </div>
      ) : null}

      {notice && !suggestion && !loading ? (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <p data-testid="assist-notice" className="text-xs text-[var(--omni-text-secondary)]">
            {t(NOTICE_KEYS[notice])}
          </p>
          {notice === 'error' ? (
            <button
              type="button"
              data-testid="assist-retry"
              className="h-7 px-3 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-semibold text-[var(--omni-primary)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
              onClick={onRetry}
            >
              {t('agenticAi.common.retry')}
            </button>
          ) : null}
          {notice === 'no_source' && canWebSearch && onWebSearch ? (
            <button
              type="button"
              data-testid="assist-web-search-btn"
              className="h-7 px-3 rounded-lg border border-sky-300 bg-white hover:bg-sky-50 text-xs font-semibold text-sky-800 inline-flex items-center gap-1.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
              onClick={onWebSearch}
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('inbox.assist.webSearch.action')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {suggestion ? (
        <>
          <p
            data-testid="assist-text"
            dir="auto"
            className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-[var(--omni-text-primary)]"
          >
            {suggestion.text}
          </p>
          {suggestion.coverage !== 'full' ? (
            <p
              data-testid="assist-badge"
              className="mt-2 w-fit rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
            >
              {t(BADGE_KEYS[suggestion.coverage])}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {suggestion.sources.map((source) => (
                <span
                  key={source.id}
                  data-testid={`assist-source-${source.id}`}
                  title={source.name}
                  className="inline-flex max-w-[14rem] items-center gap-1 rounded-md border border-[var(--omni-border)] bg-white px-2 py-0.5 text-[11px] font-medium text-[var(--omni-text-primary)]"
                >
                  <BookOpen className="h-3 w-3 shrink-0 text-[var(--omni-primary)]" aria-hidden="true" />
                  <span className="truncate">{source.name}</span>
                </span>
              ))}
            </div>
            <div className="flex items-center gap-1">
              {thumb('up')}
              {thumb('down')}
              <button
                type="button"
                data-testid="assist-insert"
                className="ms-1 h-7 px-3 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--omni-primary)]"
                onClick={onInsert}
              >
                <CornerDownLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                <span>{t('inbox.assist.insert')}</span>
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
