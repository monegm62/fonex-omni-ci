import { useEffect, useState, type ChangeEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  AlertTriangle,
  ChevronDown,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Hash,
  MessageSquareReply,
  Move,
  Palette,
  RefreshCw,
  Send,
  Settings,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniCard } from '@/design-system/OmniCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniLogo } from '@/design-system/OmniLogo';
import { WebchatLivePreview } from '@/modules/channels/WebchatLivePreview';
import { MutedPostsCard } from '@/modules/socialPost/MutedPostsCard';
import { InactivityCard } from '@/modules/channels/InactivityCard';
import { CatalogueCard } from '@/modules/catalogue/CatalogueCard';
import { QualityBadge } from '@/modules/campaigns/QualityBadge';
import { WhatsappSendingCard } from '@/modules/channels/WhatsappSendingCard';
import {
  ApiError,
  type ChannelDetail,
  type LanguageSettings,
  type SocialCommentItem,
  type WebchatWidgetSettings,
} from '@/app/api';
import { errorText } from '@/app/serverCodes';
import { APP_SECRET_REGEX, defaultWebchatSettings, TAG_REGEX } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

interface ChannelEditForm {
  name: string;
  tag: string;
  brand_label: string;
  enabled: boolean;
  banner_url: string | null;
  website_url: string;
  api_key: string;
  app_secret: string;
  page_access_token: string;
  access_token: string;
}

type AccordionSection = 'appearance' | 'position' | 'security' | 'advanced' | 'deploy';

export function ChannelEditView() {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [channel, setChannel] = useState<ChannelDetail | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'settings'>(
    searchParams.get('tab') === 'settings' ? 'settings' : 'overview'
  );
  const [openSection, setOpenSection] = useState<AccordionSection | null>('appearance');
  const [deploySubTab, setDeploySubTab] = useState<'web' | 'mobile'>('web');
  const [newlyRotatedHmac, setNewlyRotatedHmac] = useState('');

  const [langSettings, setLangSettings] = useState<LanguageSettings | null>(null);
  const [comments, setComments] = useState<SocialCommentItem[]>([]);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});

  const [form, setForm] = useState<ChannelEditForm>({
    name: '',
    tag: '',
    brand_label: '',
    enabled: true,
    banner_url: null,
    website_url: '',
    api_key: '',
    app_secret: '',
    page_access_token: '',
    access_token: '',
  });
  const [widgetSettings, setWidgetSettings] = useState<WebchatWidgetSettings>(() =>
    defaultWebchatSettings()
  );

  const tagInvalid = form.tag.length > 0 && !TAG_REGEX.test(form.tag);
  // Empty keeps the stored secret.
  const secretInvalid =
    form.app_secret.trim().length > 0 && !APP_SECRET_REGEX.test(form.app_secret.trim());
  const isWebchat = channel?.channel_kind === 'webchat';
  const isCommentChannel =
    channel?.channel_kind === 'facebook_comments' ||
    channel?.channel_kind === 'instagram_comments';
  // Channels whose callback address and verify token the admin types into the Meta app.
  const isMetaChannel =
    isCommentChannel || channel?.channel_kind === 'messenger' || channel?.channel_kind === 'instagram_dm';

  function hydrateFromChannel(ch: ChannelDetail): void {
    setChannel(ch);
    setForm({
      name: ch.name,
      tag: ch.tag,
      brand_label: ch.brand_label ?? '',
      enabled: ch.enabled,
      banner_url: ch.banner_url,
      website_url: String(ch.channel_details?.website_url ?? ''),
      api_key: '',
      app_secret: '',
      page_access_token: '',
      access_token: '',
    });
    if (ch.widget_settings) {
      setWidgetSettings(JSON.parse(JSON.stringify(ch.widget_settings)) as WebchatWidgetSettings);
    } else {
      setWidgetSettings(defaultWebchatSettings(ch.name));
    }
    setDirty(false);
  }

  useEffect(() => {
    let cancelled = false;

    async function loadData(): Promise<void> {
      setLoading(true);
      try {
        const api = useAuthStore.getState().api;
        const [chRes, langRes] = await Promise.all([
          api.getChannel(id),
          api.getLanguageSettings().catch(() => null),
        ]);
        if (cancelled) return;
        hydrateFromChannel(chRes.channel);
        if (langRes) setLangSettings(langRes.language_settings);

        if (
          chRes.channel.channel_kind === 'facebook_comments' ||
          chRes.channel.channel_kind === 'instagram_comments'
        ) {
          const cRes = await api.listChannelComments(id);
          if (!cancelled) setComments(cRes.comments);
        }
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('channels.loadFailed') });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadData();
    return () => {
      cancelled = true;
    };
  }, [id, pushToast, t]);

  function updateForm<K extends keyof ChannelEditForm>(key: K, value: ChannelEditForm[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  }

  function updateAppearance<K extends keyof WebchatWidgetSettings['appearance']>(
    key: K,
    value: WebchatWidgetSettings['appearance'][K]
  ): void {
    setWidgetSettings((prev) => ({
      ...prev,
      appearance: { ...prev.appearance, [key]: value },
    }));
    setDirty(true);
  }

  function updatePosition<K extends keyof WebchatWidgetSettings['position']>(
    key: K,
    value: WebchatWidgetSettings['position'][K]
  ): void {
    setWidgetSettings((prev) => ({
      ...prev,
      position: { ...prev.position, [key]: value },
    }));
    setDirty(true);
  }

  function updateSecurity<K extends keyof WebchatWidgetSettings['security']>(
    key: K,
    value: WebchatWidgetSettings['security'][K]
  ): void {
    setWidgetSettings((prev) => ({
      ...prev,
      security: { ...prev.security, [key]: value },
    }));
    setDirty(true);
  }

  function updateAdvanced<K extends keyof WebchatWidgetSettings['advanced']>(
    key: K,
    value: WebchatWidgetSettings['advanced'][K]
  ): void {
    setWidgetSettings((prev) => ({
      ...prev,
      advanced: { ...prev.advanced, [key]: value },
    }));
    setDirty(true);
  }

  function toggleSection(sec: AccordionSection): void {
    setOpenSection((prev) => (prev === sec ? null : sec));
  }

  function handleBannerUpload(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      updateForm('banner_url', String(reader.result ?? ''));
    };
    reader.readAsDataURL(file);
  }

  function togglePreChatField(field: string): void {
    setWidgetSettings((prev) => {
      const exists = prev.advanced.pre_chat_fields.includes(field);
      const next = exists
        ? prev.advanced.pre_chat_fields.filter((f) => f !== field)
        : [...prev.advanced.pre_chat_fields, field];
      return {
        ...prev,
        advanced: { ...prev.advanced, pre_chat_fields: next },
      };
    });
    setDirty(true);
  }

  async function handleSave(): Promise<void> {
    if (!channel || tagInvalid || secretInvalid) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        tag: form.tag.trim(),
        brand_label: form.brand_label.trim(),
        enabled: form.enabled,
        banner_url: form.banner_url,
      };
      if (isWebchat) {
        payload.website_url = form.website_url.trim();
        payload.widget_settings = widgetSettings;
      }
      if (form.api_key.trim()) payload.api_key = form.api_key.trim();
      if (form.app_secret.trim()) payload.app_secret = form.app_secret.trim();
      if (form.page_access_token.trim()) payload.page_access_token = form.page_access_token.trim();
      if (form.access_token.trim()) payload.access_token = form.access_token.trim();

      const res = await useAuthStore.getState().api.updateChannel(channel.id, payload);
      hydrateFromChannel(res.channel);
      pushToast({ type: 'success', title: t('channels.savedToast') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: err instanceof ApiError ? errorText(err, t) : t('accountSettings.saveFailedToast'),
      });
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard(): void {
    if (channel) hydrateFromChannel(channel);
  }

  async function handleRotateHmac(): Promise<void> {
    if (!channel) return;
    try {
      const res = await useAuthStore.getState().api.rotateChannelHmac(channel.id);
      setNewlyRotatedHmac(res.hmac_token);
      hydrateFromChannel(res.channel);
      pushToast({ type: 'success', title: t('channels.hmacRotatedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleSyncTemplates(): Promise<void> {
    if (!channel) return;
    try {
      await useAuthStore.getState().api.syncWhatsappTemplates(channel.id);
      pushToast({ type: 'success', title: t('channels.templatesSyncQueued') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleSubscribeWebhook(): Promise<void> {
    if (!channel || subscribing) return;
    setSubscribing(true);
    try {
      const { channel: updated } = await useAuthStore.getState().api.subscribeWhatsappWebhook(channel.id);
      setChannel(updated);
      if (!updated.channel_details?.webhook_error) {
        pushToast({ type: 'success', title: t(isMetaChannel ? 'metaSafety.webhookSubscribed' : 'channels.webhookSubscribed') });
      }
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSubscribing(false);
    }
  }

  async function handleDeleteChannel(): Promise<void> {
    if (!channel) return;
    try {
      await useAuthStore.getState().api.deleteChannel(channel.id);
      pushToast({ type: 'success', title: t('channels.deletedToast') });
      void navigate('/setup/channels');
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleCommentReply(comment: SocialCommentItem, asDm: boolean): Promise<void> {
    const msg = (replyDrafts[comment.id] ?? '').trim();
    if (!msg) return;
    try {
      const api = useAuthStore.getState().api;
      if (asDm) {
        await api.replySocialCommentDm(comment.id, msg);
        setComments((prev) =>
          prev.map((c) =>
            c.id === comment.id ? { ...c, dm_replied_at: new Date().toISOString() } : c
          )
        );
        pushToast({ type: 'success', title: t('channels.commentDmSent') });
      } else {
        await api.replySocialComment(comment.id, msg);
        pushToast({ type: 'success', title: t('channels.commentReplySent') });
      }
      setReplyDrafts((prev) => ({ ...prev, [comment.id]: '' }));
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleToggleHideComment(comment: SocialCommentItem): Promise<void> {
    try {
      const res = await useAuthStore.getState().api.toggleHideSocialComment(comment.id);
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, is_hidden: res.is_hidden } : c))
      );
      pushToast({ type: 'success', title: t('channels.commentUpdated') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function handleDeleteComment(comment: SocialCommentItem): Promise<void> {
    try {
      await useAuthStore.getState().api.deleteSocialComment(comment.id);
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, is_deleted: true } : c))
      );
      pushToast({ type: 'success', title: t('channels.commentDeleted') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    }
  }

  async function copyText(val: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(val);
      pushToast({ type: 'success', title: t('app.copied') });
    } catch {
      pushToast({ type: 'info', title: t('app.copied') });
    }
  }

  const webhookError = channel?.channel_details?.webhook_error as string | null | undefined;

  const appCallbackUrl = channel?.channel_details?.app_callback_url as string | null | undefined;

  return (
    <div data-testid="channel-edit-view">
      {/* Top Breadcrumb Card matching [34] / [35] */}
      <OmniBreadcrumbCard
        items={[
          { label: t('channels.breadcrumbChannel'), to: '/setup/channels' },
          { label: t('channels.editHeading', { name: form.name || '...' }) },
        ]}
        actions={
          <div className="flex items-center gap-3">
            {isWebchat && channel && (
              <button
                type="button"
                data-testid="preview-chat-widget-btn"
                className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--omni-primary)] hover:underline cursor-pointer"
                onClick={() => void navigate(`/setup/channels/${channel.id}/preview`)}
              >
                <span>{t('channels.previewChatWidget')}</span>
                <ExternalLink className="h-4 w-4" />
              </button>
            )}

            {channel?.channel_kind === 'whatsapp_cloud' && (
              <OmniButton
                variant="secondary"
                data-testid="sync-wa-templates-btn"
                onClick={() => void handleSyncTemplates()}
              >
                <RefreshCw className="h-4 w-4" />
                <span>{t('channels.syncTemplates')}</span>
              </OmniButton>
            )}

            {channel && (
              <OmniButton
                variant="secondary"
                className="text-[var(--omni-danger-dark)]!"
                data-testid="delete-channel-btn"
                onClick={() => void handleDeleteChannel()}
              >
                <Trash2 className="h-4 w-4" />
                <span>{t('channels.deleteChannel')}</span>
              </OmniButton>
            )}
          </div>
        }
      />

      {!loading && channel && webhookError && (
        <div role="alert" className="omni-card mb-4 flex flex-wrap items-center gap-3 p-4 text-sm font-medium">
          <AlertTriangle size={18} aria-hidden="true" className="text-[var(--omni-warning)]" />
          <span className="me-auto">
            {isMetaChannel && webhookError !== 'address_not_public'
              ? t(`metaSafety.webhookError.${webhookError === 'not_subscribed' ? webhookError : 'refused'}`)
              : t(`channels.webhookError.${['address_not_public', 'not_subscribed', 'no_signed_event'].includes(webhookError) ? webhookError : 'refused'}`)}
          </span>
          <OmniButton variant="secondary" disabled={subscribing} onClick={() => void handleSubscribeWebhook()}>
            {t('channels.webhookRetry')}
          </OmniButton>
        </div>
      )}

      {!loading && channel && appCallbackUrl && (
        <div data-testid="app-webhook-warning" className="omni-card mb-4 flex items-center gap-3 p-4 text-sm font-medium">
          <AlertTriangle size={18} aria-hidden="true" className="text-[var(--omni-warning)]" />
          {t('channels.appWebhook.missing')}
          <InfoTip text={t('channels.appWebhook.help', { url: appCallbackUrl })} />
        </div>
      )}

      {!loading && channel && (
        <OmniCard>
          {/* Underline Tabs matching [34] / [35] for Webchat */}
          {isWebchat && (
            <div className="flex items-center gap-7 border-b border-[var(--omni-border)] mb-6">
              <button
                type="button"
                data-testid="webchat-tab-overview"
                className={clsx(
                  'pb-3 text-[15px] font-semibold border-b-2 transition-colors cursor-pointer',
                  activeTab === 'overview'
                    ? 'border-[var(--omni-primary)] text-[var(--omni-text-primary)]'
                    : 'border-transparent text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)]'
                )}
                onClick={() => setActiveTab('overview')}
              >
                {t('channels.tabOverview')}
              </button>
              <button
                type="button"
                data-testid="webchat-tab-settings"
                className={clsx(
                  'pb-3 text-[15px] font-semibold border-b-2 transition-colors cursor-pointer',
                  activeTab === 'settings'
                    ? 'border-[var(--omni-primary)] text-[var(--omni-text-primary)]'
                    : 'border-transparent text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)]'
                )}
                onClick={() => setActiveTab('settings')}
              >
                {t('channels.tabSettings')}
              </button>
            </div>
          )}

          {/* WEBCHAT OVERVIEW TAB matching [34] */}
          {isWebchat && activeTab === 'overview' && (
            <div
              data-testid="webchat-overview-panel"
              className="grid grid-cols-1 lg:grid-cols-12 gap-8"
            >
              <div className="lg:col-span-6 space-y-6">
                <div>
                  <div className="mb-2 flex items-center gap-1">
                    <label htmlFor="channel-edit-field-name" className="text-[14px] font-semibold text-[var(--omni-text-primary)]">
                      {t('channels.fieldName')}
                    </label>
                    <InfoTip text={t('channels.fieldNameHint')} />
                  </div>
                  <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
                    <span className="px-3.5 text-[var(--omni-text-muted)] border-e border-[var(--omni-border)]">
                      <Globe className="h-4 w-4" />
                    </span>
                    <input id="channel-edit-field-name"
                      value={form.name}
                      data-testid="edit-channel-name"
                      type="text"
                      className="flex-1 h-full px-3.5 text-sm focus:outline-none"
                      onChange={(e) => updateForm('name', e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center gap-1">
                    <label htmlFor="channel-edit-field-tag" className="text-[14px] font-semibold text-[var(--omni-text-primary)]">
                      {t('channels.fieldTag')}
                    </label>
                    <InfoTip text={[t('channels.tagHintDashboard'), t('channels.tagHintNoSpaces'), t('channels.tagHintHidden')].join(' ')} />
                  </div>
                  <div
                    className={clsx(
                      'flex items-center h-11 rounded-[8px] border bg-white overflow-hidden',
                      tagInvalid
                        ? 'border-[var(--omni-danger)]'
                        : 'border-[var(--omni-border)] focus-within:border-[var(--omni-primary)]'
                    )}
                  >
                    <span className="px-3.5 text-[var(--omni-text-muted)] border-e border-[var(--omni-border)]">
                      <Hash className="h-4 w-4" />
                    </span>
                    <input id="channel-edit-field-tag"
                      value={form.tag}
                      data-testid="edit-channel-tag"
                      type="text"
                      className="flex-1 h-full px-3.5 text-sm focus:outline-none"
                      onChange={(e) => updateForm('tag', e.target.value)}
                    />
                  </div>
                  {tagInvalid && (
                    <p
                      className="mt-1.5 text-xs text-[var(--omni-danger)]"
                      data-testid="tag-error-msg"
                    >
                      {t('channels.tagInvalidError')}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="channel-edit-field-website-url" className="block text-[14px] font-semibold text-[var(--omni-text-primary)] mb-2">
                    {t('channels.fieldWebsiteUrl')}
                  </label>
                  <input id="channel-edit-field-website-url"
                    value={form.website_url}
                    type="url"
                    dir="ltr"
                    className="w-full h-11 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                    onChange={(e) => updateForm('website_url', e.target.value)}
                  />
                </div>
              </div>

              {/* Right: Channel Banner (Optional) matching [34] */}
              <div className="lg:col-span-6">
                <label htmlFor="channel-edit-channel-banner" className="block text-[14px] font-semibold text-[var(--omni-text-primary)] mb-2">
                  {t('channels.channelBanner')}{' '}
                  <span className="italic font-normal text-[var(--omni-text-secondary)]">
                    ({t('channels.optional')})
                  </span>
                </label>
                <div className="relative rounded-[12px] border border-[var(--omni-border)] bg-[#F8FAFC] min-h-[240px] flex flex-col items-center justify-center p-6">
                  {form.banner_url && (
                    <button
                      type="button"
                      data-testid="remove-banner-btn"
                      className="absolute top-3 end-3 h-7 w-7 rounded-full bg-[var(--omni-danger)] text-white flex items-center justify-center shadow-xs hover:opacity-90 cursor-pointer"
                      aria-label={t('channels.removeBanner')}
                      onClick={() => updateForm('banner_url', null)}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}

                  {form.banner_url ? (
                    <img
                      src={form.banner_url}
                      alt="Channel banner"
                      className="h-36 w-36 rounded-full object-cover shadow-sm border border-white"
                    />
                  ) : (
                    <div className="h-36 w-36 rounded-full bg-[var(--omni-primary)] flex items-center justify-center shadow-sm">
                      <OmniLogo variant="light" compact />
                    </div>
                  )}

                  <label className="mt-4 inline-flex items-center gap-2 rounded-[6px] border border-[var(--omni-border)] bg-white px-3.5 py-2 text-xs font-medium text-[var(--omni-text-primary)] hover:bg-slate-50 cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{t('channels.uploadBanner')}</span>
                    <input id="channel-edit-channel-banner"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={handleBannerUpload}
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* WEBCHAT SETTINGS TAB matching [35] */}
          {isWebchat && activeTab === 'settings' && (
            <div
              data-testid="webchat-settings-panel"
              className="grid grid-cols-1 lg:grid-cols-12 gap-7"
            >
              <div className="lg:col-span-7 space-y-3.5">
                <div>
                  <h2 className="flex items-center gap-1 text-[18px] font-bold text-[var(--omni-text-primary)]">
                    {t('channels.styleYourWebchat')}
                    <InfoTip text={t('channels.styleYourWebchatSubtitle')} />
                  </h2>
                </div>

                {/* Section 1: Appearance */}
                <div className="rounded-[10px] border border-[var(--omni-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="accordion-appearance"
                    className="w-full px-4 py-3.5 bg-[var(--omni-tint-strong)] flex items-center justify-between text-[15px] font-semibold text-[var(--omni-text-primary)] cursor-pointer"
                    onClick={() => toggleSection('appearance')}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Palette className="h-4 w-4 text-[var(--omni-primary)]" />
                      <span>{t('channels.secAppearance')}</span>
                    </span>
                    <ChevronDown
                      className={clsx(
                        'h-4 w-4 transition-transform',
                        openSection === 'appearance' && 'rotate-180'
                      )}
                    />
                  </button>
                  {openSection === 'appearance' && (
                    <div className="p-4 space-y-4 bg-white">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="channel-edit-primary-color" className="block text-xs font-semibold mb-1">
                            {t('channels.primaryColor')}
                          </label>
                          <div className="flex items-center gap-2">
                            <input id="channel-edit-primary-color"
                              value={widgetSettings.appearance.primary_color}
                              type="color"
                              className="h-9 w-12 rounded border border-[var(--omni-border)]"
                              onChange={(e) => updateAppearance('primary_color', e.target.value)}
                            />
                            <input
                              aria-label={t('channels.primaryColor')}
                              value={widgetSettings.appearance.primary_color}
                              type="text"
                              className="flex-1 h-9 px-3 rounded border border-[var(--omni-border)] text-xs font-mono"
                              onChange={(e) => updateAppearance('primary_color', e.target.value)}
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="channel-edit-bubble-color" className="block text-xs font-semibold mb-1">
                            {t('channels.bubbleColor')}
                          </label>
                          <div className="flex items-center gap-2">
                            <input id="channel-edit-bubble-color"
                              value={widgetSettings.appearance.bubble_color}
                              type="color"
                              className="h-9 w-12 rounded border border-[var(--omni-border)]"
                              onChange={(e) => updateAppearance('bubble_color', e.target.value)}
                            />
                            <input
                              aria-label={t('channels.bubbleColor')}
                              value={widgetSettings.appearance.bubble_color}
                              type="text"
                              className="flex-1 h-9 px-3 rounded border border-[var(--omni-border)] text-xs font-mono"
                              onChange={(e) => updateAppearance('bubble_color', e.target.value)}
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="channel-edit-header-title" className="block text-xs font-semibold mb-1">
                            {t('channels.headerTitle')}
                          </label>
                          <input id="channel-edit-header-title"
                            value={widgetSettings.appearance.header_title}
                            data-testid="widget-header-title-input"
                            type="text"
                            className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                            onChange={(e) => updateAppearance('header_title', e.target.value)}
                          />
                        </div>
                        <div>
                          <label htmlFor="channel-edit-welcome-tagline" className="block text-xs font-semibold mb-1">
                            {t('channels.welcomeTagline')}
                          </label>
                          <input id="channel-edit-welcome-tagline"
                            value={widgetSettings.appearance.welcome_tagline}
                            type="text"
                            className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                            onChange={(e) => updateAppearance('welcome_tagline', e.target.value)}
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="channel-edit-welcome-message" className="block text-xs font-semibold mb-1">
                          {t('channels.welcomeMessage')}
                        </label>
                        <textarea id="channel-edit-welcome-message"
                          value={widgetSettings.appearance.welcome_message}
                          rows={2}
                          className="w-full p-2.5 rounded border border-[var(--omni-border)] text-sm"
                          onChange={(e) => updateAppearance('welcome_message', e.target.value)}
                        />
                      </div>
                      <div className="flex flex-wrap gap-6 pt-1 text-sm">
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.appearance.show_powered_by}
                            type="checkbox"
                            onChange={(e) =>
                              updateAppearance('show_powered_by', e.target.checked)
                            }
                          />
                          <span>{t('channels.showPoweredBy')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.appearance.show_banner}
                            type="checkbox"
                            onChange={(e) => updateAppearance('show_banner', e.target.checked)}
                          />
                          <span>{t('channels.showBanner')}</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Section 2: Position */}
                <div className="rounded-[10px] border border-[var(--omni-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="accordion-position"
                    className="w-full px-4 py-3.5 bg-[var(--omni-tint-strong)] flex items-center justify-between text-[15px] font-semibold text-[var(--omni-text-primary)] cursor-pointer"
                    onClick={() => toggleSection('position')}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Move className="h-4 w-4 text-[var(--omni-primary)]" />
                      <span>{t('channels.secPosition')}</span>
                    </span>
                    <ChevronDown
                      className={clsx(
                        'h-4 w-4 transition-transform',
                        openSection === 'position' && 'rotate-180'
                      )}
                    />
                  </button>
                  {openSection === 'position' && (
                    <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4 bg-white">
                      <div>
                        <label htmlFor="channel-edit-widget-side" className="block text-xs font-semibold mb-1">
                          {t('channels.widgetSide')}
                        </label>
                        <select id="channel-edit-widget-side"
                          value={widgetSettings.position.side}
                          className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                          onChange={(e) =>
                            updatePosition('side', e.target.value as 'left' | 'right')
                          }
                        >
                          <option value="left">{t('channels.bottomLeft')}</option>
                          <option value="right">{t('channels.bottomRight')}</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor="channel-edit-z-index" className="block text-xs font-semibold mb-1">
                          {t('channels.zIndex')}
                        </label>
                        <input id="channel-edit-z-index"
                          value={widgetSettings.position.z_index}
                          type="number"
                          className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                          onChange={(e) => updatePosition('z_index', Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label htmlFor="channel-edit-side-spacing" className="block text-xs font-semibold mb-1">
                          {t('channels.sideSpacing')}
                        </label>
                        <input id="channel-edit-side-spacing"
                          value={widgetSettings.position.side_spacing}
                          type="number"
                          className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                          onChange={(e) => updatePosition('side_spacing', Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label htmlFor="channel-edit-bottom-spacing" className="block text-xs font-semibold mb-1">
                          {t('channels.bottomSpacing')}
                        </label>
                        <input id="channel-edit-bottom-spacing"
                          value={widgetSettings.position.bottom_spacing}
                          type="number"
                          className="w-full h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                          onChange={(e) => updatePosition('bottom_spacing', Number(e.target.value))}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Section 3: Security */}
                <div className="rounded-[10px] border border-[var(--omni-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="accordion-security"
                    className="w-full px-4 py-3.5 bg-[var(--omni-tint-strong)] flex items-center justify-between text-[15px] font-semibold text-[var(--omni-text-primary)] cursor-pointer"
                    onClick={() => toggleSection('security')}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Shield className="h-4 w-4 text-[var(--omni-primary)]" />
                      <span>{t('channels.secSecurity')}</span>
                    </span>
                    <ChevronDown
                      className={clsx(
                        'h-4 w-4 transition-transform',
                        openSection === 'security' && 'rotate-180'
                      )}
                    />
                  </button>
                  {openSection === 'security' && (
                    <div className="p-4 space-y-4 bg-white">
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="flex items-center gap-1">
                            <label htmlFor="channel-edit-allowed-domains" className="text-xs font-semibold">
                              {t('channels.allowedDomains')}
                            </label>
                            <InfoTip text={t('channels.allowedDomainsHint')} />
                          </span>
                          {!widgetSettings.security.allowed_domains.trim() && (
                            <span
                              data-testid="empty-allowed-domains-warning"
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--omni-badge-warning-bg)] border border-amber-200 px-2.5 py-0.5 text-[11px] font-medium text-[#B54708]"
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{t('channels.emptyAllowedDomainsWarning')}</span>
                            </span>
                          )}
                        </div>
                        <textarea id="channel-edit-allowed-domains"
                          value={widgetSettings.security.allowed_domains}
                          data-testid="widget-allowed-domains"
                          rows={3}
                          placeholder={'shop.demo.local\n*.storefront.demo'}
                          className="w-full p-2.5 rounded border border-[var(--omni-border)] text-xs font-mono"
                          onChange={(e) => updateSecurity('allowed_domains', e.target.value)}
                        />
                        {!widgetSettings.security.allowed_domains.trim() && (
                          <p
                            data-testid="empty-allowed-domains-hint"
                            className="mt-1 text-xs text-[#B54708]"
                          >
                            {t('channels.emptyAllowedDomainsHint')}
                          </p>
                        )}
                      </div>
                      <label className="inline-flex items-center gap-2 text-sm font-medium">
                        <input
                          checked={widgetSettings.security.hmac_mandatory}
                          data-testid="widget-hmac-toggle"
                          type="checkbox"
                          onChange={(e) => updateSecurity('hmac_mandatory', e.target.checked)}
                        />
                        <span>{t('channels.requireHmac')}</span>
                      </label>
                      <div className="rounded-lg bg-slate-50 border border-[var(--omni-border)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-semibold">{t('channels.hmacSecretLabel')}: </span>
                          <code className="font-mono">
                            {newlyRotatedHmac ||
                              String(channel.channel_details?.hmac_token_masked ?? '') ||
                              '****'}
                          </code>
                        </div>
                        <div className="flex items-center gap-2">
                          {newlyRotatedHmac && (
                            <OmniButton
                              variant="secondary"
                              onClick={() => void copyText(newlyRotatedHmac)}
                            >
                              <Copy className="h-3.5 w-3.5" />
                              <span>{t('channels.copySecret')}</span>
                            </OmniButton>
                          )}
                          <OmniButton
                            variant="secondary"
                            data-testid="rotate-hmac-btn"
                            onClick={() => void handleRotateHmac()}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>{t('channels.rotateHmac')}</span>
                          </OmniButton>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Section 4: Advanced */}
                <div className="rounded-[10px] border border-[var(--omni-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="accordion-advanced"
                    className="w-full px-4 py-3.5 bg-[var(--omni-tint-strong)] flex items-center justify-between text-[15px] font-semibold text-[var(--omni-text-primary)] cursor-pointer"
                    onClick={() => toggleSection('advanced')}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Settings className="h-4 w-4 text-[var(--omni-primary)]" />
                      <span>{t('channels.secAdvanced')}</span>
                    </span>
                    <ChevronDown
                      className={clsx(
                        'h-4 w-4 transition-transform',
                        openSection === 'advanced' && 'rotate-180'
                      )}
                    />
                  </button>
                  {openSection === 'advanced' && (
                    <div className="p-4 space-y-3 bg-white text-sm">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.enable_attachments}
                            type="checkbox"
                            onChange={(e) =>
                              updateAdvanced('enable_attachments', e.target.checked)
                            }
                          />
                          <span>{t('channels.enableAttachments')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.enable_emoji_picker}
                            type="checkbox"
                            onChange={(e) =>
                              updateAdvanced('enable_emoji_picker', e.target.checked)
                            }
                          />
                          <span>{t('channels.enableEmoji')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.enable_language_selector}
                            type="checkbox"
                            onChange={(e) =>
                              updateAdvanced('enable_language_selector', e.target.checked)
                            }
                          />
                          <span>{t('channels.enableLanguageSelector')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.enable_pre_chat_form}
                            type="checkbox"
                            onChange={(e) =>
                              updateAdvanced('enable_pre_chat_form', e.target.checked)
                            }
                          />
                          <span>{t('channels.enablePreChatForm')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.allow_mobile_webview}
                            type="checkbox"
                            onChange={(e) =>
                              updateAdvanced('allow_mobile_webview', e.target.checked)
                            }
                          />
                          <span>{t('channels.allowMobileWebview')}</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            checked={widgetSettings.advanced.enable_sound}
                            type="checkbox"
                            onChange={(e) => updateAdvanced('enable_sound', e.target.checked)}
                          />
                          <span>{t('channels.enableSound')}</span>
                        </label>
                      </div>
                      {widgetSettings.advanced.enable_pre_chat_form && (
                        <div className="pt-2 border-t border-[var(--omni-border)]">
                          <p className="text-xs font-semibold mb-2">
                            {t('channels.preChatFields')}
                          </p>
                          <div className="flex gap-4 text-xs">
                            {(['name', 'email', 'phone'] as const).map((f) => (
                              <label key={f} className="inline-flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  checked={widgetSettings.advanced.pre_chat_fields.includes(f)}
                                  onChange={() => togglePreChatField(f)}
                                />
                                <span className="capitalize">{f}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Section 5: Deploy */}
                <div className="rounded-[10px] border border-[var(--omni-border)] overflow-hidden">
                  <button
                    type="button"
                    data-testid="accordion-deploy"
                    className="w-full px-4 py-3.5 bg-[var(--omni-tint-strong)] flex items-center justify-between text-[15px] font-semibold text-[var(--omni-text-primary)] cursor-pointer"
                    onClick={() => toggleSection('deploy')}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Code2 className="h-4 w-4 text-[var(--omni-primary)]" />
                      <span>{t('channels.secDeploy')}</span>
                    </span>
                    <ChevronDown
                      className={clsx(
                        'h-4 w-4 transition-transform',
                        openSection === 'deploy' && 'rotate-180'
                      )}
                    />
                  </button>
                  {openSection === 'deploy' && channel.deploy && (
                    <div className="p-4 space-y-3 bg-white">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={clsx(
                            'px-3 py-1.5 rounded text-xs font-semibold cursor-pointer',
                            deploySubTab === 'web'
                              ? 'bg-[var(--omni-primary)] text-white'
                              : 'bg-slate-100 text-[var(--omni-text-secondary)]'
                          )}
                          onClick={() => setDeploySubTab('web')}
                        >
                          {t('channels.chipWeb')}
                        </button>
                        <button
                          type="button"
                          className={clsx(
                            'px-3 py-1.5 rounded text-xs font-semibold cursor-pointer',
                            deploySubTab === 'mobile'
                              ? 'bg-[var(--omni-primary)] text-white'
                              : 'bg-slate-100 text-[var(--omni-text-secondary)]'
                          )}
                          onClick={() => setDeploySubTab('mobile')}
                        >
                          {t('channels.chipMobile')}
                        </button>
                      </div>
                      {deploySubTab === 'web' ? (
                        <div>
                          <pre
                            data-testid="web-embed-snippet"
                            className="rounded-lg bg-slate-900 text-slate-100 p-3.5 text-xs overflow-x-auto font-mono"
                          >
                            {channel.deploy.web_snippet}
                          </pre>
                          <div className="mt-2.5 flex justify-end">
                            <OmniButton
                              variant="secondary"
                              onClick={() => void copyText(channel.deploy!.web_snippet)}
                            >
                              <Copy className="h-3.5 w-3.5" />
                              <span>{t('channels.copySnippet')}</span>
                            </OmniButton>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2 text-xs">
                          <p className="font-semibold">{t('channels.mobileWebviewUrl')}</p>
                          <code className="block rounded bg-slate-100 p-2.5 break-all">
                            {channel.deploy.mobile_sdk.webview_url}
                          </code>
                          <p className="text-[var(--omni-text-secondary)]">
                            {channel.deploy.mobile_sdk.ios_swift_hint}
                          </p>
                          <p className="text-[var(--omni-text-secondary)]">
                            {channel.deploy.mobile_sdk.android_kotlin_hint}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right: Live Interactive Widget Preview matching [35] */}
              <div className="lg:col-span-5">
                <h3 className="text-[16px] font-bold text-[var(--omni-text-primary)] mb-3">
                  {t('channels.livePreviewTitle')}
                </h3>
                <WebchatLivePreview
                  channelName={form.name}
                  websiteToken={channel.website_token || ''}
                  bannerUrl={form.banner_url}
                  settings={widgetSettings}
                  supportedLocales={langSettings?.supported_locales}
                  defaultLocale={langSettings?.default_locale}
                  allowLanguageChoice={langSettings?.allow_user_language_choice}
                  autoReplyTexts={langSettings?.auto_reply_texts}
                />
              </div>
            </div>
          )}

          {/* NON-WEBCHAT EDIT PANEL */}
          {!isWebchat && (
            <div className="space-y-6">
              <dl className="text-sm empty:hidden">
                <QualityBadge rating={channel.channel_details?.quality_rating as string | null | undefined} className="flex items-center gap-2" />
              </dl>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label htmlFor="channel-edit-field-name-2" className="block text-sm font-semibold mb-1.5">
                    {t('channels.fieldName')}
                  </label>
                  <input id="channel-edit-field-name-2"
                    value={form.name}
                    type="text"
                    className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateForm('name', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-edit-field-tag-2" className="block text-sm font-semibold mb-1.5">
                    {t('channels.fieldTag')}
                  </label>
                  <input id="channel-edit-field-tag-2"
                    value={form.tag}
                    type="text"
                    className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateForm('tag', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-edit-field-brand-label" className="block text-sm font-semibold mb-1.5">
                    {t('channels.fieldBrandLabel')}
                  </label>
                  <input id="channel-edit-field-brand-label"
                    value={form.brand_label}
                    type="text"
                    className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateForm('brand_label', e.target.value)}
                  />
                </div>
                {channel.webhook_url && (
                  <div>
                    <label htmlFor="channel-edit-webhook-url" className="block text-sm font-semibold mb-1.5">
                      {t('channels.webhookUrl')}
                    </label>
                    <div className="flex gap-2">
                      <input id="channel-edit-webhook-url"
                        value={channel.webhook_url}
                        readOnly
                        className="flex-1 h-10 px-3 rounded-[8px] border border-[var(--omni-border)] bg-slate-50 text-xs font-mono"
                      />
                      <OmniButton
                    aria-label={t('channels.copyUrl')}
                        variant="secondary"
                        onClick={() => void copyText(channel.webhook_url!)}
                      >
                        <Copy className="h-4 w-4" />
                      </OmniButton>
                    </div>
                  </div>
                )}
                {(isMetaChannel || appCallbackUrl) && channel.webhook_verify_token && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1 text-sm font-semibold">
                      <label htmlFor="channel-verify-token">{t('metaSafety.verifyToken')}</label>
                      <InfoTip text={appCallbackUrl ? t('channels.appWebhook.help', { url: appCallbackUrl }) : t('metaSafety.verifyTokenInfo')} />
                    </div>
                    <div className="flex gap-2">
                      <input
                        id="channel-verify-token"
                        value={channel.webhook_verify_token}
                        readOnly
                        dir="ltr"
                        className="flex-1 h-10 px-3 rounded-[8px] border border-[var(--omni-border)] bg-slate-50 text-xs font-mono"
                      />
                      <OmniButton
                        variant="secondary"
                        aria-label={t('automation.copy')}
                        onClick={() => void copyText(channel.webhook_verify_token!)}
                      >
                        <Copy className="h-4 w-4" />
                      </OmniButton>
                    </div>
                  </div>
                )}
              </div>

              {/* Encrypted credentials status + rotation */}
              <div className="rounded-lg border border-[var(--omni-border)] bg-slate-50 p-4 space-y-3">
                <h3 className="text-sm font-semibold">{t('channels.credentialsSection')}</h3>
                <div className="flex flex-wrap gap-3 text-xs">
                  {Object.entries(channel.masked_credentials ?? {}).map(([key, info]) => (
                    <span
                      key={key}
                      className="rounded bg-white border border-[var(--omni-border)] px-2.5 py-1 font-mono"
                    >
                      {key}: {info.configured ? `****${info.last4}` : '—'}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                  {channel.channel_kind === 'whatsapp_cloud' && (
                    <input
                      aria-label={t('channels.rotateApiKeyPlaceholder')}
                      value={form.api_key}
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('channels.rotateApiKeyPlaceholder')}
                      className="h-9 px-3 rounded border border-[var(--omni-border)] bg-white text-xs"
                      onChange={(e) => updateForm('api_key', e.target.value)}
                    />
                  )}
                  {(channel.channel_kind === 'messenger' ||
                    channel.channel_kind === 'facebook_comments') && (
                    <input
                      aria-label={t('channels.rotateTokenPlaceholder')}
                      value={form.page_access_token}
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('channels.rotateTokenPlaceholder')}
                      className="h-9 px-3 rounded border border-[var(--omni-border)] bg-white text-xs"
                      onChange={(e) => updateForm('page_access_token', e.target.value)}
                    />
                  )}
                  {(channel.channel_kind === 'instagram_dm' ||
                    channel.channel_kind === 'instagram_comments') && (
                    <input
                      aria-label={t('channels.rotateTokenPlaceholder')}
                      value={form.access_token}
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('channels.rotateTokenPlaceholder')}
                      className="h-9 px-3 rounded border border-[var(--omni-border)] bg-white text-xs"
                      onChange={(e) => updateForm('access_token', e.target.value)}
                    />
                  )}
                  {(channel.channel_kind === 'whatsapp_cloud' || isMetaChannel) && (
                    <div>
                      <input
                        value={form.app_secret}
                        data-testid="channel-app-secret"
                        type="password"
                        autoComplete="new-password"
                        placeholder={t('channels.rotateAppSecretPlaceholder')}
                        aria-label={t('channels.metaAppSecret')}
                        aria-invalid={secretInvalid}
                        aria-describedby={secretInvalid ? 'app-secret-error' : undefined}
                        className={clsx(
                          'w-full h-9 px-3 rounded border bg-white text-xs',
                          secretInvalid ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border)]'
                        )}
                        onChange={(e) => updateForm('app_secret', e.target.value)}
                      />
                      {secretInvalid && (
                        <p id="app-secret-error" className="mt-1 text-xs text-[var(--omni-danger)]">
                          {t('channels.appSecretInvalidError')}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Facebook / Instagram Comments Moderation Panel */}
              {isCommentChannel && (
                <div data-testid="social-comments-panel" className="space-y-3 pt-2">
                  <h3 className="text-base font-semibold text-[var(--omni-text-primary)]">
                    {t('channels.socialCommentsTitle')}
                  </h3>
                  {comments.length === 0 && (
                    <p className="text-sm text-[var(--omni-text-secondary)]">
                      {t('channels.noSocialComments')}
                    </p>
                  )}
                  {comments.map((cmt) => (
                    <div
                      key={cmt.id}
                      className="rounded-lg border border-[var(--omni-border)] p-4 space-y-3 bg-white"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm">{cmt.commenter_name}</span>
                          {cmt.is_hidden && (
                            <OmniBadge tone="warning">{t('channels.commentHidden')}</OmniBadge>
                          )}
                          {cmt.is_deleted && (
                            <OmniBadge tone="danger">
                              {t('channels.commentDeletedBadge')}
                            </OmniBadge>
                          )}
                          {cmt.dm_replied_at && (
                            <OmniBadge tone="teal">{t('channels.dmRepliedBadge')}</OmniBadge>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <OmniButton
                            variant="secondary"
                            disabled={cmt.is_deleted}
                            onClick={() => void handleToggleHideComment(cmt)}
                          >
                            {!cmt.is_hidden ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {cmt.is_hidden
                                ? t('channels.unhideComment')
                                : t('channels.hideComment')}
                            </span>
                          </OmniButton>
                          <OmniButton
                            variant="danger"
                            disabled={cmt.is_deleted}
                            onClick={() => void handleDeleteComment(cmt)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{t('channels.deleteComment')}</span>
                          </OmniButton>
                        </div>
                      </div>
                      {/* A photo / video comment has no text: never an empty line. */}
                      <p className="text-sm text-[var(--omni-text-primary)]">
                        {(cmt.body ?? '').trim() ? cmt.body : t('inbox.attachments.mediaComment')}
                      </p>
                      {!cmt.is_deleted && (
                        <div className="flex flex-wrap gap-2">
                          <input
                            aria-label={t('channels.replyCommentPlaceholder')}
                            value={replyDrafts[cmt.id] ?? ''}
                            type="text"
                            placeholder={t('channels.replyCommentPlaceholder')}
                            className="flex-1 min-w-[200px] h-9 px-3 rounded border border-[var(--omni-border)] text-sm"
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({ ...prev, [cmt.id]: e.target.value }))
                            }
                          />
                          <OmniButton
                            variant="primary"
                            onClick={() => void handleCommentReply(cmt, false)}
                          >
                            <MessageSquareReply className="h-3.5 w-3.5" />
                            <span>{t('channels.replyPublic')}</span>
                          </OmniButton>
                          <OmniButton
                            variant="secondary"
                            onClick={() => void handleCommentReply(cmt, true)}
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>{t('channels.replyInDm')}</span>
                          </OmniButton>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Bottom Discard / Save Bar matching [34] / [35] */}
          <div className="mt-8 pt-4 border-t border-[var(--omni-border)] flex items-center justify-end gap-3">
            <OmniButton
              variant="secondary"
              data-testid="channel-edit-discard"
              disabled={!dirty || saving}
              onClick={handleDiscard}
            >
              {t('app.discard')}
            </OmniButton>
            <OmniButton
              variant="primary"
              data-testid="channel-edit-save"
              disabled={!dirty || saving || tagInvalid || secretInvalid}
              onClick={() => void handleSave()}
            >
              {t('app.save')}
            </OmniButton>
          </div>
        </OmniCard>
      )}
      {!loading && channel && isCommentChannel && (
        <div className="mt-6">
          <MutedPostsCard key={channel.id} channelId={channel.id} />
        </div>
      )}
      {!loading && channel?.channel_kind === 'whatsapp_cloud' && (
        <div className="mt-6">
          <CatalogueCard key={channel.id} channelId={channel.id} />
        </div>
      )}
      {!loading && Boolean(channel?.channel_details?.marketing_api) && channel && (
        <div className="mt-6">
          <WhatsappSendingCard key={channel.id} channel={channel} />
        </div>
      )}
      {!loading && channel?.inactivity_settings && (
        <div className="mt-6">
          <InactivityCard
            key={channel.id}
            channelId={channel.id}
            kind={channel.channel_kind}
            settings={channel.inactivity_settings}
          />
        </div>
      )}
    </div>
  );
}
