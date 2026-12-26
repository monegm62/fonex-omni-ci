import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Copy, Mail, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import type { OmniWorkspaceSummary } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { InstallationPanel } from './InstallationPanel';

function workspaceInitials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

export function WorkspacesHubView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const owner = useAuthStore((s) => s.installationOwner);

  const [searchQuery, setSearchQuery] = useState('');
  const [workspaces, setWorkspaces] = useState<OmniWorkspaceSummary[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function fetchWorkspaces(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.listWorkspaces(searchQuery);
        if (!cancelled) setWorkspaces(res.workspaces);
      } catch {
        if (!cancelled) setWorkspaces(useAuthStore.getState().workspaces);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void fetchWorkspaces();
    return () => {
      cancelled = true;
    };
  }, [searchQuery]);

  async function openWorkspace(wsId: number): Promise<void> {
    await useAuthStore.getState().selectWorkspace(wsId);
    void navigate('/');
  }

  async function copyWebsite(url: string): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(url);
    }
    pushToast({ type: 'success', title: t('app.copied') });
  }

  return (
    <div data-testid="workspaces-hub-view">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-[#101828]">{t('workspacesHub.title')}</h1>
          <p className="text-sm text-[var(--omni-text-secondary)] mt-1">
            {t('workspacesHub.subtitle')}
          </p>
        </div>
        <OmniButton variant="secondary" onClick={() => void navigate('/workspaces/invitations')}>
          <Mail className="h-4 w-4" />
          <span>{t('workspacesHub.invitations')}</span>
        </OmniButton>
      </div>

      {/* Search Card matching [48] */}
      <OmniCard className="mb-6" padded={false}>
        <div className="px-6 py-4 flex justify-end">
          <div className="relative w-full sm:w-80">
            <Search className="h-4 w-4 text-gray-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              aria-label={t('workspacesHub.searchPlaceholder')}
              value={searchQuery}
              type="search"
              data-testid="workspace-search-input"
              placeholder={t('workspacesHub.searchPlaceholder')}
              className="w-full h-10 rounded-md bg-[#F9FAFB] border border-[var(--omni-border)] ps-9 pe-3 text-sm focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
      </OmniCard>

      {owner && <InstallationPanel query={searchQuery} />}

      {!loading && workspaces.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {workspaces.map((ws) => (
            <OmniCard
              key={ws.id}
              data-testid="workspace-card"
              className="flex flex-col items-center text-center hover:border-[var(--omni-primary)] transition-colors"
            >
              <div className="h-20 w-20 rounded-full bg-[var(--omni-primary)] text-white text-2xl font-bold flex items-center justify-center mb-4">
                {workspaceInitials(ws.name)}
              </div>
              <h2 className="text-base font-semibold text-[#101828]">{ws.name}</h2>
              <p className="text-xs text-[var(--omni-text-secondary)] mt-1">
                {t('workspacesHub.workspaceId')}{' '}
                <strong className="text-[var(--omni-text-primary)]">{ws.id}</strong>
              </p>
              <p className="text-xs text-[var(--omni-text-secondary)] mt-1.5">
                {t('workspacesHub.usersExisting', { count: ws.users_count ?? 1 })}
              </p>

              {ws.website && (
                <div className="w-full mt-4 rounded-lg border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2 flex items-center justify-between gap-2 text-start">
                  <div className="min-w-0">
                    <p className="text-[11px] text-[var(--omni-text-secondary)]">
                      {t('workspacesHub.website')}
                    </p>
                    <p className="text-xs font-medium text-[var(--omni-primary)] truncate">
                      {ws.website}
                    </p>
                  </div>
                  <button
                    aria-label={t('channels.copyUrl')}
                    type="button"
                    className="text-[var(--omni-primary)] hover:text-[var(--omni-primary-dark)] cursor-pointer shrink-0"
                    onClick={() => void copyWebsite(ws.website!)}
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                </div>
              )}

              {[ws.email_address, ws.facebook, ws.instagram].filter(Boolean).map((contact) => (
                <p key={contact} className="w-full mt-1.5 text-xs text-[var(--omni-text-secondary)] truncate" dir="ltr">
                  {contact}
                </p>
              ))}

              {ws.status && ws.status !== 'active' ? (
                <>
                  <p data-testid="workspace-suspended" className="w-full mt-4 text-xs font-medium text-[var(--omni-danger)]">
                    {t('installation.accountSuspended')}
                  </p>
                  {/* Exports and erases of personal data go on while a company is suspended or closed. */}
                  {ws.role === 'admin' && (
                    <OmniButton
                      variant="secondary"
                      className="w-full mt-3"
                      onClick={() => void navigate(`/workspaces/${ws.id}/privacy`)}
                    >
                      {t('privacy.title')}
                    </OmniButton>
                  )}
                </>
              ) : (
                <OmniButton className="w-full mt-4" onClick={() => void openWorkspace(ws.id)}>
                  {t('workspacesHub.openWorkspace')}
                </OmniButton>
              )}
            </OmniCard>
          ))}
        </div>
      ) : !loading && !owner ? (
        <OmniCard>
          <OmniEmptyState
            title={t(searchQuery.trim() ? 'workspacesHub.noResults' : 'workspacesHub.noWorkspaces')}
          />
        </OmniCard>
      ) : null}
    </div>
  );
}
