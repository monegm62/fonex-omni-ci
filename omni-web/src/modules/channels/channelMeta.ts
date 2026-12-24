import type { ChannelKind, WebchatWidgetSettings } from '@/app/api';

export interface ChannelKindMeta {
  kind: ChannelKind;
  labelKey: string;
  badgeColor: string;
  iconBg: string;
}

/**
 * Exact 7 channel types in the order shown in reference screen [47].
 */
export const CHANNEL_KIND_LIST: ChannelKindMeta[] = [
  { kind: 'messenger', labelKey: 'channels.types.messenger', badgeColor: '#7C3AED', iconBg: '#F3E8FF' },
  { kind: 'facebook_comments', labelKey: 'channels.types.facebook_comments', badgeColor: '#1877F2', iconBg: '#DBEAFE' },
  { kind: 'instagram_dm', labelKey: 'channels.types.instagram_dm', badgeColor: '#E1306C', iconBg: '#FCE7F3' },
  { kind: 'instagram_comments', labelKey: 'channels.types.instagram_comments', badgeColor: '#D97706', iconBg: '#FEF3C7' },
  { kind: 'whatsapp_cloud', labelKey: 'channels.types.whatsapp_cloud', badgeColor: '#16A34A', iconBg: '#DCFCE7' },
  { kind: 'webchat', labelKey: 'channels.types.webchat', badgeColor: '#0C646E', iconBg: '#E0F2F5' },
  { kind: 'email', labelKey: 'channels.types.email', badgeColor: '#475569', iconBg: '#F1F5F9' },
];

export function metaForKind(kind: ChannelKind): ChannelKindMeta {
  return CHANNEL_KIND_LIST.find((m) => m.kind === kind) ?? CHANNEL_KIND_LIST[5];
}

export const APP_SECRET_REGEX = /^[0-9a-f]{32}$/i;
export const TAG_REGEX = /^[a-zA-Z0-9_-]+$/;

export function defaultWebchatSettings(channelName = 'Online Support'): WebchatWidgetSettings {
  return {
    appearance: {
      primary_color: '#0C646E',
      bubble_color: '#0C646E',
      header_title: channelName,
      welcome_tagline: 'We typically reply in a few minutes.',
      welcome_message: 'Hello! How can we help you today?',
      launcher_style: 'circle',
      show_powered_by: true,
      show_banner: true,
    },
    position: {
      side: 'left',
      side_spacing: 24,
      bottom_spacing: 24,
      z_index: 9999,
    },
    security: {
      allowed_domains: '',
      hmac_mandatory: false,
    },
    advanced: {
      enable_attachments: true,
      enable_emoji_picker: true,
      enable_pre_chat_form: false,
      pre_chat_fields: ['name', 'email'],
      enable_language_selector: true,
      enable_sound: true,
      allow_mobile_webview: true,
      auto_open_delay_sec: 0,
    },
  };
}
