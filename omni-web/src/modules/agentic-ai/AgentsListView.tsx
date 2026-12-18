import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { MessageSquare, Network, Pencil, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiAgent, type AiAgentSort } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import {
  ActionsMenu,
  ConfirmDialog,
  FIELD_CLASS,
  InfoTip,
  LINK_BUTTON_PRIMARY,
  LINK_BUTTON_SECONDARY,
} from './AgenticAiParts';
import { formatList, formatUpdatedAt } from './format';
import { useDependentAgents } from './useDependentAgents';

const PAGE_SIZE = 12;
const SORTS: AiAgentSort[] = ['name', '-name', '-updated_at', 'updated_at'];
const SORT_LABEL_KEYS: Record<AiAgentSort, string> = {
  name: 'agenticAi.agents.sort.nameAsc',
  '-name': 'agenticAi.agents.sort.nameDesc',
  '-updated_at': 'agenticAi.agents.sort.updatedDesc',
  updated_at: 'agenticAi.agents.sort.updatedAsc',
};

/** `/agentic-ai/agents`: the workspace's AI agents as cards (search, sort, test, manage). */
export function AgentsListView() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const searchId = useId();
  const sortId = useId();

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<AiAgentSort>('name');
  const [agents, setAgents] = useState<AiAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<AiAgent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const dependents = useDependentAgents(deleteTarget?.id ?? null, 'sub_agent_ids');

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const res = await getAiApi().listAgents({ q: query, sort });
        if (cancelled) return;
        setAgents(res.items);
        setLoadFailed(false);
      } catch {
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, sort, reloadKey]);

  const totalPages = Math.max(1, Math.ceil(agents.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => agents.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [agents, currentPage]
  );

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || dependents.loading) return;
    setDeleting(true);
    try {
      await getAiApi().deleteAgent(deleteTarget.id);
      pushToast({ type: 'success', title: t('agenticAi.agents.deleted') });
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('agenticAi.common.deleteFailed'),
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDeleting(false);
    }
  }

  const createButton = (
    <OmniButton data-testid="btn-create-agent" onClick={() => void navigate('/agentic-ai/agents/new')}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      <span>{t('agenticAi.agents.create')}</span>
    </OmniButton>
  );

  return (
    <div data-testid="agents-list-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.agents.title') }]}
        badge={<InfoTip text={t('agenticAi.agents.info')} testId="agents-info" />}
        actions={createButton}
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <label htmlFor={searchId} className="sr-only">
            {t('agenticAi.agents.searchPlaceholder')}
          </label>
          <Search
            className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id={searchId}
            type="search"
            value={query}
            data-testid="agents-search"
            placeholder={t('agenticAi.agents.searchPlaceholder')}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
          />
        </div>
        <div className="flex items-center gap-2">
          <label
            htmlFor={sortId}
            className="whitespace-nowrap text-[13px] font-medium text-[var(--omni-text-primary)]"
          >
            {t('agenticAi.common.sortBy')}
          </label>
          <select
            id={sortId}
            value={sort}
            data-testid="agents-sort"
            onChange={(e) => {
              setSort(e.target.value as AiAgentSort);
              setPage(1);
            }}
            className={`${FIELD_CLASS} h-11 w-auto pe-8 border-[var(--omni-border)] cursor-pointer`}
          >
            {SORTS.map((value) => (
              <option key={value} value={value}>
                {t(SORT_LABEL_KEYS[value])}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading && agents.length === 0 ? (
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
      ) : agents.length === 0 ? (
        <OmniCard data-testid="agents-empty">
          <OmniEmptyState
            title={query.trim() ? t('agenticAi.agents.noMatches') : t('agenticAi.agents.emptyTitle')}
            action={query.trim() ? undefined : createButton}
          />
        </OmniCard>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={loading || undefined}>
          {pageItems.map((agent) => (
            <li key={agent.id} data-testid={`agent-card-${agent.id}`}>
              <OmniCard padded={false} className="flex h-full flex-col">
                <div className="flex items-start justify-between gap-2 px-5 pt-4">
                  <div className="flex min-w-0 items-center gap-2">
                    <h2
                      className="truncate text-[15px] font-semibold text-[var(--omni-text-primary)]"
                      title={agent.name}
                      dir="auto"
                    >
                      {agent.name}
                    </h2>
                    <OmniBadge tone={agent.is_active ? 'success' : 'neutral'}>
                      {agent.is_active ? t('common.active') : t('common.inactive')}
                    </OmniBadge>
                  </div>
                  <ActionsMenu
                    label={t('agenticAi.agents.menuFor', { name: agent.name })}
                    testId={`agent-menu-${agent.id}`}
                    items={[
                      {
                        id: 'edit',
                        label: t('common.edit'),
                        icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => void navigate(`/agentic-ai/agents/${agent.id}`),
                      },
                      {
                        id: 'test',
                        label: t('agenticAi.common.test'),
                        icon: <MessageSquare className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => void navigate(`/agentic-ai/agents/${agent.id}/test`),
                      },
                      {
                        id: 'delete',
                        label: t('common.delete'),
                        danger: true,
                        icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => setDeleteTarget(agent),
                      },
                    ]}
                  />
                </div>

                <div className="mx-5 mt-3 flex-1 rounded-[8px] bg-[#F9FAFB] px-3 py-2.5">
                  <p className="text-[11.5px] font-medium text-[var(--omni-text-secondary)]">
                    {t('agenticAi.agents.soul')}
                  </p>
                  <p className="mt-1 line-clamp-3 text-[13px] text-[var(--omni-text-primary)]" dir="auto">
                    {agent.soul}
                  </p>
                </div>

                <ul className="mx-5 mt-3 flex flex-wrap gap-2 text-[12px] text-[var(--omni-text-secondary)]">
                  <li className="inline-flex items-center gap-1 rounded-md border border-[var(--omni-border)] px-2 py-0.5">
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('agenticAi.agents.skillsCount', { n: agent.skill_ids.length })}
                  </li>
                  <li className="inline-flex items-center gap-1 rounded-md border border-[var(--omni-border)] px-2 py-0.5">
                    <Network className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('agenticAi.agents.teamCount', { n: agent.sub_agent_ids.length })}
                  </li>
                </ul>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--omni-border)] bg-[#FCFCFD] px-5 py-3 rounded-b-[var(--omni-radius-card)]">
                  <span className="text-[12px] text-[var(--omni-text-secondary)]">
                    {agent.updated_at
                      ? t('agenticAi.common.updatedAt', {
                          date: formatUpdatedAt(agent.updated_at, i18n.language),
                        })
                      : null}
                  </span>
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/agentic-ai/agents/${agent.id}/test`}
                      data-testid={`agent-test-${agent.id}`}
                      aria-label={t('agenticAi.agents.testAgent', { name: agent.name })}
                      className={LINK_BUTTON_SECONDARY}
                    >
                      <MessageSquare className="h-4 w-4" aria-hidden="true" />
                      <span>{t('agenticAi.common.test')}</span>
                    </Link>
                    <Link
                      to={`/agentic-ai/agents/${agent.id}`}
                      data-testid={`agent-manage-${agent.id}`}
                      aria-label={t('agenticAi.agents.manageAgent', { name: agent.name })}
                      className={LINK_BUTTON_PRIMARY}
                    >
                      {t('agenticAi.common.manage')}
                    </Link>
                  </div>
                </div>
              </OmniCard>
            </li>
          ))}
        </ul>
      )}

      {agents.length > PAGE_SIZE && (
        <nav
          aria-label={t('agenticAi.common.pagination')}
          className="flex items-center justify-end gap-3 text-xs text-[var(--omni-text-secondary)]"
        >
          <span>{t('common.paginationSummary', { page: currentPage, totalPages, total: agents.length })}</span>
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
        <ConfirmDialog
          title={t('agenticAi.agents.deleteTitle')}
          confirmLabel={t('common.delete')}
          busy={deleting || dependents.loading}
          testId="agent-delete-dialog"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        >
          <p>{t('agenticAi.agents.deleteBody', { name: deleteTarget.name })}</p>
          {dependents.names.length > 0 && (
            <p data-testid="agent-delete-dependents">
              {t('agenticAi.agents.deleteDependents', {
                names: formatList(dependents.names, i18n.language),
              })}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
