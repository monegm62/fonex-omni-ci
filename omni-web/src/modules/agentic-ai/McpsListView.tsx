import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiMcpServer } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import { useUiStore } from '@/stores/ui.store';
import { ActionsMenu, FIELD_CLASS, InfoTip, LINK_BUTTON_PRIMARY } from './AgenticAiParts';
import { McpDeleteDialog } from './McpDeleteDialog';
import { McpKindBadge, McpStatusBadge } from './McpParts';
import { useProductName } from './useProductName';

type Tab = 'installed' | 'external';

/**
 * `/agentic-ai/mcps`: the built-in server (under the product's name) and the installed
 * external servers as cards; "Installed" shows all, "External" only the external ones.
 */
export function McpsListView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const product = useProductName();
  const searchId = useId();

  const [tab, setTab] = useState<Tab>('installed');
  const [query, setQuery] = useState('');
  const [servers, setServers] = useState<AiMcpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load(): Promise<void> {
      setLoading(true);
      try {
        const res = await getAiApi().listMcps(query, controller.signal);
        if (controller.signal.aborted) return;
        setServers(res.items);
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

  const needle = query.trim().toLowerCase();
  // The API filters installed servers by name; the built-in one is matched here, by the product name.
  const visible = servers.filter((s) =>
    s.built_in ? tab === 'installed' && (!needle || product.toLowerCase().includes(needle)) : true
  );

  return (
    <div data-testid="mcps-list-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.mcps.title') }]}
        badge={<InfoTip text={t('agenticAi.mcps.info', { product })} testId="mcps-info" />}
        actions={
          <OmniButton onClick={() => void navigate('/agentic-ai/mcps/new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t('agenticAi.mcps.new')}</span>
          </OmniButton>
        }
      />

      <OmniPillTabs
        underline
        tabs={[
          { id: 'installed', label: t('agenticAi.mcps.installed') },
          { id: 'external', label: t('agenticAi.mcps.external') },
        ]}
        value={tab}
        onChange={(next) => setTab(next as Tab)}
      />

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.mcps.searchPlaceholder')}
        </label>
        <Search
          className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          data-testid="mcps-search"
          placeholder={t('agenticAi.mcps.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
          className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
        />
      </div>

      {loading && servers.length === 0 ? (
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
      ) : visible.length === 0 ? (
        <OmniCard data-testid="mcps-empty">
          <OmniEmptyState title={needle ? t('agenticAi.mcps.noMatches') : t('agenticAi.mcps.empty')} />
        </OmniCard>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" aria-busy={loading || undefined}>
          {visible.map((server) => {
            const name = server.built_in ? product : (server.name ?? '');
            return (
              <li key={server.id} data-testid={`mcp-card-${server.id}`}>
                <OmniCard padded={false} className="flex h-full flex-col">
                  <div className="flex items-start justify-between gap-2 px-5 pt-4">
                    <h2
                      className="min-w-0 truncate text-[17px] font-semibold text-[var(--omni-text-primary)]"
                      title={name}
                      dir="auto"
                    >
                      {name}
                    </h2>
                    <div className="flex shrink-0 items-center gap-1">
                      <McpKindBadge builtIn={server.built_in} />
                      {!server.built_in && typeof server.id === 'number' && (
                        <ActionsMenu
                          label={t('agenticAi.mcps.menuFor', { name })}
                          testId={`mcp-menu-${server.id}`}
                          items={[
                            {
                              id: 'edit',
                              label: t('agenticAi.mcps.edit'),
                              icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
                              onSelect: () => void navigate(`/agentic-ai/mcps/${server.id}/edit`),
                            },
                            {
                              id: 'delete',
                              label: t('agenticAi.mcps.delete'),
                              danger: true,
                              icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                              onSelect: () => setDeleteTarget({ id: server.id as number, name }),
                            },
                          ]}
                        />
                      )}
                    </div>
                  </div>
                  <div className="mx-5 mt-2 flex-1">
                    <McpStatusBadge server={server} />
                  </div>
                  <div className="mt-4 flex justify-end border-t border-[var(--omni-border)] bg-[#FCFCFD] px-5 py-3 rounded-b-[var(--omni-radius-card)]">
                    <Link
                      to={`/agentic-ai/mcps/${server.id}`}
                      data-testid={`mcp-manage-${server.id}`}
                      aria-label={t('agenticAi.mcps.manageServer', { name })}
                      className={LINK_BUTTON_PRIMARY}
                    >
                      {t('agenticAi.common.manage')}
                    </Link>
                  </div>
                </OmniCard>
              </li>
            );
          })}
        </ul>
      )}

      {deleteTarget && (
        <McpDeleteDialog
          server={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onDeleted={() => {
            pushToast({ type: 'success', title: t('agenticAi.mcps.deleted') });
            setDeleteTarget(null);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}
