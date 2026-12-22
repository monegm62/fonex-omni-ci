import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FonexOmniShadowWidget } from '@widget/shadow-widget';
import type { PublicWidgetConfig } from '@widget/types';
import type { WebchatWidgetSettings } from '@/app/api';

export interface WebchatLivePreviewProps {
  channelName: string;
  websiteToken: string;
  bannerUrl: string | null;
  settings: WebchatWidgetSettings;
  supportedLocales?: string[];
  defaultLocale?: string;
  allowLanguageChoice?: boolean;
  autoReplyTexts?: Record<string, Record<string, string>>;
}

function buildPublicConfig(props: WebchatLivePreviewProps, currentLocale: string): PublicWidgetConfig {
  return {
    website_token: props.websiteToken || 'preview-token',
    channel_name: props.channelName || 'Online Support',
    banner_url: props.bannerUrl,
    hmac_mandatory: props.settings.security.hmac_mandatory,
    appearance: { ...props.settings.appearance },
    position: { ...props.settings.position },
    advanced: {
      ...props.settings.advanced,
      enable_language_selector: false,
      enable_pre_chat_form: false,
    },
    languages: {
      supported_locales: props.supportedLocales?.length ? props.supportedLocales : ['en', 'ar'],
      default_locale: currentLocale || props.defaultLocale || 'en',
      allow_user_language_choice: props.allowLanguageChoice ?? false,
      auto_reply_texts: props.autoReplyTexts ?? {},
    },
  };
}

export function WebchatLivePreview(props: WebchatLivePreviewProps) {
  const { i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<FonexOmniShadowWidget | null>(null);
  const initialConfigRef = useRef<PublicWidgetConfig>(buildPublicConfig(props, i18n.language));

  const config = buildPublicConfig(props, i18n.language);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const instance = new FonexOmniShadowWidget({
      websiteToken: initialConfigRef.current.website_token,
      baseUrl: window.location.origin,
      locale: initialConfigRef.current.languages.default_locale || 'en',
      inlineContainer: el,
      initialOpen: true,
      previewMode: true,
      staticConfig: initialConfigRef.current,
    });
    widgetRef.current = instance;
    void instance.mount();

    return () => {
      instance.destroy();
      widgetRef.current = null;
    };
  }, []);

  useEffect(() => {
    widgetRef.current?.updateConfig(config);
  }, [config]);

  return (
    <div
      ref={containerRef}
      data-testid="webchat-live-preview"
      className="rounded-[12px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 min-h-[540px] flex items-center justify-center"
    />
  );
}
