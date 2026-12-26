import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FileText, Globe, Pencil, Search, Store, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiSource } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { ActionsMenu, FIELD_CLASS, InfoTip, LINK_BUTTON_PRIMARY } from './AgenticAiParts';
import { isSyncInProgress } from './format';
import { SourceBadges } from './KnowledgeBaseParts';
import { SourceDeleteDialog } from './SourceDeleteDialog';
import { formatDateTime } from '@/lib/dates';

const PAGE_SIZE = 12;
/** While a source syncs, the list is read again this often. */
const SYNC_REFRESH_MS = 2000;

/** `/agentic-ai/knowledge-base`: the workspace's sources as cards (search, manage, delete). */
export function KnowledgeBaseListView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const searchId = useId();

  const [query, setQuery] = useState('');
  const [sources, setSources] = useState<AiSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<AiSource | null>(null);
  const syncing = sources.some(isSyncInProgress);

  useEffect(() => {
    const controller = new AbortController();
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const res = await getAiApi().listSources(query, controller.signal);
        if (controller.signal.aborted) return;
        setSources(res.items);
        setLoadFailed(false);
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, reloadKey]);

  // A sync started here or elsewhere: read the list again until none is running.
  useEffect(() => {
    if (!syncing || loading) return undefined;
    const timer = setTimeout(() => setReloadKey((k) => k + 1), SYNC_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [syncing, loading]);

  const totalPages = Math.max(1, Math.ceil(sources.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => sources.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [sources, currentPage]
  );

  const newSourceMenu = (
    <ActionsMenu
      label={t('agenticAi.knowledgeBase.newSource')}
      buttonLabel={t('agenticAi.knowledgeBase.newSource')}
      buttonVariant="primary"
      testId="btn-new-source"
      items={[
        {
          id: 'file',
          label: t('agenticAi.knowledgeBase.typeFile'),
          icon: <FileText className="h-4 w-4" aria-hidden="true" />,
          onSelect: () => void navigate('/agentic-ai/knowledge-base/new'),
        },
        {
          id: 'shopify',
          label: t('agenticAi.knowledgeBase.typeShopify'),
          icon: <Store className="h-4 w-4" aria-hidden="true" />,
          onSelect: () => void navigate('/agentic-ai/knowledge-base/new/shopify'),
        },
        {
          id: 'magento',
          label: t('agenticAi.knowledgeBase.typeMagento'),
          icon: <Store className="h-4 w-4" aria-hidden="true" />,
          onSelect: () => void navigate('/agentic-ai/knowledge-base/new/magento'),
        },
        {
          id: 'website',
          label: t('agenticAi.knowledgeBase.typeWebsite'),
          icon: <Globe className="h-4 w-4" aria-hidden="true" />,
          onSelect: () => void navigate('/agentic-ai/knowledge-base/new/website'),
        },
      ]}
    />
  );

  return (
    <div data-testid="kb-list-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.knowledgeBase.title') }]}
        badge={<InfoTip text={t('agenticAi.knowledgeBase.info')} testId="kb-info" />}
        actions={newSourceMenu}
      />

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.knowledgeBase.searchPlaceholder')}
        </label>
        <Search
          className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          data-testid="sources-search"
          placeholder={t('agenticAi.knowledgeBase.searchPlaceholder')}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
        />
      </div>

      {loading && sources.length === 0 ? (
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : loadFailed ? (
        <OmniCard>
          <OmniEmptyState
            title={t('agenticAi.common.loadFailed')}
            action={
              <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                {t('agenticAi.common.retry')}
              </OmniButton>
            }
          />
        </OmniCard>
      ) : sources.length === 0 ? (
        <OmniCard data-testid="sources-empty">
          <OmniEmptyState
            title={query.trim() ? t('agenticAi.knowledgeBase.noMatches') : t('agenticAi.knowledgeBase.emptyTitle')}
          />
        </OmniCard>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={loading || undefined}>
          {pageItems.map((source) => (
            <li key={source.id} data-testid={`source-card-${source.id}`}>
              <OmniCard padded={false} className="flex h-full flex-col">
                <div className="flex items-start justify-between gap-2 px-5 pt-4">
                  <h2
                    className="min-w-0 truncate text-[17px] font-semibold text-[var(--omni-text-primary)]"
                    title={source.name}
                    dir="auto"
                  >
                    {source.name}
                  </h2>
                  <ActionsMenu
                    label={t('agenticAi.knowledgeBase.menuFor', { name: source.name })}
                    testId={`source-menu-${source.id}`}
                    items={[
                      {
                        id: 'manage',
                        label: t('agenticAi.common.manage'),
                        icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => void navigate(`/agentic-ai/knowledge-base/${source.id}`),
                      },
                      {
                        id: 'delete',
                        label: t('common.delete'),
                        danger: true,
                        icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => setDeleteTarget(source),
                      },
                    ]}
                  />
                </div>

                <p
                  className="mx-5 mt-1 flex-1 line-clamp-3 text-[15px] leading-5 text-[var(--omni-text-secondary)]"
                  dir="auto"
                >
                  {source.description || t('agenticAi.common.noDescription')}
                </p>

                <div className="mx-5 mt-3">
                  <SourceBadges source={source} />
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--omni-border)] bg-[#F9FAFB] px-5 py-3 rounded-b-[var(--omni-radius-card)]">
                  <span className="text-[12px] text-[var(--omni-text-secondary)] tabular-nums">
                    {source.updated_at
                      ? t('agenticAi.knowledgeBase.lastUpdated', {
                          date: formatDateTime(source.updated_at),
                        })
                      : null}
                  </span>
                  <Link
                    to={`/agentic-ai/knowledge-base/${source.id}`}
                    data-testid={`source-manage-${source.id}`}
                    aria-label={t('agenticAi.knowledgeBase.manageSource', { name: source.name })}
                    className={LINK_BUTTON_PRIMARY}
                  >
                    {t('agenticAi.common.manage')}
                  </Link>
                </div>
              </OmniCard>
            </li>
          ))}
        </ul>
      )}

      {sources.length > PAGE_SIZE && (
        <nav
          aria-label={t('agenticAi.common.pagination')}
          className="flex items-center justify-end gap-3 text-xs text-[var(--omni-text-secondary)]"
        >
          <span>{t('common.paginationSummary', { page: currentPage, totalPages, total: sources.length })}</span>
          <OmniButton variant="secondary" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
            {t('common.previous')}
          </OmniButton>
          <OmniButton
            variant="secondary"
            disabled={currentPage >= totalPages}
            onClick={() => setPage(currentPage + 1)}
          >
            {t('common.next')}
          </OmniButton>
        </nav>
      )}

      {deleteTarget && (
        <SourceDeleteDialog
          source={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.deleted') });
            setDeleteTarget(null);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}
