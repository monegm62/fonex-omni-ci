import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus, Search, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiCustomTool } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { ActionsMenu, FIELD_CLASS, InfoTip, LINK_BUTTON_PRIMARY } from './AgenticAiParts';
import { CustomToolDeleteDialog } from './CustomToolDeleteDialog';

/** `/agentic-ai/custom-tools`: the workspace's custom tools as cards (search, manage, delete). */
export function CustomToolsListView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [tools, setTools] = useState<AiCustomTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<AiCustomTool | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const res = await getAiApi().listCustomTools(query, controller.signal);
        if (controller.signal.aborted) return;
        setTools(res.items);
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

  const newTool = () => void navigate('/agentic-ai/custom-tools/new');

  return (
    <div data-testid="custom-tools-list-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.customTools.title') }]}
        badge={<InfoTip text={t('agenticAi.customTools.info')} />}
        actions={
          <OmniButton onClick={newTool}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t('agenticAi.customTools.new')}</span>
          </OmniButton>
        }
      />

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.customTools.searchPlaceholder')}
        </label>
        <Search
          className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          placeholder={t('agenticAi.customTools.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
          className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
        />
      </div>

      {loading && tools.length === 0 ? (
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
      ) : tools.length === 0 ? (
        <OmniCard data-testid="custom-tools-empty">
          {query.trim() ? (
            <OmniEmptyState title={t('agenticAi.customTools.noMatches')} />
          ) : (
            <OmniEmptyState
              title={t('agenticAi.customTools.emptyTitle')}
              subtitle={t('agenticAi.customTools.emptyBody')}
              action={
                <OmniButton onClick={newTool}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{t('agenticAi.customTools.create')}</span>
                </OmniButton>
              }
            />
          )}
        </OmniCard>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={loading || undefined}>
          {tools.map((tool) => (
            <li key={tool.id} data-testid={`custom-tool-card-${tool.id}`}>
              <OmniCard padded={false} className="flex h-full flex-col">
                <div className="flex items-start justify-between gap-2 px-5 pt-4">
                  <h2
                    className="min-w-0 truncate font-mono text-[15px] font-semibold text-[var(--omni-text-primary)]"
                    title={tool.name}
                    dir="ltr"
                  >
                    {tool.name}
                  </h2>
                  <ActionsMenu
                    label={t('agenticAi.customTools.menuFor', { name: tool.name })}
                    items={[
                      {
                        id: 'delete',
                        label: t('agenticAi.customTools.delete'),
                        danger: true,
                        icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                        onSelect: () => setDeleteTarget(tool),
                      },
                    ]}
                  />
                </div>
                <p className="mx-5 mt-1 flex-1 line-clamp-3 text-[13px] text-[var(--omni-text-secondary)]" dir="auto">
                  {tool.description || t('agenticAi.common.noDescription')}
                </p>
                <div className="mt-4 flex justify-end border-t border-[var(--omni-border)] bg-[#FCFCFD] px-5 py-3 rounded-b-[var(--omni-radius-card)]">
                  <Link
                    to={`/agentic-ai/custom-tools/${tool.id}`}
                    aria-label={t('agenticAi.customTools.manageTool', { name: tool.name })}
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

      {deleteTarget && (
        <CustomToolDeleteDialog
          tool={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.customTools.deleted') });
            setDeleteTarget(null);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}
