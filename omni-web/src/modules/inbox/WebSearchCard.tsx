import { useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Globe, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WebSearchResult } from '@/app/aiApi';

export type WebSearchNotice = 'no_source' | 'cost_cap' | 'unavailable' | 'error';

const NOTICE_KEYS: Record<WebSearchNotice, string> = {
  no_source: 'inbox.assist.webSearch.noSource',
  cost_cap: 'inbox.assist.webSearch.costCap',
  unavailable: 'inbox.assist.unavailable',
  error: 'agenticAi.common.loadFailed',
};

export interface WebSearchCardProps {
  open: boolean;
  query: string;
  preparing: boolean;
  searching: boolean;
  result: WebSearchResult | null;
  notice: WebSearchNotice | null;
  onQueryChange: (value: string) => void;
  onSubmit: () => void;
  onDismiss: () => void;
}

/**
 * Q2: separate card for public web search results ("From the web, not from your Knowledge Base").
 * Plain text only, external links with rel="noopener noreferrer", Copy allowed, NO Insert button.
 */
export function WebSearchCard({
  open,
  query,
  preparing,
  searching,
  result,
  notice,
  onQueryChange,
  onSubmit,
  onDismiss,
}: WebSearchCardProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  if (!open && !result && !notice && !searching && !preparing) return null;

  function handleCopy(): void {
    if (!result?.answer) return;
    void navigator.clipboard?.writeText(result.answer).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <section
      data-testid="web-search-card"
      aria-label={t('inbox.assist.webSearch.title')}
      aria-live="polite"
      aria-busy={preparing || searching}
      className="mx-3 mt-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-900 min-w-0">
          <Globe className="h-3.5 w-3.5 shrink-0 text-sky-700" aria-hidden="true" />
          <span className="truncate">
            {result ? t('inbox.assist.webSearch.resultTitle') : t('inbox.assist.webSearch.title')}
          </span>
        </span>
        <button
          type="button"
          data-testid="web-search-dismiss"
          aria-label={t('inbox.assist.dismiss')}
          className="h-7 w-7 rounded-md inline-flex items-center justify-center text-[var(--omni-text-secondary)] hover:bg-white cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
          onClick={onDismiss}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {preparing ? (
        <p data-testid="web-search-preparing" className="mt-1.5 text-xs text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : null}

      {!preparing && !result && open ? (
        <form
          className="mt-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <label htmlFor="web-search-query-input" className="sr-only">
            {t('inbox.assist.webSearch.queryLabel')}
          </label>
          <input
            id="web-search-query-input"
            data-testid="web-search-query-input"
            type="text"
            dir="auto"
            maxLength={300}
            value={query}
            disabled={searching}
            placeholder={t('inbox.assist.webSearch.queryPlaceholder')}
            className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => onQueryChange(e.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="h-7 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium text-[var(--omni-text-secondary)] hover:bg-gray-50 cursor-pointer"
              onClick={onDismiss}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              data-testid="web-search-submit-btn"
              disabled={searching || !query.trim()}
              className="h-7 px-3 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
            >
              {searching ? t('inbox.assist.webSearch.searching') : t('inbox.assist.webSearch.action')}
            </button>
          </div>
        </form>
      ) : null}

      {notice && !result && !searching ? (
        <p data-testid="web-search-notice" className="mt-1.5 text-xs text-[var(--omni-text-secondary)]">
          {t(NOTICE_KEYS[notice])}
        </p>
      ) : null}

      {result ? (
        <div className="mt-2 space-y-2">
          {result.contains_price ? (
            <p
              data-testid="web-search-price-warning"
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
            >
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t('inbox.assist.webSearch.notCompanyPrice')}</span>
            </p>
          ) : null}

          <p
            data-testid="web-search-answer"
            dir="auto"
            className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--omni-text-primary)]"
          >
            {result.answer}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-sky-200/70">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-semibold text-sky-900 shrink-0">
                {t('inbox.assist.webSearch.sources')}:
              </span>
              {result.sources.map((src) => (
                <a
                  key={src.url}
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="web-search-source-link"
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--omni-border)] bg-white px-2 py-0.5 text-[11px] font-medium text-sky-800 hover:bg-sky-50"
                >
                  <span dir="ltr" className="truncate max-w-[12rem]">{src.domain}</span>
                  {src.page_age ? (
                    <span className="text-[var(--omni-text-muted)] shrink-0">· {src.page_age}</span>
                  ) : null}
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                </a>
              ))}
            </div>

            <button
              type="button"
              data-testid="web-search-copy-btn"
              className="h-7 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white hover:bg-gray-50 text-xs font-medium text-[var(--omni-text-primary)] inline-flex items-center gap-1 cursor-pointer shrink-0"
              onClick={handleCopy}
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{copied ? t('inbox.assist.webSearch.copied') : t('inbox.assist.webSearch.copy')}</span>
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
