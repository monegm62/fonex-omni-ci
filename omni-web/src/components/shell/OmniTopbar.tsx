import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Bell, BellOff, BellRing, HelpCircle, Volume2, VolumeX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniLogo } from '@/design-system/OmniLogo';
import { OmniUserMenu } from '@/components/shell/OmniUserMenu';
import { alertEntry, useAdminAlerts } from '@/components/shell/useAdminAlerts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { useMentionsStore } from '@/stores/mentions.store';
import { usePushStore } from '@/stores/push.store';

export interface OmniTopbarProps {
  showBrandLogo?: boolean;
}

export function OmniTopbar({ showBrandLogo = false }: OmniTopbarProps) {
  const { t } = useTranslation();

  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const productName = useAuthStore((s) => s.branding.product_name);
  const toggleHelpDrawer = useUiStore((s) => s.toggleHelpDrawer);
  const pushToast = useUiStore((s) => s.pushToast);

  const permission = usePushStore((s) => s.permission);
  const subscribed = usePushStore((s) => s.subscribed);
  const busy = usePushStore((s) => s.busy);
  const soundEnabled = usePushStore((s) => s.soundEnabled);
  const notifications = usePushStore((s) => s.notifications);
  const unreadCount = usePushStore((s) => s.unreadCount);
  const { alerts, unread: unreadAlerts, markSeen } = useAdminAlerts();

  const mentions = useMentionsStore((s) => s.mentions);
  const unreadMentions = useMentionsStore((s) => s.unread);
  const workspaceId = activeWorkspace?.id;

  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement | null>(null);

  const workspaceName = activeWorkspace?.name || 'Acme Demo';
  const workspaceInitials = workspaceName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  useEffect(() => {
    void usePushStore.getState().syncExistingSubscription();

    const handleOutsideClick = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setNotifPopoverOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !notifRef.current?.querySelector('[data-testid="notifications-popover"]')) return;
      setNotifPopoverOpen(false);
      notifRef.current.querySelector('button')?.focus();
    };

    document.addEventListener('click', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('click', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  useEffect(() => {
    if (workspaceId) void useMentionsStore.getState().load();
  }, [workspaceId]);

  function showBlockedHint(): void {
    pushToast({
      type: 'warning',
      title: t('topbar.notificationsBlocked'),
      message: t('topbar.notificationsBlockedHint'),
    });
  }

  async function handleTogglePush(): Promise<void> {
    const push = usePushStore.getState();
    try {
      if (push.subscribed) {
        await push.disablePush();
        pushToast({ type: 'info', title: t('topbar.pushDisabled') });
      } else {
        const ok = await push.enablePush();
        if (ok) {
          pushToast({ type: 'success', title: t('topbar.pushEnabled') });
        } else if (usePushStore.getState().permission === 'denied') {
          showBlockedHint();
        }
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('topbar.notificationsTitle'),
        message: err instanceof Error ? err.message : t('common.error'),
      });
    }
  }

  return (
    <header
      data-testid="omni-topbar"
      className="h-[var(--omni-topbar-height)] bg-white border-b border-[var(--omni-border)] px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 shrink-0 z-20"
    >
      {/* Leading side: Brand Logo (on Workspaces Hub [48]) or Workspace Badge (inside App Shell [01]) */}
      <div className="flex items-center gap-3 min-w-0">
        {showBrandLogo ? (
          <Link to="/" className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-offset-4 focus-visible:ring-[var(--omni-primary)]">
            <OmniLogo
              variant="dark"
              productName={(productName || 'fonex').toLowerCase().split(' ')[0]}
            />
          </Link>
        ) : (
          <Link to="/" className="flex items-center gap-3 min-w-0 group rounded-md outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[var(--omni-primary)]">
            {activeWorkspace?.logo_url ? (
              <img
                src={activeWorkspace.logo_url}
                alt={workspaceName}
                className="h-9 w-9 rounded-full object-cover border border-[var(--omni-border)] shrink-0"
              />
            ) : (
              <span
                data-testid="workspace-avatar"
                className="h-9 w-9 rounded-full bg-[#101828] text-white text-xs font-bold inline-flex items-center justify-center shrink-0"
              >
                {workspaceInitials}
              </span>
            )}
            <span
              data-testid="workspace-name"
              className="text-[15.5px] font-semibold text-[#101828] truncate max-sm:sr-only group-hover:text-[var(--omni-primary)] transition-colors"
            >
              {workspaceName}
            </span>
          </Link>
        )}
      </div>

      {/* Trailing side matching [01], [02], [38] */}
      <div className="flex shrink-0 items-center gap-2.5 max-sm:gap-1.5">
        {permission === 'denied' && (
          <button
            type="button"
            data-testid="notifications-blocked-badge"
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--omni-badge-danger-bg)] border border-red-100 px-3 py-1.5 text-xs font-medium text-[var(--omni-danger-dark)] hover:bg-red-100/70 transition-colors cursor-pointer"
            onClick={showBlockedHint}
          >
            <BellOff className="h-3.5 w-3.5 shrink-0" />
            <span className="max-sm:sr-only">{t('topbar.notificationsBlocked')}</span>
          </button>
        )}

        {/* Notification Bell */}
        <div ref={notifRef} className="relative">
          <button
            type="button"
            data-testid="topbar-notifications-btn"
            aria-label={t('topbar.notificationsTitle')}
            aria-expanded={notifPopoverOpen}
            className="relative h-9 w-9 rounded-lg border border-[var(--omni-border)] bg-white text-[var(--omni-text-primary)] hover:bg-gray-50 inline-flex items-center justify-center cursor-pointer transition-colors"
            onClick={() => {
              if (!notifPopoverOpen) {
                markSeen();
                void useMentionsStore.getState().load();
              }
              setNotifPopoverOpen((v) => !v);
            }}
          >
            <Bell className="h-4 w-4" />
            {unreadCount + unreadAlerts + unreadMentions > 0 && (
              <span
                data-testid="notifications-unread-badge"
                className="absolute -top-1 -end-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--omni-danger)] text-white text-[10px] font-bold inline-flex items-center justify-center"
              >
                {unreadCount + unreadAlerts + unreadMentions}
              </span>
            )}
          </button>

          {notifPopoverOpen && (
            <div
              data-testid="notifications-popover"
              className="absolute top-[calc(100%+8px)] end-0 w-80 rounded-[10px] bg-white border border-[var(--omni-border)] shadow-lg p-4 z-50"
            >
              <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--omni-border)]">
                <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
                  {t('topbar.notificationsTitle')}
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    aria-label={soundEnabled ? t('topbar.muteChime') : t('topbar.unmuteChime')}
                    type="button"
                    data-testid="topbar-sound-toggle"
                    className="h-7 px-2 rounded-md border border-[var(--omni-border)] text-xs text-[var(--omni-text-secondary)] hover:bg-gray-50 inline-flex items-center gap-1 cursor-pointer"
                    title={soundEnabled ? t('topbar.muteChime') : t('topbar.unmuteChime')}
                    onClick={() => usePushStore.getState().toggleSound()}
                  >
                    {soundEnabled ? (
                      <Volume2 className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                    ) : (
                      <VolumeX className="h-3.5 w-3.5 text-[var(--omni-text-muted)]" />
                    )}
                  </button>
                  {permission !== 'unsupported' && (
                    <button
                      type="button"
                      data-testid="topbar-push-toggle"
                      disabled={busy}
                      className={clsx(
                        'h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors',
                        subscribed
                          ? 'bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] hover:bg-[var(--omni-tint)]'
                          : 'bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)]'
                      )}
                      onClick={() => void handleTogglePush()}
                    >
                      <BellRing className="h-3 w-3" />
                      <span>{subscribed ? t('topbar.disablePush') : t('topbar.enablePush')}</span>
                    </button>
                  )}
                </div>
              </div>

              {alerts.length > 0 && (
                <ul className="max-h-60 overflow-y-auto divide-y divide-[var(--omni-border)]">
                  {alerts.map((alert) => {
                    const entry = alertEntry(alert, t);
                    return (
                      <li key={alert.id}>
                        <Link
                          to={entry.to}
                          className="block rounded px-1.5 py-2 hover:bg-gray-50"
                          onClick={() => setNotifPopoverOpen(false)}
                        >
                          <span className="block truncate text-xs font-semibold text-[var(--omni-text-primary)]">{entry.title}</span>
                          <span className="block text-[11px] text-[var(--omni-text-secondary)] line-clamp-2">
                            <bdi>{entry.body}</bdi>
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}

              {mentions.length > 0 && (
                <section aria-labelledby="bell-mentions" className="mb-2">
                  <h4
                    id="bell-mentions"
                    className="px-1.5 pb-1 text-[11px] font-semibold text-[var(--omni-text-secondary)]"
                  >
                    {t('topbar.mentions.title')}
                  </h4>
                  <ul className="max-h-60 overflow-y-auto divide-y divide-[var(--omni-border)]">
                    {mentions.map((item) => (
                      <li key={item.id}>
                        <Link
                          to={`/service-desk/inbox?display_id=${item.display_id}`}
                          data-testid={`mention-${item.id}`}
                          className="flex items-start gap-2 rounded px-1.5 py-2 hover:bg-gray-50"
                          onClick={() => {
                            setNotifPopoverOpen(false);
                            void useMentionsStore.getState().markRead(item.id);
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className={clsx(
                              'mt-1 h-2 w-2 rounded-full shrink-0',
                              item.read_at ? 'bg-transparent' : 'bg-[var(--omni-primary)]'
                            )}
                          />
                          <span className="min-w-0">
                            <span
                              className={clsx(
                                'block truncate text-xs text-[var(--omni-text-primary)]',
                                !item.read_at && 'font-semibold'
                              )}
                            >
                              {t('topbar.mentions.itemTitle')}
                            </span>
                            <span className="block text-[11px] text-[var(--omni-text-secondary)] line-clamp-2">
                              {item.sender_name
                                ? t('topbar.mentions.itemBody', { name: item.sender_name })
                                : `#${item.display_id}`}
                            </span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {notifications.length === 0 && (alerts.length > 0 || mentions.length > 0) ? null : notifications.length === 0 ? (
                <div className="py-3 text-center">
                  <p className="text-xs text-[var(--omni-text-secondary)]">
                    {t('topbar.noNotifications')}
                  </p>
                </div>
              ) : (
                <ul className="max-h-60 overflow-y-auto divide-y divide-[var(--omni-border)]">
                  {notifications.map((item) => (
                    <li key={item.id}>
                      <Link
                        to={item.displayId ? `/service-desk/inbox?display_id=${item.displayId}` : '/service-desk/inbox'}
                        className="block py-2 hover:bg-gray-50 rounded px-1.5 transition-colors"
                        onClick={() => {
                          setNotifPopoverOpen(false);
                          usePushStore.getState().markAllRead();
                        }}
                      >
                        <bdi className="block text-xs font-semibold text-[var(--omni-text-primary)] line-clamp-1">{item.title}</bdi>
                        <bdi className="block text-[11px] text-[var(--omni-text-secondary)] line-clamp-2">{item.body}</bdi>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Contextual Help ? */}
        <button
          type="button"
          data-testid="topbar-help-btn"
          aria-label={t('topbar.helpTitle')}
          className="h-9 w-9 rounded-lg border border-[var(--omni-border)] bg-white text-[var(--omni-text-primary)] hover:bg-gray-50 inline-flex items-center justify-center cursor-pointer transition-colors"
          onClick={toggleHelpDrawer}
        >
          <HelpCircle className="h-4 w-4" />
        </button>

        {/* User Profile + Dropdown Menu [38] */}
        <OmniUserMenu />
      </div>
    </header>
  );
}
