import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, Globe, ShoppingBag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FonexOmniShadowWidget } from '@widget/shadow-widget';
import type { PublicWidgetConfig } from '@widget/types';
import { defaultWebchatSettings } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';

export function WebchatPreviewView() {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { t } = useTranslation();

  const [channelName, setChannelName] = useState('Acme Online Support');
  const [previewLocale, setPreviewLocale] = useState<'en' | 'ar'>('en');
  const widgetRef = useRef<FonexOmniShadowWidget | null>(null);
  const loadedConfigRef = useRef<PublicWidgetConfig | null>(null);

  const openInitially = searchParams.get('open') === '1';

  useEffect(() => {
    let cancelled = false;

    async function mountPreviewWidget(): Promise<void> {
      const api = useAuthStore.getState().api;
      let loadedConfig: PublicWidgetConfig;
      try {
        const [chRes, langRes] = await Promise.all([
          api.getChannel(id),
          api.getLanguageSettings().catch(() => null),
        ]);
        if (cancelled) return;
        const ch = chRes.channel;
        setChannelName(ch.name);
        const ws = ch.widget_settings ?? defaultWebchatSettings(ch.name);
        loadedConfig = {
          website_token: ch.website_token || 'preview-token',
          channel_name: ch.name,
          banner_url: ch.banner_url,
          hmac_mandatory: ws.security.hmac_mandatory,
          appearance: ws.appearance,
          position: ws.position,
          advanced: {
            ...ws.advanced,
            enable_language_selector: false,
            enable_pre_chat_form: false,
          },
          languages: {
            supported_locales: langRes?.language_settings.supported_locales ?? ['en', 'ar'],
            default_locale: 'en',
            allow_user_language_choice: false,
            auto_reply_texts: langRes?.language_settings.auto_reply_texts ?? {},
          },
        };
      } catch {
        if (cancelled) return;
        const ws = defaultWebchatSettings('Acme Online Support');
        loadedConfig = {
          website_token: 'preview-token',
          channel_name: 'Acme Online Support',
          banner_url: null,
          hmac_mandatory: false,
          appearance: ws.appearance,
          position: ws.position,
          advanced: {
            ...ws.advanced,
            enable_language_selector: false,
            enable_pre_chat_form: false,
          },
          languages: {
            supported_locales: ['en', 'ar'],
            default_locale: 'en',
            allow_user_language_choice: false,
            auto_reply_texts: {},
          },
        };
      }

      if (cancelled) return;
      loadedConfigRef.current = loadedConfig;
      const widget = new FonexOmniShadowWidget({
        websiteToken: loadedConfig.website_token,
        baseUrl: window.location.origin,
        locale: 'en',
        initialOpen: openInitially,
        previewMode: true,
        staticConfig: loadedConfig,
      });
      widgetRef.current = widget;
      await widget.mount();
    }

    void mountPreviewWidget();

    return () => {
      cancelled = true;
      widgetRef.current?.destroy();
      widgetRef.current = null;
    };
  }, [id, openInitially]);

  function togglePreviewLocale(): void {
    const nextLocale: 'en' | 'ar' = previewLocale === 'en' ? 'ar' : 'en';
    setPreviewLocale(nextLocale);
    const loadedConfig = loadedConfigRef.current;
    if (widgetRef.current && loadedConfig) {
      widgetRef.current.destroy();
      const nextWidget = new FonexOmniShadowWidget({
        websiteToken: loadedConfig.website_token,
        baseUrl: window.location.origin,
        locale: nextLocale,
        initialOpen: true,
        previewMode: true,
        staticConfig: {
          ...loadedConfig,
          languages: { ...loadedConfig.languages, default_locale: nextLocale },
        },
      });
      widgetRef.current = nextWidget;
      void nextWidget.mount();
    }
  }

  return (
    <div data-testid="webchat-preview-page" className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      {/* Slim preview control bar */}
      <header className="bg-[#0B464B] text-white px-6 py-3 flex items-center justify-between">
        <button
          type="button"
          data-testid="back-to-channel-edit"
          className="inline-flex items-center gap-2 text-sm font-medium hover:underline cursor-pointer"
          onClick={() => void navigate(`/setup/channels/${id}/edit?tab=settings`)}
        >
          <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
          <span>{t('channels.backToChannelSettings')}</span>
        </button>

        <div className="flex items-center gap-3 text-xs">
          <span className="opacity-85">
            {t('channels.previewBannerNote', { name: channelName })}
          </span>
          <button
            type="button"
            data-testid="preview-locale-toggle"
            className="inline-flex items-center gap-1.5 rounded bg-white/15 px-3 py-1.5 font-semibold hover:bg-white/25 cursor-pointer"
            onClick={togglePreviewLocale}
          >
            <Globe className="h-3.5 w-3.5" />
            <span>{previewLocale.toUpperCase()}</span>
          </button>
        </div>
      </header>

      {/* Fictional Customer Storefront Host Page */}
      <main className="max-w-6xl mx-auto px-6 py-10 space-y-8">
        <div className="rounded-2xl bg-gradient-to-r from-[#0F172A] via-[#134E4A] to-[#0C646E] text-white p-10 shadow-md">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3.5 py-1 text-xs font-semibold mb-4">
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>Acme Demo Storefront</span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight">Customer Website Widget Sandbox</h1>
          <p className="mt-2 text-sm text-white/85 max-w-2xl">
            This fictional storefront hosts the embeddable Fonex Omni Webchat widget inside an
            isolated Shadow DOM container. Click the launcher bubble in the corner to open the chat
            panel, switch languages, insert emojis, or send a test message.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="rounded-xl bg-white border border-slate-200 p-6 shadow-xs"
            >
              <div className="h-28 rounded-lg bg-slate-100 mb-4" />
              <h2 className="font-semibold text-base text-slate-900">Demo Product #{idx}</h2>
              <p className="text-xs text-slate-500 mt-1">
                Fictional catalog card for live embed verification.
              </p>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
