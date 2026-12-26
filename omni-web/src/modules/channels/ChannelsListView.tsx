import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Globe,
  Instagram,
  Mail,
  MessageCircle,
  MessageSquare,
  Monitor,
  PencilLine,
  Search,
  Send,
  Smartphone,
  Sparkles,
  Unlink,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import type { ChannelDetail, ChannelKind, ChannelLimitInfo, ChannelSummary } from '@/app/api';
import { serverText } from '@/app/serverCodes';
import { CHANNEL_KIND_LIST } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

function ChannelKindIcon({
  kind,
  className,
  style,
}: {
  kind: ChannelKind;
  className?: string;
  style?: React.CSSProperties;
}) {
  switch (kind) {
    case 'messenger':
      return <Send className={className} style={style} />;
    case 'facebook_comments':
      return <MessageSquare className={className} style={style} />;
    case 'instagram_dm':
    case 'instagram_comments':
      return <Instagram className={className} style={style} />;
    case 'whatsapp_cloud':
      return <MessageCircle className={className} style={style} />;
    case 'webchat':
      return <Globe className={className} style={style} />;
    case 'email':
      return <Mail className={className} style={style} />;
  }
}

function colorForKind(kind: ChannelKind): string {
  switch (kind) {
    case 'messenger':
      return 'text-[#7C3AED]';
    case 'facebook_comments':
      return 'text-[#1877F2]';
    case 'instagram_dm':
      return 'text-[#E1306C]';
    case 'instagram_comments':
      return 'text-[#D97706]';
    case 'whatsapp_cloud':
      return 'text-[#16A34A]';
    case 'webchat':
      return 'text-[var(--omni-primary)]';
    case 'email':
      return 'text-[#475569]';
  }
}

const PER_PAGE = 10;

export function ChannelsListView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [limits, setLimits] = useState<Partial<Record<ChannelKind, ChannelLimitInfo>>>({});

  const [connectMenuOpen, setConnectMenuOpen] = useState(false);
  const connectMenuRef = useRef<HTMLDivElement | null>(null);

  const [deployModalChannel, setDeployModalChannel] = useState<ChannelDetail | null>(null);
  const [deployModalTab, setDeployModalTab] = useState<'web' | 'mobile'>('web');

  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function fetchChannels() {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.listChannels({
          q: searchQuery,
          page,
          per_page: PER_PAGE,
        });
        if (cancelled || controller.signal.aborted) return;
        setChannels(res.channels);
        setTotal(res.meta.total);
        setLimits(res.limits ?? {});
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          pushToast({ type: 'error', title: t('channels.loadFailed') });
        }
      } finally {
        if (!cancelled && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void fetchChannels();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [searchQuery, page, pushToast, t]);

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (connectMenuRef.current && !connectMenuRef.current.contains(event.target as Node)) {
        setConnectMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => {
      document.removeEventListener('click', onDocClick);
    };
  }, []);

  function limitInfoFor(kind: ChannelKind): ChannelLimitInfo {
    return limits[kind] ?? { used: 0, limit: null, limited: false };
  }

  function selectChannelKind(kind: ChannelKind): void {
    if (limitInfoFor(kind).limited) return;
    setConnectMenuOpen(false);
    void navigate(`/setup/channels/new/${kind}`);
  }

  async function toggleChannelStatus(ch: ChannelSummary): Promise<void> {
    const next = !ch.enabled;
    setChannels((prev) => prev.map((c) => (c.id === ch.id ? { ...c, enabled: next } : c)));
    try {
      await useAuthStore.getState().api.updateChannel(ch.id, { enabled: next });
      pushToast({
        type: 'success',
        title: next ? t('channels.enabledToast') : t('channels.disabledToast'),
      });
    } catch {
      setChannels((prev) => prev.map((c) => (c.id === ch.id ? { ...c, enabled: !next } : c)));
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function openDeployModal(ch: ChannelSummary, tab: 'web' | 'mobile'): Promise<void> {
    try {
      const res = await useAuthStore.getState().api.getChannel(ch.id);
      setDeployModalChannel(res.channel);
      setDeployModalTab(tab);
    } catch {
      pushToast({ type: 'error', title: t('channels.loadFailed') });
    }
  }

  async function copyText(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      pushToast({ type: 'success', title: t('app.copied') });
    } catch {
      pushToast({ type: 'info', title: t('app.copied') });
    }
  }

  return (
    <div data-testid="channels-list-view">
      {/* Top Header Card matching [13] / [47] */}
      <OmniBreadcrumbCard
        items={[{ label: t('channels.title') }]}
        actions={
          <div ref={connectMenuRef} className="relative">
            <OmniButton
              variant="primary"
              data-testid="connect-new-channel-btn"
              onClick={() => setConnectMenuOpen((v) => !v)}
            >
              <span>{t('channels.connectNew')}</span>
              <ChevronDown className="h-4 w-4" />
            </OmniButton>

            {/* [47] SELECT CHANNEL TYPE dropdown with live license limits */}
            {connectMenuOpen && (
              <div
                data-testid="connect-channel-dropdown"
                className="absolute end-0 mt-2 w-72 rounded-[10px] bg-white border border-[var(--omni-border)] shadow-xl py-2.5 z-50"
              >
                <p className="px-4 py-1.5 text-[11px] font-semibold tracking-wider uppercase text-[var(--omni-text-muted)]">
                  {t('channels.selectChannelType')}
                </p>
                {CHANNEL_KIND_LIST.map((item) => {
                  const info = limitInfoFor(item.kind);
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      data-testid={`connect-type-${item.kind}`}
                      disabled={info.limited}
                      className={clsx(
                        'w-full px-4 py-2.5 flex items-start gap-3 text-start transition-colors',
                        info.limited
                          ? 'opacity-70 cursor-not-allowed bg-slate-50/40'
                          : 'hover:bg-[#F0FDFA] cursor-pointer'
                      )}
                      onClick={() => selectChannelKind(item.kind)}
                    >
                      <span
                        className="h-8 w-8 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                        style={{ backgroundColor: item.iconBg }}
                      >
                        <ChannelKindIcon
                          kind={item.kind}
                          className="h-4 w-4"
                          style={{ color: item.badgeColor }}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium text-[var(--omni-text-primary)] leading-tight">
                          {t(item.labelKey)}
                        </span>
                        {info.limited ? (
                          <span className="mt-0.5 inline-flex items-center gap-1 text-[12px] font-medium text-[#B45309]">
                            <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" />
                            <span>
                              {t('channels.limitedBadge', {
                                used: info.used,
                                limit: info.limit,
                              })}
                            </span>
                          </span>
                        ) : (
                          <span className="mt-0.5 block text-[12px] text-[var(--omni-text-secondary)]">
                            {info.limit !== null
                              ? t('channels.availableWithQuota', {
                                  used: info.used,
                                  limit: info.limit,
                                })
                              : t('channels.availableToConnect')}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        }
      />

      {/* Counter + Search Bar matching [13] */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[18px] font-semibold text-[var(--omni-text-primary)]">
            {t('channels.title')}
          </h2>
          <span
            data-testid="channels-total-count"
            className="text-[15px] font-medium text-[var(--omni-text-secondary)]"
          >
            {total}
          </span>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="h-4 w-4 text-[var(--omni-text-muted)] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={searchQuery}
            type="search"
            data-testid="channels-search-input"
            placeholder={t('channels.searchPlaceholder')}
            className="w-full h-10 ps-10 pe-3.5 rounded-[8px] border border-[var(--omni-border)] bg-white text-sm text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
          />
        </div>
      </div>

      {/* Channels Table matching [13] */}
      <div className="rounded-[12px] bg-white border border-[var(--omni-border)] shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse" data-testid="channels-table">
            <thead>
              <tr className="bg-[var(--omni-table-header-bg)] text-[13px] font-semibold text-[var(--omni-text-secondary)]">
                <th className="px-5 py-3.5 text-start">{t('channels.colChannelName')}</th>
                <th className="px-5 py-3.5 text-center">{t('channels.colStatus')}</th>
                <th className="px-5 py-3.5 text-center">{t('channels.colPreview')}</th>
                <th className="px-5 py-3.5 text-end">{t('channels.colConfiguration')}</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[var(--omni-border)] text-[14px]">
              {!loading && channels.length === 0 && (
                <tr>
                  <td colSpan={4} className="p-8">
                    <OmniEmptyState
                      title={t('channels.emptyTitle')}
                      subtitle={t('channels.emptySubtitle')}
                    />
                  </td>
                </tr>
              )}

              {channels.map((ch) => (
                <tr
                  key={ch.id}
                  data-testid="channel-row"
                  className="hover:bg-slate-50/70 transition-colors"
                >
                  {/* Channel Name */}
                  <td className="px-5 py-4 font-medium text-[var(--omni-text-primary)]">
                    <div className="inline-flex items-center gap-2.5">
                      <ChannelKindIcon
                        kind={ch.channel_kind}
                        className={clsx('h-4 w-4 shrink-0', colorForKind(ch.channel_kind))}
                      />
                      <span>{ch.name}</span>
                    </div>
                  </td>

                  {/* Status Toggle */}
                  <td className="px-5 py-4 text-center">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ch.enabled}
                      aria-label={t('channels.toggleStatusAria', { name: ch.name })}
                      data-testid={`channel-toggle-${ch.id}`}
                      className={clsx(
                        'relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer',
                        ch.enabled ? 'bg-[var(--omni-primary)]' : 'bg-[#94A3B8]'
                      )}
                      onClick={() => void toggleChannelStatus(ch)}
                    >
                      <span
                        className={clsx(
                          'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform',
                          ch.enabled
                            ? 'translate-x-6 rtl:-translate-x-6'
                            : 'translate-x-1 rtl:-translate-x-1'
                        )}
                      />
                    </button>
                  </td>

                  {/* Preview column */}
                  <td className="px-5 py-4 text-center">
                    {ch.channel_kind === 'webchat' ? (
                      <div className="inline-flex items-center justify-center gap-2">
                        <button
                          type="button"
                          data-testid={`channel-web-chip-${ch.id}`}
                          className="inline-flex items-center gap-1 rounded-[6px] bg-[#E1F6FD] px-2.5 py-1 text-[12px] font-medium text-[var(--omni-primary)] hover:bg-[#CFF0FA] cursor-pointer"
                          onClick={() => void openDeployModal(ch, 'web')}
                        >
                          <Monitor className="h-3.5 w-3.5" />
                          <span>{t('channels.chipWeb')}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`channel-mobile-chip-${ch.id}`}
                          className="inline-flex items-center gap-1 rounded-[6px] bg-[#EEF2FF] px-2.5 py-1 text-[12px] font-medium text-[#3730A3] hover:bg-[#E0E7FF] cursor-pointer"
                          onClick={() => void openDeployModal(ch, 'mobile')}
                        >
                          <Smartphone className="h-3.5 w-3.5" />
                          <span>{t('channels.chipMobile')}</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`channel-preview-chip-${ch.id}`}
                          className="inline-flex items-center gap-1 rounded-[6px] bg-[var(--omni-tint)] px-2.5 py-1 text-[12px] font-medium text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => void navigate(`/setup/channels/${ch.id}/preview`)}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{t('channels.chipPreview')}</span>
                        </button>
                      </div>
                    ) : (
                      <span
                        dir={ch.channel_kind === 'whatsapp_cloud' ? 'ltr' : undefined}
                        className="inline-block text-[13.5px] font-medium text-[var(--omni-primary)]"
                      >
                        {ch.brand_label || ch.tag}
                      </span>
                    )}
                  </td>

                  {/* Configuration */}
                  <td className="px-5 py-4 text-end">
                    <div className="inline-flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        data-testid={`channel-edit-${ch.id}`}
                        className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
                        onClick={() => void navigate(`/setup/channels/${ch.id}/edit`)}
                      >
                        <PencilLine className="h-4 w-4" />
                        <span>{t('channels.edit')}</span>
                      </button>
                      {(ch.connection_status === 'warning' ||
                        ch.connection_status === 'disconnected') && (
                        <span
                          title={serverText(ch.last_error, t) || t('channels.reauthWarning')}
                          data-testid="channel-warning-icon"
                          className="inline-flex"
                        >
                          <AlertTriangle className="h-4 w-4 text-[#D97706]" />
                        </span>
                      )}
                      {ch.connection_status === 'disconnected' && (
                        <span
                          title={t('channels.disconnectedHint')}
                          data-testid="channel-disconnected-icon"
                          className="inline-flex"
                        >
                          <Unlink className="h-4 w-4 text-[var(--omni-danger)]" />
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {total > PER_PAGE && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--omni-border)] text-xs text-[var(--omni-text-secondary)]">
            <span>{t('channels.paginationSummary', { page, totalPages, total })}</span>
            <div className="flex items-center gap-2">
              <OmniButton
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              </OmniButton>
              <OmniButton
                variant="secondary"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </OmniButton>
            </div>
          </div>
        )}
      </div>

      {/* Quick Deploy Modal (Web / Mobile SDK) */}
      <Modal
        open={Boolean(deployModalChannel)}
        onClose={() => setDeployModalChannel(null)}
        testId="channel-deploy-modal"
        ariaLabel={deployModalChannel?.name}
        panelClassName="w-full max-w-xl rounded-[12px] bg-white border border-[var(--omni-border)] shadow-xl p-6"
      >
        {deployModalChannel && (
          <>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-[var(--omni-text-primary)]">
                {deployModalChannel.name} —{' '}
                {deployModalTab === 'web'
                  ? t('channels.deployWebTitle')
                  : t('channels.deployMobileTitle')}
              </h3>
              <button
                type="button"
                className="p-1 text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)] cursor-pointer"
                onClick={() => setDeployModalChannel(null)}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex gap-2 mb-4 border-b border-[var(--omni-border)] pb-2">
              <button
                type="button"
                className={clsx(
                  'px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer',
                  deployModalTab === 'web'
                    ? 'bg-[var(--omni-primary)] text-white'
                    : 'text-[var(--omni-text-secondary)]'
                )}
                onClick={() => setDeployModalTab('web')}
              >
                {t('channels.chipWeb')}
              </button>
              <button
                type="button"
                className={clsx(
                  'px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer',
                  deployModalTab === 'mobile'
                    ? 'bg-[var(--omni-primary)] text-white'
                    : 'text-[var(--omni-text-secondary)]'
                )}
                onClick={() => setDeployModalTab('mobile')}
              >
                {t('channels.chipMobile')}
              </button>
            </div>

            {deployModalTab === 'web' && deployModalChannel.deploy ? (
              <div>
                <pre className="rounded-lg bg-slate-900 text-slate-100 p-4 text-xs overflow-x-auto font-mono">
                  {deployModalChannel.deploy.web_snippet}
                </pre>
                <div className="mt-4 flex justify-end gap-2">
                  <OmniButton
                    variant="secondary"
                    onClick={() => void copyText(deployModalChannel.deploy!.web_snippet)}
                  >
                    <Copy className="h-4 w-4" />
                    <span>{t('channels.copySnippet')}</span>
                  </OmniButton>
                </div>
              </div>
            ) : deployModalChannel.deploy ? (
              <div className="space-y-3 text-xs">
                <div>
                  <p className="font-semibold text-[var(--omni-text-primary)] mb-1">
                    {t('channels.mobileWebviewUrl')}
                  </p>
                  <code className="block rounded-lg bg-slate-100 p-3 break-all">
                    {deployModalChannel.deploy.mobile_sdk.webview_url}
                  </code>
                </div>
                <p className="text-[var(--omni-text-secondary)]">
                  {deployModalChannel.deploy.mobile_sdk.ios_swift_hint}
                </p>
                <p className="text-[var(--omni-text-secondary)]">
                  {deployModalChannel.deploy.mobile_sdk.android_kotlin_hint}
                </p>
                <div className="flex justify-end">
                  <OmniButton
                    variant="secondary"
                    onClick={() =>
                      void copyText(deployModalChannel.deploy!.mobile_sdk.webview_url)
                    }
                  >
                    <Copy className="h-4 w-4" />
                    <span>{t('channels.copyUrl')}</span>
                  </OmniButton>
                </div>
              </div>
            ) : null}
          </>
        )}
      </Modal>
    </div>
  );
}
