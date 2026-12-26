export interface WidgetAppearance {
  primary_color: string;
  bubble_color: string;
  header_title: string;
  welcome_tagline: string;
  welcome_message: string;
  launcher_style: 'circle' | 'rounded';
  show_powered_by: boolean;
  show_banner: boolean;
}

export interface WidgetPosition {
  side: 'left' | 'right';
  side_spacing: number;
  bottom_spacing: number;
  z_index: number;
}

export interface WidgetAdvanced {
  enable_attachments: boolean;
  enable_emoji_picker: boolean;
  enable_pre_chat_form: boolean;
  pre_chat_fields: string[];
  enable_language_selector: boolean;
  enable_sound: boolean;
  allow_mobile_webview: boolean;
  auto_open_delay_sec: number;
}

export interface WidgetLanguagesConfig {
  supported_locales: string[];
  default_locale: string;
  allow_user_language_choice: boolean;
  auto_reply_texts: Record<string, Record<string, string>>;
}

export interface PublicWidgetConfig {
  website_token: string;
  channel_name: string;
  banner_url: string | null;
  hmac_mandatory: boolean;
  help_center_path?: string | null;
  appearance: WidgetAppearance;
  position: WidgetPosition;
  advanced: WidgetAdvanced;
  languages: WidgetLanguagesConfig;
}

export interface WidgetAttachment {
  id: number;
  file_type: string;
  data_url?: string | null;
  file_name?: string | null;
  fallback_title?: string | null;
}

export interface WidgetMessage {
  id: number | string;
  /** The visitor's own id of the message, there before the server has given it a number. */
  echo_id?: string | null;
  sending?: boolean;
  /** A message may be a file only. */
  content: string | null;
  message_type: 'incoming' | 'outgoing' | 'activity' | number;
  sender_name: string;
  created_at: string;
  attachments?: WidgetAttachment[];
  content_type?: string;
  content_attributes?: { omni_csat?: boolean };
  csat?: { open: boolean; rating: CsatChoice | null; comment?: string | null; agent?: boolean };
}

export type CsatChoice = 'satisfied' | 'not_satisfied';

export interface WidgetSessionResponse {
  session_token: string;
  pubsub_token: string;
  contact: {
    id: number;
    name: string;
    email?: string | null;
    phone_number?: string | null;
  };
  messages: WidgetMessage[];
}

export interface WidgetInitOptions {
  websiteToken: string;
  baseUrl: string;
  locale?: string;
  identifier?: string;
  identifierHash?: string;
  name?: string;
  email?: string;
  phoneNumber?: string;
  initialOpen?: boolean;
  inlineContainer?: HTMLElement;
  previewMode?: boolean;
  staticConfig?: PublicWidgetConfig;
}

export interface OmniWidgetConfig {
  channelTag: string;
  baseUrl: string;
  primaryColor?: string;
  position?: 'bottom-left' | 'bottom-right';
  locale?: 'en' | 'ar';
}
