import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiSkill } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { ActionsMenu, ConfirmDialog, FIELD_CLASS, InfoTip, LINK_BUTTON_PRIMARY } from './AgenticAiParts';
import { formatList } from './format';
import { useDependentAgents } from './useDependentAgents';

const PAGE_SIZE = 12;

/** `/agentic-ai/skills`: the workspace's reusable skills as cards. */
export function SkillsListView() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const searchId = useId();

  const [query, setQuery] = useState('');
  const [skills, setSkills] = useState<AiSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(1);
  const [deleteTarget, setDeleteTarget] = useState<AiSkill | null>(null);
  const [deleting, setDeleting] = useState(false);
  const dependents = useDependentAgents(deleteTarget?.id ?? null, 'skill_ids');

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const res = await getAiApi().listSkills(query);
        if (cancelled) return;
        setSkills(res.items);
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
  }, [query, reloadKey]);

  const totalPages = Math.max(1, Math.ceil(skills.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => skills.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [skills, currentPage]
  );

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget || dependents.loading) return;
    setDeleting(true);
    try {
      await getAiApi().deleteSkill(deleteTarget.id);
      pushToast({ type: 'success', title: t('agenticAi.skills.deleted') });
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
    <OmniButton data-testid="btn-create-skill" onClick={() => void navigate('/agentic-ai/skills/new')}>
      <Plus className="h-4 w-4" aria-hidden="true" />
      <span>{t('agenticAi.skills.create')}</span>
    </OmniButton>
  );

  return (
    <div data-testid="skills-list-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.skills.title') }]}
        badge={<InfoTip text={t('agenticAi.skills.info')} testId="skills-info" />}
        actions={createButton}
      />

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.skills.searchPlaceholder')}
        </label>
        <Search
          className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          data-testid="skills-search"
          placeholder={t('agenticAi.skills.searchPlaceholder')}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
        />
      </div>

      {loading && skills.length === 0 ? (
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
      ) : skills.length === 0 ? (
        <OmniCard data-testid="skills-empty">
          <OmniEmptyState
            title={query.trim() ? t('agenticAi.skills.noMatches') : t('agenticAi.skills.emptyTitle')}
            action={query.trim() ? undefined : createButton}
          />
        </OmniCard>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={loading || undefined}>
          {pageItems.map((skill) => (
            <li key={skill.id} data-testid={`skill-card-${skill.id}`}>
              <OmniCard padded={false} className="flex h-full flex-col">
                <div className="flex items-start justify-between gap-2 px-5 pt-4">
                  <h2
                    className="min-w-0 truncate text-[15px] font-semibold text-[var(--omni-text-primary)]"
                    title={skill.name}
                    dir="auto"
                  >
                    {skill.name}
                  </h2>
                  <ActionsMenu
                    label={t('agenticAi.skills.menuFor', { name: skill.name })}
                    testId={`skill-menu-${skill.id}`}
                    items={[
                      {
                        id: 'edit',
                        label: t('common.edit'),
                        icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => void navigate(`/agentic-ai/skills/${skill.id}`),
                      },
                      {
                        id: 'delete',
                        label: t('common.delete'),
                        danger: true,
                        icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => setDeleteTarget(skill),
                      },
                    ]}
                  />
                </div>
                <p
                  className={`mx-5 mt-2 mb-4 flex-1 line-clamp-4 text-[13px] ${skill.description ? 'text-[var(--omni-text-primary)]' : 'text-[var(--omni-text-secondary)]'}`}
                  dir="auto"
                >
                  {skill.description || t('agenticAi.common.noDescription')}
                </p>
                <div className="flex justify-end border-t border-[var(--omni-border)] bg-[#FCFCFD] px-5 py-3 rounded-b-[var(--omni-radius-card)]">
                  <Link
                    to={`/agentic-ai/skills/${skill.id}`}
                    data-testid={`skill-manage-${skill.id}`}
                    aria-label={t('agenticAi.skills.manageSkill', { name: skill.name })}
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

      {skills.length > PAGE_SIZE && (
        <nav
          aria-label={t('agenticAi.common.pagination')}
          className="flex items-center justify-end gap-3 text-xs text-[var(--omni-text-secondary)]"
        >
          <span>{t('common.paginationSummary', { page: currentPage, totalPages, total: skills.length })}</span>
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
          title={t('agenticAi.skills.deleteTitle')}
          confirmLabel={t('common.delete')}
          busy={deleting || dependents.loading}
          testId="skill-delete-dialog"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        >
          <p>{t('agenticAi.skills.deleteBody', { name: deleteTarget.name })}</p>
          {dependents.names.length > 0 && (
            <p data-testid="skill-delete-dependents">
              {t('agenticAi.skills.deleteDependents', { names: formatList(dependents.names, i18n.language) })}
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
