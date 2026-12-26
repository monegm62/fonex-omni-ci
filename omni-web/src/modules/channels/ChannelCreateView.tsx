import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Hash } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniBadge } from '@/design-system/OmniBadge';
import { InfoTip } from '@/design-system/InfoTip';
import { ApiError, type ChannelKind } from '@/app/api';
import { licenceErrorKey } from '@/app/licenceErrors';
import { errorText } from '@/app/serverCodes';
import { APP_SECRET_REGEX, metaForKind, TAG_REGEX } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

interface ChannelCreateForm {
  name: string;
  tag: string;
  brand_label: string;
  website_url: string;
  phone_number: string;
  phone_number_id: string;
  business_account_id: string;
  api_key: string;
  app_secret: string;
  page_id: string;
  page_access_token: string;
  user_access_token: string;
  instagram_id: string;
  access_token: string;
  auth_type: string;
  email: string;
  imap_enabled: boolean;
  imap_address: string;
  imap_port: number;
  imap_login: string;
  imap_password: string;
  smtp_enabled: boolean;
  smtp_address: string;
  smtp_port: number;
  smtp_login: string;
  smtp_password: string;
  smtp_domain: string;
}

const INITIAL_FORM: ChannelCreateForm = {
  name: '',
  tag: '',
  brand_label: '',
  website_url: 'https://',
  phone_number: '',
  phone_number_id: '',
  business_account_id: '',
  api_key: '',
  app_secret: '',
  page_id: '',
  page_access_token: '',
  user_access_token: '',
  instagram_id: '',
  access_token: '',
  auth_type: 'instagram_login',
  email: '',
  imap_enabled: false,
  imap_address: '',
  imap_port: 993,
  imap_login: '',
  imap_password: '',
  smtp_enabled: false,
  smtp_address: '',
  smtp_port: 587,
  smtp_login: '',
  smtp_password: '',
  smtp_domain: '',
};

export function ChannelCreateView() {
  const { kind: kindParam } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const kind = (kindParam as ChannelKind) || 'webchat';
  const meta = metaForKind(kind);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [form, setForm] = useState<ChannelCreateForm>(INITIAL_FORM);

  const tagInvalid = form.tag.length > 0 && !TAG_REGEX.test(form.tag);
  const needsAppSecret = ['facebook_comments', 'instagram_comments'].includes(kind);
  // The server may have a Meta app of its own for these; it says so when it has none.
  const mayHaveAppSecret = ['whatsapp_cloud', 'messenger', 'instagram_dm'].includes(kind);
  const secretInvalid =
    (needsAppSecret || mayHaveAppSecret) && form.app_secret.length > 0 && !APP_SECRET_REGEX.test(form.app_secret.trim());

  function updateField<K extends keyof ChannelCreateForm>(key: K, value: ChannelCreateForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const appSecretInput = (
    <>
      <input
        value={form.app_secret}
        data-testid="channel-app-secret"
        type="password"
        autoComplete="new-password"
        required={needsAppSecret}
        aria-label={t('channels.metaAppSecret')}
        aria-invalid={secretInvalid}
        aria-describedby={secretInvalid ? 'app-secret-error' : undefined}
        className={clsx(
          'w-full h-10 px-3 rounded-[8px] border text-sm',
          secretInvalid ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border)]'
        )}
        onChange={(e) => updateField('app_secret', e.target.value)}
      />
      {secretInvalid && (
        <p id="app-secret-error" className="mt-1 text-xs text-[var(--omni-danger)]">
          {t('channels.appSecretInvalidError')}
        </p>
      )}
    </>
  );

  function buildPayload(): Record<string, unknown> {
    const base: Record<string, unknown> = {
      channel_kind: kind,
      name: form.name.trim(),
      tag: form.tag.trim(),
      brand_label: form.brand_label.trim() || undefined,
    };
    switch (kind) {
      case 'webchat':
        return { ...base, website_url: form.website_url.trim() };
      case 'whatsapp_cloud':
        return {
          ...base,
          provider: 'whatsapp_cloud',
          phone_number: form.phone_number.trim(),
          phone_number_id: form.phone_number_id.trim(),
          business_account_id: form.business_account_id.trim(),
          api_key: form.api_key.trim(),
          app_secret: form.app_secret.trim() || undefined,
        };
      case 'messenger':
        return {
          ...base,
          page_id: form.page_id.trim(),
          page_access_token: form.page_access_token.trim(),
          user_access_token: form.user_access_token.trim() || undefined,
          app_secret: form.app_secret.trim() || undefined,
        };
      case 'facebook_comments':
        return {
          ...base,
          page_id: form.page_id.trim(),
          page_access_token: form.page_access_token.trim(),
          app_secret: form.app_secret.trim(),
        };
      case 'instagram_dm':
        return {
          ...base,
          instagram_id: form.instagram_id.trim(),
          access_token: form.access_token.trim(),
          auth_type: form.auth_type,
          app_secret: form.app_secret.trim() || undefined,
        };
      case 'instagram_comments':
        return {
          ...base,
          instagram_id: form.instagram_id.trim(),
          access_token: form.access_token.trim(),
          app_secret: form.app_secret.trim(),
        };
      case 'email':
        return {
          ...base,
          email: form.email.trim(),
          imap_enabled: form.imap_enabled,
          imap_address: form.imap_address.trim(),
          imap_port: form.imap_port,
          imap_login: form.imap_login.trim(),
          imap_password: form.imap_password,
          smtp_enabled: form.smtp_enabled,
          smtp_address: form.smtp_address.trim(),
          smtp_port: form.smtp_port,
          smtp_login: form.smtp_login.trim(),
          smtp_password: form.smtp_password,
          smtp_domain: form.smtp_domain.trim(),
        };
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (tagInvalid || secretInvalid || !form.name.trim() || !form.tag.trim()) return;
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await useAuthStore.getState().api.createChannel(buildPayload());
      pushToast({ type: 'success', title: t('channels.createdToast') });
      void navigate(`/setup/channels/${res.channel.id}/edit`);
    } catch (err) {
      const licence = licenceErrorKey(err);
      setErrorMsg(licence ? t(licence) : err instanceof ApiError ? errorText(err, t) : t('accountSettings.saveFailedToast'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="channel-create-view">
      <OmniBreadcrumbCard
        items={[
          { label: t('channels.breadcrumbChannel'), to: '/setup/channels' },
          { label: t('channels.connectTypeHeading', { type: t(meta.labelKey) }) },
        ]}
        badge={
          kind === 'whatsapp_cloud' ? (
            <OmniBadge tone="teal">{t('channels.whatsappCloudOnlyBadge')}</OmniBadge>
          ) : undefined
        }
      />

      <OmniCard>
        <form className="space-y-6 max-w-3xl" onSubmit={(e) => void handleSubmit(e)}>
          {errorMsg && (
            <div
              className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700"
              data-testid="channel-create-error"
            >
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <div className="mb-1.5 flex items-center gap-1">
                <label htmlFor="channel-create-field-name" className="text-sm font-semibold text-[var(--omni-text-primary)]">
                  {t('channels.fieldName')} *
                </label>
                <InfoTip text={t('channels.fieldNameHint')} />
              </div>
              <input id="channel-create-field-name"
                value={form.name}
                data-testid="create-channel-name"
                type="text"
                required
                className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                onChange={(e) => updateField('name', e.target.value)}
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center gap-1">
                <label htmlFor="channel-create-field-tag" className="text-sm font-semibold text-[var(--omni-text-primary)]">
                  {t('channels.fieldTag')} *
                </label>
                <InfoTip text={t('channels.tagHintNoSpaces')} />
              </div>
              <div className="relative">
                <Hash className="h-4 w-4 text-[var(--omni-text-muted)] absolute start-3 top-1/2 -translate-y-1/2" />
                <input id="channel-create-field-tag"
                  value={form.tag}
                  data-testid="create-channel-tag"
                  type="text"
                  required
                  className={clsx(
                    'w-full h-10 ps-9 pe-3.5 rounded-[8px] border text-sm focus:outline-none',
                    tagInvalid
                      ? 'border-[var(--omni-danger)]'
                      : 'border-[var(--omni-border)] focus:border-[var(--omni-primary)]'
                  )}
                  onChange={(e) => updateField('tag', e.target.value)}
                />
              </div>
              {tagInvalid && (
                <p className="mt-1 text-xs text-[var(--omni-danger)]">
                  {t('channels.tagInvalidError')}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label htmlFor="channel-create-field-brand-label" className="block text-sm font-semibold text-[var(--omni-text-primary)] mb-1.5">
                {t('channels.fieldBrandLabel')}
              </label>
              <input id="channel-create-field-brand-label"
                value={form.brand_label}
                type="text"
                className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                onChange={(e) => updateField('brand_label', e.target.value)}
              />
            </div>

            {kind === 'webchat' && (
              <div>
                <label htmlFor="channel-create-field-website-url" className="block text-sm font-semibold text-[var(--omni-text-primary)] mb-1.5">
                  {t('channels.fieldWebsiteUrl')} *
                </label>
                <input id="channel-create-field-website-url"
                  value={form.website_url}
                  data-testid="create-website-url"
                  type="url"
                  required
                  className="w-full h-10 px-3.5 rounded-[8px] border border-[var(--omni-border)] text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                  onChange={(e) => updateField('website_url', e.target.value)}
                />
              </div>
            )}
          </div>

          {/* WhatsApp Cloud Official API fields */}
          {kind === 'whatsapp_cloud' && (
            <div className="space-y-4 pt-2 border-t border-[var(--omni-border)]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="channel-create-wa-phone-number" className="block text-xs font-semibold mb-1">
                    {t('channels.waPhoneNumber')} *
                  </label>
                  <input id="channel-create-wa-phone-number"
                    value={form.phone_number}
                    type="text"
                    required
                    placeholder="+15550001234"
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('phone_number', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-create-wa-phone-number-id" className="block text-xs font-semibold mb-1">
                    {t('channels.waPhoneNumberId')} *
                  </label>
                  <input id="channel-create-wa-phone-number-id"
                    value={form.phone_number_id}
                    type="text"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('phone_number_id', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-create-wa-business-account-id" className="block text-xs font-semibold mb-1">
                    {t('channels.waBusinessAccountId')} *
                  </label>
                  <input id="channel-create-wa-business-account-id"
                    value={form.business_account_id}
                    type="text"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('business_account_id', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-create-wa-api-key" className="block text-xs font-semibold mb-1">
                    {t('channels.waApiKey')} *
                  </label>
                  <input id="channel-create-wa-api-key"
                    value={form.api_key}
                    type="password"
                    autoComplete="new-password"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('api_key', e.target.value)}
                  />
                </div>
                <div className="md:col-span-2">
                  <div className="mb-1 flex items-center gap-1 text-xs font-semibold">
                    {t('channels.metaAppSecret')}
                    <InfoTip text={t('metaSafety.appSecretInfo')} />
                  </div>
                  {appSecretInput}
                </div>
              </div>
            </div>
          )}

          {/* Messenger / Facebook Comments */}
          {(kind === 'messenger' || kind === 'facebook_comments') && (
            <div className="space-y-4 pt-2 border-t border-[var(--omni-border)]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="channel-create-fb-page-id" className="block text-xs font-semibold mb-1">
                    {t('channels.fbPageId')} *
                  </label>
                  <input id="channel-create-fb-page-id"
                    value={form.page_id}
                    type="text"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('page_id', e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="channel-create-fb-page-access-token" className="block text-xs font-semibold mb-1">
                    {t('channels.fbPageAccessToken')} *
                  </label>
                  <input id="channel-create-fb-page-access-token"
                    value={form.page_access_token}
                    type="password"
                    autoComplete="new-password"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('page_access_token', e.target.value)}
                  />
                </div>
                {mayHaveAppSecret && (
                  <div className="md:col-span-2">
                    <div className="mb-1 flex items-center gap-1 text-xs font-semibold">
                      {t('channels.metaAppSecret')}
                      <InfoTip text={t('metaSafety.appSecretInfo')} />
                    </div>
                    {appSecretInput}
                  </div>
                )}
                {kind === 'facebook_comments' && (
                  <div className="md:col-span-2">
                    <div className="block text-xs font-semibold mb-1">
                      {t('channels.metaAppSecret')} *
                    </div>
                    {appSecretInput}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Instagram DM / Instagram Comments */}
          {(kind === 'instagram_dm' || kind === 'instagram_comments') && (
            <div className="space-y-4 pt-2 border-t border-[var(--omni-border)]">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="channel-create-ig-account-id" className="block text-xs font-semibold mb-1">
                    {t('channels.igAccountId')} *
                  </label>
                  <input id="channel-create-ig-account-id"
                    value={form.instagram_id}
                    type="text"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('instagram_id', e.target.value)}
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center gap-1 text-xs font-semibold">
                    {t('channels.igAccessToken')} *
                    <InfoTip text={t(kind === 'instagram_dm' ? 'metaSafety.igMessagesToken' : 'metaSafety.igCommentsToken')} />
                  </div>
                  <input
                    aria-label={t('channels.igAccessToken')}
                    value={form.access_token}
                    type="password"
                    autoComplete="new-password"
                    required
                    className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('access_token', e.target.value)}
                  />
                </div>
                {mayHaveAppSecret && (
                  <div className="md:col-span-2">
                    <div className="mb-1 flex items-center gap-1 text-xs font-semibold">
                      {t('channels.metaAppSecret')}
                      <InfoTip text={t('metaSafety.appSecretInfo')} />
                    </div>
                    {appSecretInput}
                  </div>
                )}
                {kind === 'instagram_comments' && (
                  <div className="md:col-span-2">
                    <div className="block text-xs font-semibold mb-1">
                      {t('channels.metaAppSecret')} *
                    </div>
                    {appSecretInput}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Email IMAP / SMTP */}
          {kind === 'email' && (
            <div className="space-y-4 pt-2 border-t border-[var(--omni-border)]">
              <div>
                <label htmlFor="channel-create-email-address" className="block text-xs font-semibold mb-1">
                  {t('channels.emailAddress')} *
                </label>
                <input id="channel-create-email-address"
                  value={form.email}
                  type="email"
                  required
                  placeholder="support@acme.demo.local"
                  className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                  onChange={(e) => updateField('email', e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="inline-flex items-center gap-2 text-sm font-medium">
                  <input
                    checked={form.imap_enabled}
                    type="checkbox"
                    onChange={(e) => updateField('imap_enabled', e.target.checked)}
                  />
                  <span>{t('channels.enableImap')}</span>
                </label>
                <label className="inline-flex items-center gap-2 text-sm font-medium">
                  <input
                    checked={form.smtp_enabled}
                    type="checkbox"
                    onChange={(e) => updateField('smtp_enabled', e.target.checked)}
                  />
                  <span>{t('channels.enableSmtp')}</span>
                </label>
              </div>
              {form.imap_enabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <input
                    aria-label={t('channels.imapHost')}
                    value={form.imap_address}
                    type="text"
                    placeholder={t('channels.imapHost')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('imap_address', e.target.value)}
                  />
                  <input
                    aria-label={t('channels.port')}
                    value={form.imap_port}
                    type="number"
                    placeholder={t('channels.port')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('imap_port', Number(e.target.value))}
                  />
                  <input
                    aria-label={t('channels.username')}
                    value={form.imap_login}
                    type="text"
                    placeholder={t('channels.username')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('imap_login', e.target.value)}
                  />
                  <input
                    aria-label={t('channels.password')}
                    value={form.imap_password}
                    type="password"
                    autoComplete="new-password"
                    placeholder={t('channels.password')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('imap_password', e.target.value)}
                  />
                </div>
              )}
              {form.smtp_enabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <input
                    aria-label={t('channels.smtpHost')}
                    value={form.smtp_address}
                    type="text"
                    placeholder={t('channels.smtpHost')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('smtp_address', e.target.value)}
                  />
                  <input
                    aria-label={t('channels.port')}
                    value={form.smtp_port}
                    type="number"
                    placeholder={t('channels.port')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('smtp_port', Number(e.target.value))}
                  />
                  <input
                    aria-label={t('channels.username')}
                    value={form.smtp_login}
                    type="text"
                    placeholder={t('channels.username')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('smtp_login', e.target.value)}
                  />
                  <input
                    aria-label={t('channels.password')}
                    value={form.smtp_password}
                    type="password"
                    autoComplete="new-password"
                    placeholder={t('channels.password')}
                    className="h-10 px-3 rounded-[8px] border border-[var(--omni-border)] text-sm"
                    onChange={(e) => updateField('smtp_password', e.target.value)}
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-[var(--omni-border)]">
            <OmniButton variant="secondary" onClick={() => void navigate('/setup/channels')}>
              {t('app.discard')}
            </OmniButton>
            <OmniButton
              type="submit"
              variant="primary"
              data-testid="create-channel-submit"
              disabled={saving || tagInvalid || secretInvalid || !form.name.trim() || !form.tag.trim()}
            >
              {t('app.save')}
            </OmniButton>
          </div>
        </form>
      </OmniCard>
    </div>
  );
}
