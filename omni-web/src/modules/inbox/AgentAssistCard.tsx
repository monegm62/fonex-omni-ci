import { Link } from 'react-router';
import { BookOpen, CornerDownLeft, Globe, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { AssistSuggestion } from '@/app/aiApi';
import type { AssistNotice } from '@/modules/inbox/useAgentAssist';

/** C4: every server reason maps to its own distinct localized explanation. */
export const ASSIST_REASON_KEYS: Record<string, string> = {
  no_source: 'inbox.assist.noSourceFound',
  no_kb_source: 'inbox.assist.noSourceFound',
  no_kb_sources: 'inbox.assist.reasons.no_kb_sources',
  no_agent_desktop_sources: 'inbox.assist.reasons.no_agent_desktop_sources',
  transcript_pending: 'inbox.assist.reasons.transcript_pending',
  cost_cap: 'inbox.assist.reasons.cost_cap',
  failed_twice: 'inbox.assist.reasons.failed_twice',
  no_provider: 'inbox.assist.reasons.no_provider',
  provider_error: 'inbox.assist.reasons.provider_error',
  busy: 'inbox.assist.reasons.busy',
  price_mismatch: 'inbox.assist.reasons.price_mismatch',
  empty: 'inbox.assist.reasons.empty',
  expired: 'inbox.assist.reasons.expired',
  not_assignee: 'inbox.assist.reasons.not_assignee',
  not_open: 'inbox.assist.reasons.not_open',
  agent_replied: 'inbox.assist.reasons.agent_replied',
  no_customer_message: 'inbox.assist.reasons.no_customer_message',
  no_new_customer_message: 'inbox.assist.reasons.no_new_customer_message',
  unavailable: 'inbox.assist.unavailable',
  error: 'agenticAi.common.loadFailed',
};
const RETRYABLE_NOTICES = new Set(['error', 'provider_error', 'no_provider', 'busy']);
const NO_SOURCE_NOTICES = new Set(['no_source', 'no_kb_source', 'no_kb_sources', 'no_agent_desktop_sources']);
const BADGE_KEYS = { none: 'inbox.assist.noSource', partial: 'inbox.assist.partialSource' } as const;

export interface AgentAssistCardProps {
  suggestion: AssistSuggestion | null;
  loading: boolean;
  notice: AssistNotice | null;
  noticeSourceId?: number | null;
  noticeQuiet?: boolean;
  isAdmin?: boolean;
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
  noticeSourceId = null,
  noticeQuiet = false,
  isAdmin = false,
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

  const noticeText = notice ? t(ASSIST_REASON_KEYS[notice] ?? 'inbox.assist.unavailable') : '';
  const showWebBtn = Boolean(notice && NO_SOURCE_NOTICES.has(notice) && canWebSearch && onWebSearch);
  const adminLinkTo =
    isAdmin && notice === 'no_kb_sources'
      ? '/agentic-ai/knowledge-base'
      : isAdmin && notice === 'no_agent_desktop_sources'
        ? noticeSourceId
          ? `/agentic-ai/knowledge-base/${noticeSourceId}`
          : '/agentic-ai/knowledge-base'
        : null;
  const adminLinkLabel =
    notice === 'no_kb_sources'
      ? t('inbox.assist.openKnowledgeBase')
      : t('inbox.assist.openSource');

  // C4: quiet one-line notice for automatic no-source / transcribing (never covers composer).
  if (notice && noticeQuiet && !suggestion && !loading) {
    return (
      <div
        data-testid="assist-quiet-notice"
        aria-live="polite"
        className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--omni-border)] bg-[var(--omni-surface)] px-2.5 py-1 text-xs text-[var(--omni-text-secondary)]"
      >
        <span data-testid="assist-notice" className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3 w-3 text-[var(--omni-primary)]" aria-hidden="true" />
          <span>{noticeText}</span>
          {adminLinkTo && (
            <Link
              to={adminLinkTo}
              data-testid="assist-admin-link"
              className="font-semibold text-[var(--omni-primary)] underline"
            >
              {adminLinkLabel}
            </Link>
          )}
        </span>
        <div className="flex items-center gap-1.5">
          {showWebBtn && (
            <button
              type="button"
              data-testid="assist-web-search-btn"
              className="h-6 px-2 rounded border border-sky-300 bg-white hover:bg-sky-50 text-[11px] font-semibold text-sky-800 inline-flex items-center gap-1 cursor-pointer"
              onClick={onWebSearch}
            >
              <Globe className="h-3 w-3" aria-hidden="true" />
              <span>{t('inbox.assist.webSearch.action')}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="assist-dismiss"
            aria-label={t('inbox.assist.dismiss')}
            className="h-6 w-6 rounded inline-flex items-center justify-center hover:bg-gray-100 cursor-pointer"
            onClick={onDismiss}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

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
            {noticeText}
            {adminLinkTo ? (
              <>
                {' '}
                <Link
                  to={adminLinkTo}
                  data-testid="assist-admin-link"
                  className="font-semibold text-[var(--omni-primary)] underline"
                >
                  {adminLinkLabel}
                </Link>
              </>
            ) : null}
          </p>
          {RETRYABLE_NOTICES.has(notice) ? (
            <button
              type="button"
              data-testid="assist-retry"
              className="h-7 px-3 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-semibold text-[var(--omni-primary)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
              onClick={onRetry}
            >
              {t('agenticAi.common.retry')}
            </button>
          ) : null}
          {showWebBtn ? (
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
