import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Activity,
  ChevronDown,
  Languages,
  LogOut,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useAuthStore } from '@/stores/auth.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useUiStore } from '@/stores/ui.store';
import {
  openConversationsConflict,
  type AgentPresenceState,
  type OpenConversationsConflict,
} from '@/app/api';
import type { SupportedLocale } from '@/app/i18n';

// A window few people see: not in everybody's first download.
const OfflineConfirmDialog = lazy(() => import('./OfflineConfirmDialog').then((m) => ({ default: m.OfflineConfirmDialog })));

export function OmniUserMenu() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();

  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.role);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const presenceState = usePresenceStore((s) => s.state);
  const notReadyReasonName = usePresenceStore((s) => s.notReadyReasonName);
  const reasons = usePresenceStore((s) => s.reasons);
  const workgroups = usePresenceStore((s) => s.workgroups);
  const updating = usePresenceStore((s) => s.updating);

  const pushToast = useUiStore((s) => s.pushToast);

  const [open, setOpen] = useState(false);
  const [showReasonPicker, setShowReasonPicker] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // Going offline with open conversations needs the agent's confirmation.
  const [offlineConflict, setOfflineConflict] = useState<OpenConversationsConflict | null>(null);
  const [confirmingOffline, setConfirmingOffline] = useState(false);
  const offlineDialogWasOpen = useRef(false);

  // When the confirmation closes (either way) focus goes back to the
  // user-menu trigger: the Offline button that started it is gone with
  // the menu, so the dialog cannot restore focus to it by itself.
  useEffect(() => {
    if (offlineConflict) {
      offlineDialogWasOpen.current = true;
    } else if (offlineDialogWasOpen.current) {
      offlineDialogWasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [offlineConflict]);

  const displayName = user?.name || 'Demo User';
  const initials = user?.initials || 'DU';
  // Without a role the person is in no workspace: nothing to be ready for, no settings to open.
  const inWorkspace = role !== null;
  const controllableWorkgroups = workgroups.filter((wg) => wg.allow_agent_readiness);

  const statusDotClass =
    presenceState === 'ready'
      ? 'bg-[var(--omni-ready)]'
      : presenceState === 'not_ready'
        ? 'bg-[var(--omni-warning)]'
        : presenceState === 'disconnected'
          ? 'bg-[var(--omni-danger)]'
          : 'bg-slate-400';

  const statusKeyMap: Record<AgentPresenceState, string> = {
    ready: 'agentState.ready',
    not_ready: 'agentState.notReady',
    offline: 'agentState.offline',
    disconnected: 'agentState.disconnected',
  };
  const statusLabel = t(statusKeyMap[presenceState]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
        setShowReasonPicker(false);
      }
    };

    document.addEventListener('click', handleOutsideClick);
    return () => {
      document.removeEventListener('click', handleOutsideClick);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !inWorkspace) return;
    const presence = usePresenceStore.getState();
    void presence.load();
    presence.startHeartbeat();
    presence.connectPresenceCable();

    return () => {
      const p = usePresenceStore.getState();
      p.stopHeartbeat();
      p.disconnectPresenceCable();
    };
  }, [isAuthenticated, inWorkspace]);

  function toggle(): void {
    setOpen((prev) => {
      const next = !prev;
      if (!next) setShowReasonPicker(false);
      return next;
    });
  }

  function close(): void {
    setOpen(false);
    setShowReasonPicker(false);
  }

  function goTo(path: string): void {
    close();
    void navigate(path);
  }

  async function selectAgentStatus(next: 'ready' | 'offline'): Promise<void> {
    setShowReasonPicker(false);
    try {
      await usePresenceStore.getState().setState(next);
      const updatedState = usePresenceStore.getState().state;
      pushToast({
        type: 'success',
        title: t('agentState.updatedToast', { state: t(statusKeyMap[updatedState]) }),
      });
    } catch (err) {
      const conflict = next === 'offline' ? openConversationsConflict(err) : null;
      if (conflict) {
        // Nothing changed yet: ask before releasing the conversations.
        close();
        setOfflineConflict(conflict);
        return;
      }
      pushToast({ type: 'error', title: t('agentState.updateFailedToast') });
    }
  }

  async function confirmGoOffline(): Promise<void> {
    setConfirmingOffline(true);
    try {
      await usePresenceStore.getState().setState('offline', null, { confirmRelease: true });
      pushToast({
        type: 'success',
        title: t('agentState.updatedToast', {
          state: t(statusKeyMap[usePresenceStore.getState().state]),
        }),
      });
    } catch {
      pushToast({ type: 'error', title: t('agentState.updateFailedToast') });
    } finally {
      setConfirmingOffline(false);
      setOfflineConflict(null);
    }
  }

  async function selectNotReadyReason(reasonId: number): Promise<void> {
    setShowReasonPicker(false);
    try {
      await usePresenceStore.getState().setState('not_ready', reasonId);
      pushToast({
        type: 'success',
        title: t('agentState.updatedToast', { state: t('agentState.notReady') }),
      });
    } catch {
      pushToast({ type: 'error', title: t('agentState.updateFailedToast') });
    }
  }

  async function toggleWorkgroupReady(workgroupId: number, currentReady: boolean): Promise<void> {
    try {
      await usePresenceStore.getState().toggleWorkgroupReadiness(workgroupId, !currentReady);
    } catch {
      pushToast({ type: 'error', title: t('agentState.updateFailedToast') });
    }
  }

  async function toggleLanguage(): Promise<void> {
    const nextLocale: SupportedLocale = i18n.language === 'ar' ? 'en' : 'ar';
    close();
    try {
      await useAuthStore.getState().updateLanguage(nextLocale);
      pushToast({ type: 'success', title: t('accountSettings.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleLogout(): Promise<void> {
    close();
    const presence = usePresenceStore.getState();
    presence.stopHeartbeat();
    presence.disconnectPresenceCable();
    await useAuthStore.getState().logout();
    void navigate('/auth/login');
  }

  return (
    <div ref={menuRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="user-menu-trigger"
        aria-label={t('topbar.userMenuLabel')}
        aria-expanded={open}
        className="inline-flex items-center gap-2.5 rounded-lg px-2 py-1 hover:bg-gray-50 transition-colors cursor-pointer"
        onClick={toggle}
      >
        <span className="relative h-9 w-9 rounded-full bg-[var(--omni-primary)] text-white text-xs font-bold inline-flex items-center justify-center shrink-0">
          {initials}
          <span
            data-testid="agent-status-dot"
            data-state={presenceState}
            className={clsx(
              'absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white',
              statusDotClass
            )}
          />
        </span>
        <span className="hidden sm:flex flex-col text-start leading-tight">
          <span className="text-[13.5px] font-medium text-[var(--omni-text-primary)]">
            {displayName}
          </span>
          <span className="text-[11.5px] text-[var(--omni-text-secondary)]">
            {inWorkspace && t(`roles.${role}`)}
          </span>
        </span>
        <ChevronDown className="h-4 w-4 text-[var(--omni-text-secondary)]" />
      </button>

      {open && (
        <div
          data-testid="user-menu-dropdown"
          role="menu"
          className="absolute top-[calc(100%+8px)] end-0 w-64 rounded-[10px] bg-white border border-[var(--omni-border)] shadow-lg py-1.5 z-50"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Agent Presence Controls */}
          <div
            hidden={!inWorkspace}
            className="px-3.5 py-2 border-b border-[var(--omni-border)] space-y-2"
            data-testid="agent-status-controls"
          >
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[var(--omni-text-secondary)]">
              <span>{t('agentState.sectionTitle')}</span>
              <span
                data-testid="agent-current-state-label"
                className="normal-case font-semibold text-[var(--omni-text-primary)]"
              >
                {statusLabel}
                {presenceState === 'not_ready' && notReadyReasonName
                  ? ` (${notReadyReasonName})`
                  : null}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                data-testid="status-btn-ready"
                disabled={updating}
                className={clsx(
                  'rounded-md px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                  presenceState === 'ready'
                    ? 'bg-[var(--omni-ready)] text-white'
                    : 'bg-slate-100 text-[var(--omni-text-primary)] hover:bg-slate-200'
                )}
                onClick={() => void selectAgentStatus('ready')}
              >
                {t('agentState.ready')}
              </button>
              <button
                type="button"
                data-testid="status-btn-not-ready"
                disabled={updating}
                className={clsx(
                  'rounded-md px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                  presenceState === 'not_ready'
                    ? 'bg-[var(--omni-warning)] text-white'
                    : 'bg-slate-100 text-[var(--omni-text-primary)] hover:bg-slate-200'
                )}
                onClick={() => setShowReasonPicker((v) => !v)}
              >
                {t('agentState.notReady')}
              </button>
              <button
                type="button"
                data-testid="status-btn-offline"
                disabled={updating}
                className={clsx(
                  'rounded-md px-2 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                  presenceState === 'offline'
                    ? 'bg-slate-600 text-white'
                    : 'bg-slate-100 text-[var(--omni-text-primary)] hover:bg-slate-200'
                )}
                onClick={() => void selectAgentStatus('offline')}
              >
                {t('agentState.offline')}
              </button>
            </div>

            {showReasonPicker && (
              <div
                data-testid="not-ready-reason-picker"
                className="rounded-md bg-slate-50 border border-[var(--omni-border)] p-2 space-y-1"
              >
                <p className="text-[11px] font-medium text-[var(--omni-text-secondary)]">
                  {t('agentState.selectReason')}
                </p>
                {reasons.length === 0 && (
                  <p className="text-[11px] text-[var(--omni-text-muted)]">
                    {t('agentState.noReasonsConfigured')}
                  </p>
                )}
                {reasons.map((reason) => (
                  <button
                    key={reason.id}
                    type="button"
                    data-testid={`select-reason-${reason.id}`}
                    className="w-full text-start px-2 py-1 rounded text-xs text-[var(--omni-text-primary)] hover:bg-white cursor-pointer"
                    onClick={() => void selectNotReadyReason(reason.id)}
                  >
                    {reason.name}
                  </button>
                ))}
              </div>
            )}

            {controllableWorkgroups.length > 0 && (
              <div className="pt-1.5 border-t border-slate-100 space-y-1">
                <p className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--omni-text-secondary)]">
                  {t('agentState.workgroupReadiness')}
                </p>
                {controllableWorkgroups.map((wg) => (
                  <label
                    key={wg.workgroup_id}
                    className="flex items-center justify-between gap-2 text-xs text-[var(--omni-text-primary)] cursor-pointer"
                  >
                    <span className="truncate">{wg.workgroup_name}</span>
                    <input
                      type="checkbox"
                      checked={wg.agent_ready}
                      data-testid={`wg-readiness-toggle-${wg.workgroup_id}`}
                      className="accent-[var(--omni-primary)]"
                      onChange={() => void toggleWorkgroupReady(wg.workgroup_id, wg.agent_ready)}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            role="menuitem"
            data-testid="menu-workspaces-hub"
            className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer"
            onClick={() => goTo('/workspaces')}
          >
            <RefreshCw className="h-4 w-4 text-[var(--omni-text-secondary)]" />
            <span>{t('topbar.workspacesHub')}</span>
          </button>

          {inWorkspace && (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="menu-account-settings"
                className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer"
                onClick={() => goTo('/account-settings')}
              >
                <Settings className="h-4 w-4 text-[var(--omni-text-secondary)]" />
                <span>{t('topbar.accountSettings')}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-testid="menu-system-health"
                className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer"
                onClick={() => goTo('/system-health')}
              >
                <Activity className="h-4 w-4 text-[var(--omni-text-secondary)]" />
                <span>{t('topbar.systemHealth')}</span>
              </button>
            </>
          )}

          <button
            type="button"
            role="menuitem"
            data-testid="menu-language-toggle"
            className="w-full flex items-center justify-between gap-3 px-4 py-2.5 text-sm text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer"
            onClick={() => void toggleLanguage()}
          >
            <span className="flex items-center gap-3">
              <Languages className="h-4 w-4 text-[var(--omni-text-secondary)]" />
              <span>{t('topbar.language')}</span>
            </span>
            <span className="rounded bg-[var(--omni-badge-teal-bg)] px-2 py-0.5 text-xs font-medium text-[var(--omni-primary)]">
              {t('topbar.switchLanguageLabel')}
            </span>
          </button>

          <div className="my-1.5 border-t border-[var(--omni-border)]" />

          <button
            type="button"
            role="menuitem"
            data-testid="menu-logout"
            className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-[var(--omni-danger)] hover:bg-red-50 cursor-pointer"
            onClick={() => void handleLogout()}
          >
            <LogOut className="h-4 w-4" />
            <span>{t('topbar.logout')}</span>
          </button>
        </div>
      )}

      {offlineConflict && (
        <Suspense fallback={null}>
          <OfflineConfirmDialog
            conflict={offlineConflict}
            busy={confirmingOffline}
            onCancel={() => setOfflineConflict(null)}
            onConfirm={() => void confirmGoOffline()}
          />
        </Suspense>
      )}
    </div>
  );
}
