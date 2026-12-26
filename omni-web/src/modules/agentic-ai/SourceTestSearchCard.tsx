import { useState, type FormEvent } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiTestSearchResponse } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FIELD_CLASS, InfoTip } from './AgenticAiParts';
import { sayServerError } from './serverMessages';

export interface SourceTestSearchCardProps {
  sourceId: number;
}

/**
 * Admin-only "Test search" panel on the Knowledge Base source page (Phase 11 C0.7).
 * Shows what was understood from the query, matched products, live price/stock, and check time.
 */
export function SourceTestSearchCard({ sourceId }: SourceTestSearchCardProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiTestSearchResponse | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getAiApi().testSourceSearch(sourceId, trimmed);
      setResult(res);
    } catch (err) {
      setError(sayServerError(t, err, 'agenticAi.knowledgeBase.testSearch.failed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <OmniCard data-testid="source-test-search-card">
      <div className="flex items-center gap-2 mb-3">
        <Search className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-[var(--omni-text-primary)]">
          {t('agenticAi.knowledgeBase.testSearch.title')}
        </h2>
        <InfoTip text={t('agenticAi.knowledgeBase.testSearch.info')} />
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-wrap gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('agenticAi.knowledgeBase.testSearch.placeholder')}
          aria-label={t('agenticAi.knowledgeBase.testSearch.title')}
          data-testid="source-test-search-input"
          className={`${FIELD_CLASS} flex-1 min-w-[200px]`}
        />
        <OmniButton
          type="submit"
          variant="primary"
          disabled={loading || !query.trim()}
          data-testid="source-test-search-btn"
        >
          {loading ? t('app.loading') : t('agenticAi.knowledgeBase.testSearch.run')}
        </OmniButton>
      </form>

      {error && (
        <p role="alert" className="mt-3 text-xs text-[var(--omni-danger)]">
          {error}
        </p>
      )}

      {result && (
        <div className="mt-4 space-y-3" data-testid="source-test-search-results">
          {result.parsed && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              {result.parsed.brand && (
                <OmniBadge tone="neutral">
                  {t('agenticAi.knowledgeBase.testSearch.brand')}: {result.parsed.brand}
                </OmniBadge>
              )}
              {result.parsed.product_type && (
                <OmniBadge tone="neutral">
                  {t('agenticAi.knowledgeBase.testSearch.type')}: {result.parsed.product_type}
                </OmniBadge>
              )}
              {result.parsed.model_tokens.length > 0 && (
                <OmniBadge tone="neutral">
                  {t('agenticAi.knowledgeBase.testSearch.model')}: {result.parsed.model_tokens.join(' ')}
                </OmniBadge>
              )}
              {result.parsed.storage && (
                <OmniBadge tone="neutral">
                  {t('agenticAi.knowledgeBase.testSearch.storage')}: {result.parsed.storage}
                </OmniBadge>
              )}
              {result.parsed.color && (
                <OmniBadge tone="neutral">
                  {t('agenticAi.knowledgeBase.testSearch.color')}: {result.parsed.color}
                </OmniBadge>
              )}
            </div>
          )}

          {result.multiple_variants && (
            <div
              data-testid="source-test-search-multiple-variants"
              className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-[var(--omni-text-primary)]"
            >
              {t('agenticAi.knowledgeBase.testSearch.multipleVariants')}
            </div>
          )}

          {result.store_refused && (
            <div
              data-testid="source-test-search-store-refused"
              className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-[var(--omni-text-primary)]"
            >
              {t('agenticAi.knowledgeBase.testSearch.storeRefused')}
            </div>
          )}

          {result.products.length === 0 ? (
            <p className="text-xs text-[var(--omni-text-secondary)]" data-testid="source-test-search-empty">
              {t('agenticAi.knowledgeBase.testSearch.noMatch')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--omni-border)] rounded-lg border border-[var(--omni-border)]">
              {result.products.map((prod) => (
                <div
                  key={prod.sku || prod.name}
                  className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--omni-text-primary)] truncate">
                      {prod.name}
                    </div>
                    <div className="text-[11px] text-[var(--omni-text-muted)] flex flex-wrap gap-2 mt-0.5">
                      {prod.sku && <span>SKU: {prod.sku}</span>}
                      {prod.as_of_label && <span>{prod.as_of_label}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-semibold text-[var(--omni-text-primary)]">
                      {prod.price ? `${prod.price} ${prod.currency}`.trim() : '—'}
                    </span>
                    <OmniBadge tone={prod.in_stock === 'yes' ? 'success' : 'neutral'}>
                      {prod.in_stock === 'yes'
                        ? t('agenticAi.knowledgeBase.testSearch.inStock')
                        : t('agenticAi.knowledgeBase.testSearch.outOfStock')}
                    </OmniBadge>
                    <OmniBadge tone={prod.live_checked ? 'success' : 'warning'}>
                      {prod.live_checked
                        ? t('agenticAi.knowledgeBase.testSearch.live')
                        : t('agenticAi.knowledgeBase.testSearch.notCheckedLive')}
                    </OmniBadge>
                    {prod.url && (
                      <a
                        href={prod.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--omni-primary)] hover:underline inline-flex items-center"
                        aria-label={prod.name}
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {result.similar && result.similar.length > 0 && (
            <div
              data-testid="source-test-search-similar"
              className="rounded-lg border border-[var(--omni-border)] bg-[var(--omni-surface-subtle)] p-3 space-y-1.5"
            >
              <div className="text-xs font-semibold text-[var(--omni-text-secondary)]">
                {t('agenticAi.knowledgeBase.testSearch.similarTitle')}
              </div>
              <ul className="space-y-1 text-xs text-[var(--omni-text-primary)]">
                {result.similar.map((item) => (
                  <li key={item.sku || item.name} className="flex items-center justify-between gap-2">
                    <span className="truncate">{item.name}</span>
                    {item.sku && (
                      <span className="text-[11px] text-[var(--omni-text-muted)] shrink-0">
                        {item.sku}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </OmniCard>
  );
}
