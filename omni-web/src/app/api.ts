import type { WorkspaceBranding } from '@/design-system/branding';
import type { OmniRole } from '@/app/navigation';
import type { SupportedLocale } from '@/app/i18n';

export type ChannelKind =
  | 'messenger'
  | 'facebook_comments'
  | 'instagram_dm'
  | 'instagram_comments'
  | 'whatsapp_cloud'
  | 'webchat'
  | 'email';

export interface OmniUserProfile {
  id: number;
  chatwoot_user_id: number;
  name: string;
  email: string;
  initials: string;
  /** Null for a person who is in no workspace yet. */
  role: OmniRole | null;
  preferred_locale: SupportedLocale;
  pubsub_token?: string;
}

export interface OmniWorkspaceSummary {
  id: number;
  name: string;
  role?: OmniRole;
  users_count?: number;
  logo_url?: string | null;
  website?: string | null;
  default_locale?: SupportedLocale;
  timezone?: string;
  not_ready_warning_min?: number;
  not_ready_exceeded_min?: number;
  /** Workspace CSAT goal line percentage, 1..100 (R8 B13). */
  csat_goal_pct?: number;
  branding?: WorkspaceBranding;
  status?: 'active' | 'suspended' | 'closed';
  email_address?: string | null;
  facebook?: string | null;
  instagram?: string | null;
}

export interface LicenceNotice {
  state: 'ending' | 'grace' | 'ended';
  ends_on?: string | null;
  grace_ends_on?: string;
}

export interface MeResponse {
  user: OmniUserProfile;
  role: OmniRole | null;
  permissions: Record<string, boolean>;
  active_workspace: OmniWorkspaceSummary | null;
  workspaces: OmniWorkspaceSummary[];
  branding: WorkspaceBranding;
  installation_owner?: boolean;
  maintenance?: { starts_at: string; ends_at: string; message: string | null } | null;
  subscription?: { ends_on: string; days_left: number } | null;
  /** The licence of the installation: the dates for its owner, only `ended` for an Admin. */
  licence?: LicenceNotice | null;
  support_url?: string | null;
}

export interface HealthServiceEntry {
  name: string;
  version: string | null;
  status: string;
  last_checked_at?: string;
  queue_latency_sec?: number | null;
  missing_queues?: string[];
}

export interface ChannelHealthItem {
  id: number;
  inbox_id: number;
  name: string;
  channel_kind: string;
  connection_status: string;
  status: 'ok' | 'silent' | 'disconnected';
  enabled: boolean;
  last_inbound_at: string | null;
  edit_path: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  version?: string;
  timestamp: string;
  checked_at?: string;
  dependencies?: Record<string, { status: string }>;
  services?: HealthServiceEntry[];
}

export interface ChannelLimitInfo {
  used: number;
  limit: number | null;
  limited: boolean;
}

export interface WebchatWidgetSettings {
  appearance: {
    primary_color: string;
    bubble_color: string;
    header_title: string;
    welcome_tagline: string;
    welcome_message: string;
    launcher_style: 'circle' | 'rounded';
    show_powered_by: boolean;
    show_banner: boolean;
  };
  position: {
    side: 'left' | 'right';
    side_spacing: number;
    bottom_spacing: number;
    z_index: number;
  };
  security: {
    allowed_domains: string;
    hmac_mandatory: boolean;
  };
  advanced: {
    enable_attachments: boolean;
    enable_emoji_picker: boolean;
    enable_pre_chat_form: boolean;
    pre_chat_fields: string[];
    enable_language_selector: boolean;
    enable_sound: boolean;
    allow_mobile_webview: boolean;
    auto_open_delay_sec: number;
  };
}

export interface ChannelSummary {
  /** WhatsApp numbers only. */
  phone_masked?: string | null;
  restriction?: ChannelRestriction | null;
  id: number;
  inbox_id: number;
  name: string;
  channel_kind: ChannelKind;
  tag: string;
  brand_label: string | null;
  enabled: boolean;
  connection_status: 'connected' | 'warning' | 'disconnected';
  last_error: string | null;
  banner_url: string | null;
  website_token: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChannelDeployInfo {
  website_token: string;
  widget_script_url: string;
  preview_url: string;
  web_snippet: string;
  mobile_sdk: {
    webview_url: string;
    ios_swift_hint: string;
    android_kotlin_hint: string;
  };
}

export interface InactivitySettings {
  enabled?: boolean;
  warning_after_minutes?: number;
  warning_text?: string;
  close_after_minutes?: number;
  closing_text?: string;
}

export interface ChannelDetail extends ChannelSummary {
  /** null on the channels without a live customer (email, comments). */
  inactivity_settings?: InactivitySettings | null;
  external_account_id: string | null;
  webhook_verify_token: string | null;
  webhook_url: string | null;
  masked_credentials: Record<string, { configured: boolean; last4: string | null }>;
  channel_details: Record<string, unknown>;
  widget_settings: WebchatWidgetSettings | null;
  deploy: ChannelDeployInfo | null;
}

export interface ChannelsListResponse {
  channels: ChannelSummary[];
  meta: { total: number; page: number; per_page: number };
  limits: Record<ChannelKind, ChannelLimitInfo>;
}

export interface SocialCommentItem {
  id: number;
  platform: 'facebook' | 'instagram';
  post_id: string;
  external_comment_id: string;
  parent_comment_id: string | null;
  commenter_name: string;
  body: string;
  permalink_url: string | null;
  conversation_id: number;
  is_hidden: boolean;
  is_deleted: boolean;
  dm_replied_at: string | null;
  created_at: string;
}

export interface LanguageSettings {
  supported_locales: string[];
  default_locale: string;
  allow_user_language_choice: boolean;
  auto_reply_texts: Record<string, Record<string, string>>;
  available_locales: string[];
}

export type RoutingStrategy = 'least_busy' | 'round_robin' | 'skill';
export type AgentPresenceState = 'ready' | 'not_ready' | 'offline' | 'disconnected';

export interface WorkgroupSummary {
  id: number;
  name: string;
  description: string;
  priority: number;
  allow_agent_readiness: boolean;
  routing_strategy: RoutingStrategy;
  max_concurrent_conversations: number;
  handover_timeout_sec: number;
  chatwoot_team_id: number | null;
  members_count: number;
  inbox_ids: number[];
  can_manage_hours?: boolean;
}

export type WeekDay = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

export interface WorkWindow {
  open: string;
  close: string;
}

export interface WorkAvailability {
  mode: 'same' | 'different';
  days: Record<WeekDay, WorkWindow | null>;
}

export interface BusinessProfile {
  business_name: string | null;
  website: string | null;
  phone: string | null;
  phone_country: string | null;
  country: string | null;
  address: string | null;
  instagram: string | null;
  facebook: string | null;
  x_twitter: string | null;
  whatsapp: string | null;
  contact_email?: string | null;
}

export interface BusinessInfoResponse {
  workspace_id: number;
  timezone: string;
  business_profile: BusinessProfile;
  logo_url: string | null;
  work_availability: WorkAvailability | null;
  quiet_hours?: QuietHours;
}

/** No store notification or campaign message leaves between these times, in the workspace's time zone. */
export interface QuietHours {
  enabled: boolean;
  from: string;
  to: string;
}

export interface WorkgroupHoursResponse {
  workgroup_id: number;
  timezone: string;
  work_availability: WorkAvailability | null;
  effective_hours: WorkAvailability | null;
  source: 'workgroup' | 'workspace' | 'always_open';
}

export interface WorkgroupMemberItem {
  user_id: number;
  name: string;
  email: string;
  initials: string;
  skills: string[];
  max_concurrent_conversations: number | null;
  agent_ready: boolean;
  last_assigned_at: string | null;
}

export interface RoutingRuleItem {
  id: number;
  name: string;
  inbox_id: number;
  inbox_name?: string;
  workgroup_id: number;
  workgroup_name?: string;
  priority_override: number | null;
  effective_priority?: number;
  conditions: Record<string, unknown>;
  position?: number;
  enabled: boolean;
}

export interface WorkgroupDetail extends WorkgroupSummary {
  members: WorkgroupMemberItem[];
  routing_rules: RoutingRuleItem[];
}

export interface WorkspaceMemberOption {
  user_id: number;
  name: string;
  email: string;
  role: OmniRole;
  initials: string;
}

/** Somebody who can receive a conversation. */
export type TransferAgent = Omit<WorkspaceMemberOption, 'email'>;

export interface AgentCapacity {
  chat: number | null;
  email: number | null;
}

export interface CapacitySettings {
  check_on_agents_capacity: boolean;
  agents_capacity: number;
}

/** Phase 11 S2: an invitation as the invited person sees it. */
export interface MyInvitation {
  id: number;
  workspace_name: string;
  role: OmniRole;
  state: 'pending' | 'accepted' | 'rejected';
  inviter_name: string | null;
  created_at: string;
}

/** Phase 11 S2: an invitation as an Admin of the workspace sees it. */
export interface WorkspaceInvitation {
  id: number;
  name: string;
  email: string;
  role: OmniRole;
  status: 'pending' | 'expired' | 'accepted' | 'rejected';
  initials: string;
  expires_at: string;
  created_at: string;
}

/** `link` comes once, and only from a server that cannot send e-mail. */
export interface SentInvitation {
  invitation: WorkspaceInvitation;
  email_sent: boolean;
  link?: string;
}

/** Phase 11 S1: one active member of the current workspace (GET /members). */
export interface WorkspaceMember {
  user_id: number;
  name: string;
  email: string;
  role: OmniRole;
  initials: string;
  last_activity_at: string | null;
  capacity?: AgentCapacity;
}

export interface NotReadyReasonItem {
  id: number;
  name: string;
  position: number;
}

export interface ConversationLabelItem {
  id: number;
  title: string;
  slug: string;
  color: string;
  position: number;
}

export interface LivechatSettingsConfig {
  agent_disconnect_timeout_sec: number;
  livechat_history_duration_min: number;
  show_metadata: boolean;
  show_aggregated_sessions: boolean;
  show_all_filters: boolean;
  filter_by_assigned_workgroup: boolean;
  default_handover_timeout_sec: number;
  /** Workspace On/Off switches (wayfinder #18); Off when absent, written by an Admin only. */
  agent_assist_enabled?: boolean;
  voice_note_transcription_enabled?: boolean;
  mask_personal_data_enabled?: boolean;
  /** Mask card numbers (wayfinder #28): independent of Mask personal data; On when absent. */
  mask_card_numbers_enabled?: boolean;
  /** Q2 web search (sub-switch of Agent Assist) & allowed domains; Off / empty when absent. */
  web_search_enabled?: boolean;
  /** C5 automatic web search when KB finds no source (sub-switch of web_search_enabled); Off by default. */
  auto_web_search_enabled?: boolean;
  web_search_allowed_domains?: string[];
  /** Q3 customer sentiment; Off when absent. */
  customer_sentiment_enabled?: boolean;
  /** Q4 nightly AI evaluation; Off when absent. */
  ai_evaluation_enabled?: boolean;
  /** Writing Assistant for agents; Off when absent. */
  writing_assistant_enabled?: boolean;
  contact_merge_enabled?: boolean;
  csat_survey_enabled?: boolean;
  /** An unsatisfied customer may ask for an agent; needs the survey. */
  csat_agent_request_enabled?: boolean;
  /** Auto private replies to comments; Off when absent. */
  comment_rules_enabled?: boolean;
  store_events_enabled?: boolean;
  /** Tell customers that a machine answers; Off when absent. */
  bot_notice_enabled?: boolean;
}

export interface LivechatSettingsResponse {
  livechat_settings: LivechatSettingsConfig;
  not_ready_reasons: NotReadyReasonItem[];
  labels: ConversationLabelItem[];
}

export interface AgentStateRecord {
  user_id: number;
  user_name?: string;
  state: AgentPresenceState;
  not_ready_reason_id: number | null;
  not_ready_reason_name: string | null;
  since: string;
  duration_sec: number;
  last_heartbeat_at: string | null;
  disconnected_at: string | null;
}

export interface AgentWorkgroupReadinessItem {
  workgroup_id: number;
  workgroup_name: string;
  allow_agent_readiness: boolean;
  agent_ready: boolean;
}

export interface MyAgentStateResponse {
  agent_state: AgentStateRecord;
  not_ready_reasons: NotReadyReasonItem[];
  workgroups: AgentWorkgroupReadinessItem[];
}

export interface QueueEntryItem {
  id: number;
  conversation_id: number;
  workgroup_id: number;
  workgroup_name?: string;
  status: 'queued' | 'assigned' | 'completed' | 'abandoned';
  priority: number;
  required_skills: string[];
  assigned_user_id: number | null;
  assigned_user_name?: string | null;
  handover_count: number;
  enqueued_at: string;
  assigned_at: string | null;
  handover_deadline_at: string | null;
}

export interface InboxChannelInfo {
  id: number;
  inbox_id: number;
  name: string;
  kind: string;
  product_catalog?: boolean;
}

export interface InboxUserBrief {
  id: number;
  name: string;
  initials: string;
}

export interface InboxLabelPill {
  id: number | null;
  slug: string;
  title: string;
  color: string;
}

export interface InboxContactSummary {
  id: number;
  name: string;
  email: string | null;
  phone_number: string | null;
  initials: string;
}

export interface InboxContactFull extends InboxContactSummary {
  tags: string[];
  gender: string | null;
  age: string | number | null;
  preferred_language: string | null;
  country: string | null;
  location: string | null;
  custom_attributes: Record<string, unknown>;
  metadata: Record<string, unknown>;
}

export interface InboxMessagePreview {
  id: number;
  content: string;
  has_attachment: boolean;
  missing_attachment_type?: string | null;
  message_type: string;
  created_at: string;
}

export interface InboxAttachmentItem {
  id: number;
  message_id: number;
  file_type: string;
  filename: string;
  content_type: string;
  byte_size: number;
  data_url: string | null;
  created_at: string;
}

export type SentimentValue = 'negative' | 'neutral' | 'positive' | 'unknown';
export type SentimentOverrideValue = 'negative' | 'neutral' | 'positive';

export interface ConversationSentiment {
  value: SentimentValue;
  source: 'ai' | 'human';
  ai_sentiment: SentimentValue | null;
  human_sentiment: SentimentOverrideValue | null;
  message_id: number | null;
  evidence_message_ids: number[];
  evidence: Array<{ id: number; content: string }>;
}

export type SlaTargetKind = 'first_response' | 'next_response' | 'resolution';

export interface SlaClock {
  policy: string;
  kind: SlaTargetKind;
  paused: boolean;
  due_at: string | null;
  warn_at: string | null;
  /** Due time of the running response target, what the waiting lamp fills towards. */
  answer_due_at: string | null;
}

export interface SlaPolicy {
  id: number;
  name: string;
  business_hours: boolean;
  first_response_min: number | null;
  next_response_min: number | null;
  resolution_min: number | null;
  warn_before_min: number;
  notify_warning: boolean;
  notify_breach: boolean;
  inbox_ids: number[];
  workgroup_ids: number[];
  priorities: string[];
  contact_tags: string[];
}

export interface SlaSettings {
  enabled: boolean;
  policies: SlaPolicy[];
  options: {
    channels: { id: number; name: string }[];
    workgroups: { id: number; name: string }[];
    contact_tags: string[];
  };
}

export interface SlaReportRow {
  id: number;
  name: string;
  met: number;
  missed: number;
  hit_rate: number | null;
}

export interface SlaReportResponse {
  timezone: string;
  kpis: { met: number; missed: number; hit_rate: number | null; breached_conversations: number };
  policies: SlaReportRow[];
  workgroups: SlaReportRow[];
  agents: SlaReportRow[];
}

export interface InboxConversationSummary {
  id: number;
  display_id: number;
  status: 'open' | 'resolved' | 'pending' | 'snoozed';
  snoozed_until: string | null;
  priority: string | null;
  last_activity_at: string | null;
  /** Since the customer's first message without an answer; null when nobody waits. */
  waiting_since?: string | null;
  created_at: string;
  unread_count: number;
  can_reply: boolean;
  is_bot_handled: boolean;
  channel: InboxChannelInfo;
  workgroup: { id: number; name: string; priority: number } | null;
  assignee: InboxUserBrief | null;
  contact: InboxContactSummary | null;
  labels: InboxLabelPill[];
  last_message: InboxMessagePreview | null;
  sentiment?: ConversationSentiment | null;
  from_ad?: boolean;
  /** Present only while SLA policies are On. */
  sla?: SlaClock | null;
  /** When the server read this row, in microseconds: of two copies the later one counts. */
  read_us?: number;
  /** last_activity_at in microseconds, for the order. */
  activity_us?: number | null;
  /** The place of this row in the list: `after` of the next page. */
  cursor?: string;
}

export interface AdReferral {
  message_id: number | null;
  platform: 'whatsapp' | 'messenger' | 'instagram';
  source_type: 'ad' | 'post' | 'link';
  ad_id: string | null;
  title: string | null;
  body: string | null;
  url: string | null;
  image_url: string | null;
  video_url: string | null;
  ref: string | null;
  received_at: string;
}

export interface InboxConversationDetail extends Omit<InboxConversationSummary, 'contact'> {
  /** Some or all messages were deleted after the time the company keeps them. */
  messages_deleted_at?: string | null;
  contact: InboxContactFull | null;
  /** The newest of `events`. */
  last_event_id?: number | null;
  read_only: boolean;
  investigate_mode?: boolean;
  is_assignee: boolean;
  requires_join: boolean;
  can_join: boolean;
  can_whisper: boolean;
  can_note?: boolean;
  can_write: boolean;
  queue_entry: {
    id: number;
    status: string;
    priority: number;
    handover_count: number;
    enqueued_at: string;
    assigned_at: string | null;
    handover_deadline_at: string | null;
  } | null;
  ad_referral?: AdReferral | null;
  social_post?: import('@/modules/socialPost/api').SocialPost | null;
  social_comments: Array<{
    id: number;
    platform: string;
    author_name: string;
    body: string;
    is_hidden: boolean;
    is_deleted: boolean;
    replied_at: string | null;
    replied_dm_at: string | null;
  }>;
  csat?: { rating: 'satisfied' | 'not_satisfied'; comment: string | null } | null;
}

export interface InboxMessageItem {
  id: number;
  conversation_id: number;
  content: string;
  message_type: 'incoming' | 'outgoing' | 'activity' | 'template';
  mode: 'message' | 'whisper' | 'note' | 'template' | 'activity';
  private: boolean;
  status: string;
  external_error: string | null;
  sender_type: string | null;
  sender_id: number | null;
  sender_name: string;
  sender_initials: string;
  content_attributes: Record<string, unknown>;
  template_params: Record<string, unknown> | null;
  attachments: InboxAttachmentItem[];
  created_at: string;
}

export interface InboxConversationEventItem {
  id: number;
  event_type: string;
  summary: string;
  actor_user_id: number | null;
  actor_name: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
}

export interface InboxScopeCounts {
  all: number;
  my_assigned: number;
  all_assigned: number;
  my_snoozed: number;
  all_snoozed: number;
  unassigned: number;
  my_resolved: number;
  all_resolved: number;
  with_bot: number;
}

export interface InboxConversationsResponse {
  conversations: InboxConversationSummary[];
  meta: {
    total: number;
    page: number;
    per_page: number;
    scope: string;
    scope_counts: InboxScopeCounts;
    history_cutoff_at: string | null;
    show_all_filters: boolean;
    show_metadata: boolean;
    show_aggregated_sessions: boolean;
    filtered_by_assigned: boolean;
    sla_enabled?: boolean;
    /** When the server read the list, and the counters it shares between people (microseconds). */
    listed_us?: number;
    counted_us?: number;
  };
}

export interface InboxConversationDetailResponse {
  conversation: InboxConversationDetail;
  messages: InboxMessageItem[];
  events: InboxConversationEventItem[];
}

export interface InboxSessionItem {
  conversation_id: number;
  display_id: number;
  status: string;
  workgroup_name: string | null;
  labels: InboxLabelPill[];
  started_at: string;
  ended_at: string | null;
  messages_count: number;
}

export interface InboxTicketItem {
  id: number;
  ticket_number?: number;
  display_number: string | number;
  subject: string;
  description_html: string;
  ticket_type?: string;
  status: 'open' | 'in_progress' | 'pending' | 'resolved' | 'closed';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category: string | null;
  tags: string[];
  custom_attributes?: Record<string, unknown>;
  inbox_id?: number | null;
  inbox_name?: string | null;
  conversation_id: number | null;
  contact_id: number | null;
  contact_name: string | null;
  assignee_id: number | null;
  assignee_name: string | null;
  workgroup_id: number | null;
  workgroup_name?: string | null;
  created_by_user_id?: number | null;
  created_by_name?: string | null;
  created_by_initials?: string;
  due_at?: string | null;
  overdue?: boolean;
  can_edit?: boolean;
  can_delete_attachments?: boolean;
  can_delete?: boolean;
  contact?: { id: number; name: string; email: string | null; phone_number: string | null } | null;
  conversation?: { id: number; display_id: number; status: string; inbox_name: string | null } | null;
  attachments: Array<{
    id: number;
    filename: string;
    content_type: string;
    byte_size: number;
    download_url?: string | null;
  }>;
  created_at: string;
  updated_at: string;
}

// Phase 5: Ticketing, Contacts, FAQ & Custom Fields Templates
export interface CustomFieldDefinitionItem {
  id?: number;
  field_key: string;
  label: string;
  label_ar?: string;
  field_type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect' | 'checkbox' | 'url' | 'email' | 'phone';
  required: boolean;
  options: string[];
  placeholder?: string;
  default_value?: string | null;
  position: number;
}

export interface CustomFieldTemplateItem {
  id: number;
  name: string;
  description: string;
  entity_type: 'contact' | 'ticket';
  active: boolean;
  fields_count: number;
  fields: CustomFieldDefinitionItem[];
  created_at: string;
  updated_at: string;
}

export interface TicketOptionsResponse {
  types: string[];
  priorities: string[];
  statuses: string[];
  channels: Array<{ inbox_id: number; name: string; channel_kind: string }>;
  workgroups: Array<{ id: number; name: string; member_user_ids: number[] }>;
  assignees: Array<{ id: number; name: string; initials: string; workgroup_ids: number[]; inbox_ids: number[] }>;
  custom_field_templates: CustomFieldTemplateItem[];
}

export interface TicketSavedFilterItem {
  id: number;
  name: string;
  is_shared: boolean;
  filters: Record<string, unknown>;
  created_by_user_id: number;
  can_edit: boolean;
  created_at: string;
  updated_at: string;
}

export interface TicketPendingUploadItem {
  signed_id: string;
  filename: string;
  content_type: string;
  byte_size: number;
  url: string;
}

export interface ContactDeletePreview {
  conversations_count: number;
  messages_count: number;
  tickets_count: number;
  is_online: boolean;
  has_open_conversations: boolean;
  has_open_tickets: boolean;
}

export interface ContactRecordItem {
  id: number;
  name: string;
  initials: string;
  email: string | null;
  phone_number: string | null;
  location: string | null;
  country: string | null;
  country_code?: string | null;
  gender: string | null;
  age: string | number | null;
  preferred_language: string | null;
  tags: string[];
  custom_attributes: Record<string, unknown>;
  other_phone_numbers?: string[];
  other_emails?: string[];
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
  delete_preview?: ContactDeletePreview;
}

export interface ContactNoteItem {
  id: number;
  content: string;
  user_id: number | null;
  user_name: string | null;
  created_at: string;
}

export interface ContactDetailResponse {
  contact: ContactRecordItem;
  conversations: Array<{
    id: number;
    display_id: number;
    status: string;
    inbox_name: string | null;
    assignee_name: string | null;
    created_at: string;
    last_activity_at: string | null;
  }>;
  tickets: InboxTicketItem[];
  notes: ContactNoteItem[];
}

export interface ContactTagItem {
  id: number;
  name: string;
  title: string;
  slug: string;
  color: string;
  description: string;
  contacts_count: number;
}

export interface ContactImportStatusItem {
  id: number;
  name: string;
  status: string;
  total_records: number;
  processed_records: number;
  stats: Record<string, unknown>;
  errors_count: number;
  errors: Array<{ id: number; row_number?: number; error_code: string; message: string; source_object_id?: string }>;
  failed_records_url: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface ContactImportDryRunResponse {
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  preview: Array<{ row: number; name?: string; email?: string; phone_number?: string; labels?: string; valid: boolean; error?: string | null }>;
  errors: Array<{ row: number; message: string }>;
}

export interface FaqRecordItem {
  id: number;
  language: string;
  title: string;
  answer: string;
  category: string;
  position: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FaqImportResponse {
  imported_count: number;
  updated_count: number;
  skipped_count: number;
  total_rows: number;
  valid_rows?: number;
  duration_ms: number;
  preview: Array<{ row: number; title: string; answer: string; language: string; category?: string; valid: boolean; error?: string | null }>;
  errors: Array<{ row: number; message: string }>;
}

export interface BinaryExportResult {
  blob: Blob;
  filename: string;
  contentType: string;
  truncated: boolean;
  limit: number;
  total: number;
  /** Rows actually written to the file (X-Omni-Export-Exported). */
  exported?: number;
}

/** A person who can open the conversation and can be mentioned in its private messages. */
export interface MentionableMember {
  id: number;
  name: string;
  initials: string;
}

export interface MentionItem {
  id: number;
  conversation_id: number;
  display_id: number;
  sender_name: string | null;
  read_at: string | null;
  created_at: string;
}

export interface CannedResponseItem {
  id: number;
  short_code: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface WhatsappTemplateItem {
  name: string;
  language: string;
  category: string;
  status: string;
  components: Array<Record<string, unknown>>;
  body_text: string;
  variable_count: number;
  parameter_format?: 'positional' | 'named';
  header?: { format: string; has_variable?: boolean } | null;
  body_variables?: string[];
  buttons?: Array<{ type: string; url_has_variable: boolean; text: string }>;
}

export type CampaignStatus = 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';

export interface Campaign {
  id: number;
  name: string;
  channel: { id: number | null; name: string; phone_masked: string | null };
  status: CampaignStatus;
  pause_reason: string | null;
  created_at: string;
  counters: {
    total: number; sent: number; delivered: number; read: number; failed: number; replied: number; skipped: number;
    /** With sent and failed these make the total. */
    pending?: number; held?: number; unknown?: number; cancelled?: number; suppressed?: number;
  };
  template_name: string;
  language: string;
  scheduled_at?: string | null;
  /** Why rows were left out: in the create answer. */
  skipped?: Record<string, number>;
  /** Quiet hours hold a running campaign until then. */
  quiet_until?: string | null;
  /** Only on a paused campaign. */
  restriction?: ChannelRestriction | null;
}

/** What Meta restricted on a number. `confirmable`: the server takes an admin's "Meta lifted it". */
export interface ChannelRestriction {
  reason: string;
  until: string | null;
  active: boolean;
  confirmable: boolean;
}

export interface CampaignsPage {
  data: Campaign[];
  pagination: { total: number; limit: number; page: number; totalPages: number };
}

export interface CampaignDetail extends Campaign {
  budget_fallback_used?: boolean;
  failure_reasons?: Array<{ error_code: string | null; error_title: string; count: number }>;
}

export interface CampaignRecipient {
  id: number;
  /** Masked; 'erased' after retention, 'BSUID' when WhatsApp gave no number. */
  phone_masked: string;
  status: string;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  failed_at: string | null;
  replied_at: string | null;
  /** Meta's number, or one of our own words (timeout, frequency_cap…). */
  error_code: string | null;
  error_title: string | null;
  conversation_id: number | null;
}

export interface CampaignRecipientsPage {
  data: CampaignRecipient[];
  pagination: CampaignsPage['pagination'];
}

export interface AdminAlert {
  id: number;
  action: string;
  target_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditLogItem {
  id: number;
  action: string;
  actor_user_id: number | null;
  actor_name?: string | null;
  actor_email?: string | null;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  user_agent?: string | null;
  created_at: string;
}

export interface AuditLogListParams {
  actor?: string;
  action?: string;
  from?: string;
  to?: string;
  page?: number;
  per_page?: number;
}

export interface AuditLogListResponse {
  audit_logs: AuditLogItem[];
  total: number;
  page: number;
  per_page: number;
  timezone?: string;
  actions?: string[];
}

export interface MessagingLimit {
  tier: string | null;
  unique_contacts_per_24h: number | null;
  template_sent_24h: number;
  quality_rating: string | null;
  checked_at: string | null;
}

export interface CampaignConsent {
  source: string;
  given_at?: string;
  evidence_ref?: string;
}

export interface CampaignAudienceUpload {
  id: number;
  file_name: string;
  columns: string[];
  row_count: number;
  valid_count: number;
  skipped: Record<string, number>;
  first_row: { phone_masked: string; values: string[] } | null;
}

export interface CampaignCreatePayload {
  idempotency_key: string;
  name: string;
  channel_id: number;
  template_name: string;
  language: string;
  audience_upload_id: number;
  confirm_restriction_lifted?: boolean;
  static_params: Record<string, string | number>;
  scheduled_at?: string;
}

export interface InboxTroubleshootResponse {
  conversation_id: number;
  display_id: number;
  can_reply: boolean;
  channel: { id: number | null; kind: string | null; name: string; status: string };
  queue_entry: Record<string, unknown> | null;
  failed_messages: Array<{ id: number; content: string; error: string | null; created_at: string }>;
}

export interface InboxFlowsAuditResponse {
  events: InboxConversationEventItem[];
  queue_history: Array<Record<string, unknown>>;
  /** The conversation's flow runs; `null` when omni-flows did not answer. */
  runs?: FlowRunSummary[] | null;
}

export type MonitorStatusKey =
  | 'with_operator'
  | 'queued'
  | 'pending'
  | 'active'
  | 'snoozed'
  | 'resolved';

export interface MonitorOverviewCounts {
  all: number;
  /** Conversations past an SLA due time; only while SLA policies are On. */
  late?: number;
  with_operator: number;
  queued: number;
  pending: number;
  active: number;
  snoozed: number;
  resolved: number;
}

export interface MonitorSweeperStats {
  last_run_at: string | null;
  last_duration_ms: number;
  sample_count: number;
  min_gap_sec: number | null;
  avg_gap_sec: number | null;
  max_gap_sec: number | null;
}

export interface MonitorCadenceInfo {
  cron_poll_interval_sec: number;
  sweeper_queue: string;
  sweepers: Record<string, MonitorSweeperStats>;
}

export interface MonitorOverviewResponse {
  overview: MonitorOverviewCounts;
  meta: {
    computed_at: string;
    day_start_at: string;
    timezone: string;
    cached: boolean;
    filtered_by_assigned: boolean;
    cadence: MonitorCadenceInfo;
  };
}

export interface MonitorWorkgroupRow {
  id: number;
  name: string;
  priority: number;
  ready_members: number;
  total_members: number;
  with_operator: number;
  queued: number;
  pending: number;
  active: number;
  snoozed: number;
  resolved: number;
  longest_handle_sec: number;
  longest_handle_since: string | null;
  longest_wait_sec: number;
  longest_wait_since: string | null;
  full_capacity?: boolean;
  capacity?: { chat: number; email: number };
  active_by_medium?: { chat: number; email: number };
}

export interface MonitorWorkgroupsResponse {
  workgroups: MonitorWorkgroupRow[];
  meta: {
    total: number;
    computed_at: string;
    filtered_by_assigned: boolean;
  };
}

export interface MonitorMemberGroupRef {
  id: number;
  name: string;
  agent_ready: boolean;
}

export interface MonitorMemberRow {
  user_id: number;
  name: string;
  email: string;
  initials: string;
  role: OmniRole;
  state: AgentPresenceState;
  not_ready_reason_id: number | null;
  not_ready_reason_name: string | null;
  state_since: string | null;
  status_duration_sec: number;
  assigned_groups_count: number;
  assigned_groups: MonitorMemberGroupRef[];
  pending: number;
  active: number;
  longest_handle_sec: number;
  longest_handle_since: string | null;
  longest_wait_sec: number;
  longest_wait_since: string | null;
  full_capacity?: boolean;
  capacity?: { chat: number; email: number };
  active_by_medium?: { chat: number; email: number };
}

export interface MonitorMembersResponse {
  members: MonitorMemberRow[];
  meta: {
    total: number;
    computed_at: string;
    filtered_by_assigned: boolean;
  };
}

export interface MonitorLabelPill {
  slug: string;
  title: string;
  color: string;
}

export interface MonitorInteractionRow {
  id: number;
  display_id: number;
  monitor_status: MonitorStatusKey;
  chatwoot_status: string;
  contact: {
    id: number;
    name: string;
    email: string | null;
    phone_number: string | null;
    initials: string;
  } | null;
  channel: {
    id: number;
    inbox_id: number;
    name: string;
    kind: string;
  };
  workgroup: { id: number; name: string } | null;
  assignee: { id: number; name: string; initials: string } | null;
  labels: MonitorLabelPill[];
  created_at: string;
  last_activity_at: string;
  waiting_since: string | null;
  can_open_live: boolean;
}

export interface MonitorInteractionsResponse {
  interactions: MonitorInteractionRow[];
  meta: {
    total: number;
    page: number;
    per_page: number;
    computed_at: string;
    filtered_by_assigned: boolean;
  };
}

export interface AgentStateLogItem {
  id: number;
  user_id: number;
  user_name: string | null;
  previous_state: AgentPresenceState | null;
  state: AgentPresenceState;
  not_ready_reason_id: number | null;
  reason_name: string | null;
  source: string;
  changed_by_user_id: number | null;
  started_at: string;
  ended_at: string | null;
  duration_sec: number | null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Parsed JSON error body, when the server sent one. */
    public readonly body?: unknown
  ) {
    super(message);
  }
}

/**
 * 409 body of `PATCH /agent-state` when an agent with open
 * conversations asks to go offline without `confirm_release`.
 */
export interface OpenConversationsConflict {
  error: 'open_conversations';
  message: string;
  open_conversations_count: number;
  /** At most 20 of the open conversations. */
  conversations: Array<{ id: number; display_id: number; contact_name: string | null }>;
}

/** The open-conversations conflict carried by an error, or null. */
export function openConversationsConflict(error: unknown): OpenConversationsConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as Partial<OpenConversationsConflict> | undefined;
  if (!body || body.error !== 'open_conversations') return null;
  const conversations = Array.isArray(body.conversations) ? body.conversations : [];
  return {
    error: 'open_conversations',
    message: typeof body.message === 'string' ? body.message : error.message,
    open_conversations_count:
      typeof body.open_conversations_count === 'number'
        ? body.open_conversations_count
        : conversations.length,
    conversations,
  };
}

export interface ApiClientOptions {
  baseUrl?: string;
  getToken: () => string | null;
  getWorkspaceId: () => number | null;
}

// Phase 6: Reports & Shifts Types
/**
 * Report request / export params. A string[] value is a free-text
 * multi filter and is sent as repeated `key[]=` params (R8 B3).
 */
export type ReportQueryParams = Record<
  string,
  string | number | boolean | string[] | undefined | null
>;

export interface ReportsCatalogOptions {
  timezone: string;
  restricted_scope: boolean;
  sales_api_key_prefix: string | null;
  workgroups: Array<{ id: number; name: string }>;
  channels: Array<{ id: number; name: string; platform: string }>;
  platforms: string[];
  agents: Array<{ id: number; name: string; email: string }>;
  labels: Array<{ id: number; title: string; color: string }>;
  dissatisfaction_reasons: string[];
  sales_types: string[];
  sales_root_causes: string[];
  sales_lead_scores: string[];
  sla_enabled?: boolean;
}

export interface ReportsCatalogResponse {
  dashboards: Array<{ slug: string; route: string; category: 'primary' | 'agents' }>;
  options: ReportsCatalogOptions;
}

export interface HomeReportsSummaryResponse {
  timezone: string;
  last_24h: { count: number; prev_count: number; delta_pct: number };
  this_week: { count: number; prev_count: number; delta_pct: number };
}

export interface ReportPagination {
  page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

export interface LivePerformanceReportResponse {
  tab: string;
  date: string;
  timezone: string;
  notice: string;
  kpis: {
    total_conversations: number;
    routed_conversations: number;
    handled_conversations: number;
    abandoned_conversations: number;
    misses_count: number;
    misses_impacted_count?: number;
    transfers_count: number;
    manual_joined_count: number;
    avg_first_response_sec: number;
    avg_resolution_sec: number;
    avg_handle_time_sec?: number;
    avg_wait_sec?: number;
    operational_routed_conversations?: number;
    avg_operational_wait_sec?: number;
  };
  series: Array<{
    hour: number;
    label: string;
    total: number;
    routed: number;
    handled: number;
    resolved?: number;
    abandoned: number;
  }>;
  by_channel?: HistoricalBreakdownRow[];
  by_platform?: HistoricalBreakdownRow[];
  by_workgroup?: HistoricalBreakdownRow[];
  by_agent?: HistoricalBreakdownRow[];
  by_day_hour?: Array<{
    hour: number;
    total: number;
    routed: number;
    resolved: number;
    abandoned: number;
    avg_wait_sec: number;
    avg_operational_wait_sec: number;
    avg_first_response_sec: number;
    avg_handle_time_sec: number;
  }>;
  handled_rows?: Array<Record<string, unknown>>;
  handled_pagination?: ReportPagination;
  rows: Array<Record<string, unknown>>;
  pagination: ReportPagination;
}

export interface HistoricalTrendPoint {
  bucket: string;
  total: number;
  routed?: number;
  resolved: number;
  abandoned: number;
}

export interface HistoricalBreakdownRow {
  id: number | null;
  name: string;
  total: number;
  routed?: number;
  handled?: number;
  abandoned?: number;
  resolved: number;
  resolution_rate_pct: number;
  avg_wait_sec?: number;
  avg_operational_wait_sec?: number;
  avg_first_response_sec: number;
  avg_resolution_sec: number;
  avg_handle_time_sec?: number;
  missed_count?: number;
  transferred_count?: number;
  avg_csat?: number | null;
}

export interface HistoricalPerformanceReportResponse {
  tab: string;
  from: string;
  to: string;
  granularity: string;
  timezone: string;
  kpis: {
    total_conversations: number;
    routed_conversations?: number;
    handled_conversations?: number;
    operational_routed_conversations?: number;
    resolved_conversations: number;
    abandoned_conversations: number;
    resolution_rate_pct: number;
    avg_first_response_sec: number;
    avg_resolution_sec: number;
    avg_handle_time_sec?: number;
    avg_wait_sec: number;
    avg_operational_wait_sec?: number;
    misses_count?: number;
    misses_impacted_count?: number;
    transfers_count?: number;
    manual_joined_count?: number;
  };
  trend: HistoricalTrendPoint[];
  trends?: {
    daily: HistoricalTrendPoint[];
    weekly: HistoricalTrendPoint[];
    monthly: HistoricalTrendPoint[];
  };
  abandoned_trends?: {
    daily: Array<{ bucket: string; abandoned: number }>;
    weekly: Array<{ bucket: string; abandoned: number }>;
    monthly: Array<{ bucket: string; abandoned: number }>;
  };
  by_channel: HistoricalBreakdownRow[];
  by_workgroup: HistoricalBreakdownRow[];
  by_agent: HistoricalBreakdownRow[];
  by_platform?: HistoricalBreakdownRow[];
  by_day_hour?: Array<{
    hour: number;
    total: number;
    routed: number;
    resolved: number;
    abandoned: number;
    avg_wait_sec: number;
    avg_operational_wait_sec: number;
    avg_first_response_sec: number;
    avg_handle_time_sec: number;
  }>;
  metrics_monthly?: Array<{
    bucket: string;
    total: number;
    avg_wait_sec: number;
    avg_operational_wait_sec: number;
    avg_first_response_sec: number;
    avg_handle_time_sec: number;
  }>;
  rows?: Array<Record<string, unknown>>;
  pagination?: ReportPagination;
  handled_rows?: Array<Record<string, unknown>>;
  handled_pagination?: ReportPagination;
}

export interface CsatBreakdownRow {
  name: string;
  total: number;
  csats: number;
  dsats: number;
  csat_score_pct: number;
}

export interface CsatReportResponse {
  tab: string;
  from: string;
  to: string;
  timezone: string;
  /** Workspace CSAT goal line percentage (R7 C7, default 80). */
  csat_goal_pct?: number;
  kpis: {
    csat_score_pct: number;
    avg_rating: number;
    total_responses: number;
    surveys_sent: number;
    response_rate_pct: number;
  };
  distribution: Array<{ rating: number; count: number }>;
  trend: Array<{ bucket: string; total: number; csat_score_pct: number; avg_rating: number }>;
  trends?: {
    daily: Array<{ bucket: string; total: number; csat_score_pct: number; avg_rating: number }>;
    weekly: Array<{ bucket: string; total: number; csat_score_pct: number; avg_rating: number }>;
    monthly: Array<{ bucket: string; total: number; csat_score_pct: number; avg_rating: number }>;
  };
  by_platform?: CsatBreakdownRow[];
  by_channel?: CsatBreakdownRow[];
  by_agent?: CsatBreakdownRow[];
  dissatisfaction_reasons?: Array<{ reason: string; count: number }>;
  responses: Array<{
    id: number;
    conversation_id: number;
    session_id: number;
    contact_name: string | null;
    agent_name: string | null;
    channel_name: string | null;
    platform?: string | null;
    workgroup_name: string | null;
    rating: number;
    dissatisfaction_reason?: string | null;
    feedback_message: string | null;
    sent_at?: string | null;
    created_at: string;
  }>;
  pagination: ReportPagination;
}

export interface AgentsAdherenceRow {
  user_id: number;
  name: string;
  email: string;
  shift_status: 'scheduled' | 'no_shift';
  shift_name: string | null;
  scheduled_min: number;
  ready_min: number;
  adherence_pct: number | null;
  conformance_pct: number | null;
  late_login_min: number;
  late_login_count: number;
  early_logout_min: number;
  early_logout_count: number;
  break_min: number;
  break_overuse_min: number;
}

export type NotReadyAdherenceStatus = 'within_limit' | 'warning' | 'exceeded';

// Reference Agents Adherence model (R7 B6): one shift = one agent on
// one local date, first Ready/Not-Ready to last logout.
export interface ReferenceAdherence {
  thresholds: { warning_min: number; exceeded_min: number };
  kpis: {
    avg_ready_min: number | null;
    avg_not_ready_min: number | null;
    total_shifts: number;
  };
  status_distribution: Array<{ status: NotReadyAdherenceStatus; count: number; pct: number }>;
  score_card: Array<{
    user_id: number;
    name: string;
    pct_shifts_within_limit: number;
    pct_shifts_exceeded: number;
    avg_not_ready_min: number;
    avg_not_ready_count: number;
    longest_not_ready_min: number;
    total_logged_hours: number;
    total_available_hours: number;
    shifts_worked: number;
    avg_shift_hours: number;
    pct_shifts_complete: number;
  }>;
  details: Array<{
    user_id: number;
    name: string;
    shift_date: string;
    shift_start: string | null;
    shift_end: string | null;
    total_shift_hours: number;
    total_not_ready_min: number;
    not_ready_count: number;
    longest_not_ready_min: number;
    not_ready_adherence: NotReadyAdherenceStatus;
    complete: boolean;
  }>;
  breaks: Array<{
    user_id: number;
    name: string;
    shift_date: string;
    break_start: string | null;
    break_end: string | null;
    break_duration_min: number;
    break_number: number;
    break_reason: string | null;
  }>;
  /**
   * Server pagination of the active tab's table (R8 F14): Details on
   * tab 1, Not Ready breakdown on tab 2. `details` / `breaks` hold only
   * that page.
   */
  pagination?: ReportPagination;
}

export interface AgentsAdherenceReportResponse {
  tab: string;
  from: string;
  to: string;
  timezone: string;
  kpis: {
    total_agents: number;
    scheduled_agents: number;
    unscheduled_agents: number;
    avg_adherence_pct: number | null;
    avg_conformance_pct: number | null;
    total_late_logins: number;
    total_early_logouts: number;
    total_break_overuse_min: number;
  };
  agents: AgentsAdherenceRow[];
  reference?: ReferenceAdherence | null;
}

export interface TextSearchReportResponse {
  query: string;
  from: string;
  to: string;
  timezone: string;
  include_private: boolean;
  kpis: { total_matches: number; distinct_conversations: number };
  trend: Array<{ bucket: string; matches: number }>;
  results: Array<{
    message_id: number;
    conversation_id: number;
    session_id: number;
    channel_name: string | null;
    platform: string | null;
    workgroup_name: string | null;
    contact_name: string | null;
    agent_name: string | null;
    message_type: 'incoming' | 'outgoing';
    private: boolean;
    content: string;
    snippet: string;
    created_at: string;
  }>;
  pagination: ReportPagination;
}

/** Sales Insights keys, as `omni-core app/models/omni/conversation_insight.rb` validates them. */
export type SalesOutcome =
  | 'confirmed_sale'
  | 'abandoned_order'
  | 'inquiry_only'
  | 'not_sales'
  | 'still_open';

/** Only for `abandoned_order`, where exactly one is required. */
export type SalesRootCause =
  | 'price'
  | 'out_of_stock'
  | 'payment_issue'
  | 'delivery_cost'
  | 'delivery_time'
  | 'competitor'
  | 'no_response'
  | 'other';

/** `conversation_insights_controller.rb#serialize`. */
export interface SalesInsight {
  conversation_id: number;
  classification: SalesOutcome;
  root_cause: SalesRootCause | null;
  /** 0..1; a decimal column, so Rails sends it as a string. */
  confidence: string | null;
  evidence: string | null;
  corrected_by_id: number | null;
  corrected_at: string | null;
}

export interface SalesInsightsReportResponse {
  from: string;
  to: string;
  timezone: string;
  kpis: {
    total_orders: number;
    converted_orders: number;
    gross_revenue_cents: number;
    avg_order_value_cents: number;
    converted_conversations: number;
    total_conversations: number;
    conversion_rate_pct: number;
    order_rows?: number;
    minimum_sales_value_cents?: number | null;
    average_sales_value_cents?: number | null;
    currency?: string | null;
  };
  classification?: Array<{ label: string; count: number }>;
  root_causes?: Array<{ label: string; count: number }>;
  confirmed_sales_daily?: Array<{ date: string; value: number }>;
  sales_timeline?: Array<{ date: string; value: number }>;
  average_daily_sales?: Array<{ date: string; value: number }>;
  by_queue?: Array<{ queue: string; count: number; value_cents: number }>;
  by_channel: Array<{ channel: string; orders: number; revenue_cents: number }>;
  by_label: Array<{ label: string; orders: number; revenue_cents: number }>;
  orders: Array<{
    id: number;
    external_order_id: string;
    source_platform: string;
    status: string;
    currency: string;
    amount_cents: number;
    campaign_ref: string | null;
    ordered_at: string;
    conversation_id: number | null;
    session_id: number | null;
    channel_name: string | null;
    agent_name: string | null;
    contact_name: string | null;
    source?: string;
    platform?: string | null;
    sales_value_cents?: number | null;
    classification?: string | null;
    root_cause?: string | null;
    lead_score?: string | null;
    queue?: string | null;
  }>;
  pagination: ReportPagination;
}

export interface ConversationsLabelsReportResponse {
  from: string;
  to: string;
  timezone: string;
  kpis: {
    labeled_conversations: number;
    total_conversations: number;
    unique_labels_used: number;
    top_label: string | null;
    unlabeled_pct: number;
  };
  labels: Array<{
    slug: string;
    title: string;
    color: string;
    conversations_count: number;
    pct_of_total: number;
    resolved_pct: number;
    avg_resolution_sec: number;
    avg_handle_time_sec?: number;
  }>;
  labels_by_platform?: Array<{
    title: string;
    platform: string | null;
    conversations_count: number;
  }>;
  sessions?: Array<{
    id: number;
    conversation_id: number;
    session_id: number;
    created_at: string;
    agent_name: string | null;
    workgroup_name: string | null;
    platform: string | null;
    channel_name: string | null;
    label: string;
  }>;
  pagination?: ReportPagination;
}

export interface AgentsActivityReportResponse {
  from: string;
  to: string;
  timezone: string;
  kpis: {
    active_agents: number;
    total_ready_min: number;
    total_not_ready_min: number;
    total_transitions: number;
  };
  agents: Array<{
    user_id: number;
    name: string;
    email: string;
    ready_sec: number;
    not_ready_sec: number;
    offline_sec: number;
    disconnected_sec: number;
    transitions_count: number;
  }>;
  transitions: Array<{
    id: number;
    user_id: number;
    agent_name: string;
    previous_state: string | null;
    state: string;
    reason_name: string | null;
    source: string;
    started_at: string;
    ended_at: string | null;
    duration_sec: number;
  }>;
}

export interface AgentsPerformanceReportResponse {
  from: string;
  to: string;
  timezone: string;
  kpis: {
    total_agents: number;
    total_handled: number;
    total_resolved: number;
    total_misses: number;
    total_tickets: number;
  };
  agents: Array<{
    user_id: number;
    name: string;
    email: string;
    handled: number;
    resolved: number;
    avg_first_response_sec: number;
    avg_resolution_sec: number;
    avg_handle_time_sec?: number;
    misses: number;
    transfers_out: number;
    manual_joins: number;
    avg_csat: number | null;
    csat_responses: number;
    tickets_created: number;
  }>;
}

export interface ReportShiftItem {
  id: number;
  name: string;
  timezone: string;
  start_time: string;
  end_time: string;
  overnight: boolean;
  break_allowance_min: number;
  days_of_week: number[];
  active: boolean;
}

export interface ReportShiftScheduleItem {
  id: number;
  shift_id: number;
  shift_name: string | null;
  user_id: number;
  user_name: string | null;
  effective_from: string;
  effective_to: string | null;
}


// Phase 8: Automation Studio (omni-flows) types. Paths and roles are design section 10;
// list envelope {items,total,page,per_page}, errors {error,message}.
export interface AutomationCategory {
  id: number;
  name: string;
  flow_count?: number;
}

export type AutomationFlowType = 'web_chat' | 'facebook' | 'whatsapp' | 'general';

export interface AutomationColumn {
  name: string;
  /** Row data is keyed by this. */
  key: string;
  type: string;
  options?: string[];
}

/** One entry of `draft_configuration_schema`; its value lives in `draft_configurations[key]`. */
export interface AutomationConfiguration {
  key: string;
  type: string;
  options?: string[];
  dynamic?: boolean;
  dynamic_source?: string;
  columns?: AutomationColumn[];
}

export interface AutomationFlow {
  id: number;
  category_id: number;
  name: string;
  description?: string | null;
  type: AutomationFlowType;
  version_label: string;
  active: boolean;
  created_at: string;
  updated_at?: string;
  last_run_at?: string | null;
  /** Optimistic lock of the draft; a stale value gets 409. */
  draft_revision: number;
  draft_configurations?: Record<string, unknown>;
  draft_configuration_schema?: AutomationConfiguration[];
  draft_translations?: Record<string, Record<string, string>>;
  /** The graph of docs/phase-8-s3-contract.md; its shape is owned by the flow editor. */
  draft?: unknown;
}

export type AutomationDraftPatch = Partial<
  Pick<AutomationFlow, 'draft_configurations' | 'draft_configuration_schema' | 'draft_translations' | 'draft'>
>;

export interface FlowVersion {
  id: number;
  number: number;
  version_label: string;
  published_at: string;
}

/** One version with its graph. */
export type FlowVersionDetail = FlowVersion & { graph?: unknown };

export interface FlowTriggerList {
  items: FlowTrigger[];
  draft_revision: number;
}

export interface FlowTrigger {
  id?: number;
  trigger_key: string;
  trigger_value: string;
  priority: number;
}

export interface FlowTableRow {
  id: number;
  data: Record<string, unknown>;
  active: boolean;
  starts_at: string | null;
  ends_at: string | null;
  updated_at: string;
}

/** `updated_at`: the entry as the editor read it; a newer one is refused with 409. */
export type FlowTableRowChange = Partial<Pick<FlowTableRow, 'data' | 'active' | 'starts_at' | 'ends_at' | 'updated_at'>>;

export interface AutomationList<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
}

export interface AutomationFunctionInput {
  name: string;
  description: string;
  params_schema: Record<string, unknown>;
  call_function: string;
}

export interface AutomationFunction extends AutomationFunctionInput {
  id: number;
  updated_at: string;
}

export type AutomationFunctionRow = Omit<AutomationFunction, 'call_function'>;

export type FlowRunStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'expired' | 'handed_over';

/** One row of `flow_runs`. `platform` is the channel of the run's context. */
export interface FlowRun {
  id: string;
  flow_id: number;
  flow_name: string;
  conversation_id: number | null;
  platform: string | null;
  status: FlowRunStatus;
  executed_steps: number;
  duration_ms: number | null;
  error_type: string | null;
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
}

/** One row of `flow_run_steps`, as stored: a step has several (`start` ... `end` or `error`). */
export interface FlowRunStep {
  /** On a debug or test session's rows: a called flow reports its own steps. */
  run_id?: string;
  ordinal: number;
  step_id: string;
  step_type: string;
  block_name: string;
  event: 'start' | 'execution' | 'end' | 'error' | 'reply' | 'log';
  step_status: 'NEW' | 'PENDING' | 'EXCUTED';
  input: unknown;
  output: unknown;
  duration_ms: number | null;
  created_at: string;
}

export interface FlowRunDetail extends FlowRun {
  steps: FlowRunStep[];
  steps_total: number;
  steps_page: number;
  steps_per_page: number;
}

export interface FlowRunFilters {
  q?: string;
  flow_id?: number;
  status?: FlowRunStatus;
  failed?: boolean;
  /** ISO instants; `to` is not included. */
  from?: string;
  to?: string;
  page?: number;
}

/** What a step sends (docs/phase-8-wire-contract.md, `Item`). */
export interface FlowButton {
  title: string;
  description: string;
  payload: string;
  url?: string;
}

export type FlowMessageItem =
  | { kind: 'text'; text: string }
  | { kind: 'typing'; on: boolean }
  | { kind: 'quick_replies'; text: string; buttons: FlowButton[] }
  | { kind: 'cards'; cards: { title: string; subtitle: string; media_url: string; buttons: FlowButton[] }[] }
  | { kind: 'list'; header: string; body: string; footer: string; action_title: string; rows: FlowButton[] }
  | {
      kind: 'buttons';
      header: { type: string; text?: string; link?: string } | null;
      body: string;
      footer: string;
      buttons: FlowButton[];
    };

/** A Debug or Test run of the saved draft. */
export interface FlowSessionStart {
  mode: 'debug' | 'test';
  event: Record<string, unknown> | null;
}

/** The last event of a session's stream. */
export interface FlowSessionEnd {
  status: FlowRunStatus;
  reason: 'finished' | 'expired' | 'aborted';
  error_type: string | null;
  error_message: string | null;
}

export type FlowRunSummary = Pick<
  FlowRun,
  'id' | 'flow_id' | 'flow_name' | 'status' | 'started_at' | 'finished_at' | 'executed_steps' | 'error_type'
>;

export interface AutomationSettings {
  intent_confidence_threshold: number;
  handover_timeout_sec: number;
  language_detection: boolean;
}

export interface FlowApiKey {
  id: number;
  key_prefix: string;
  created_at: string;
  last_used_at?: string | null;
}

export class OmniApiClient {
  private readonly baseUrl: string;
  /**
   * omni-flows is its own service behind nginx at /flows/ (design §5/§10): design paths such as
   * /v1/categories are /flows/v1/categories. Same token and workspace header as omni-core.
   */
  private readonly flowsBaseUrl = '/flows/v1';
  private readonly getToken: () => string | null;
  private readonly getWorkspaceId: () => number | null;

  constructor(options: ApiClientOptions) {
    this.baseUrl = (options.baseUrl ?? import.meta.env.VITE_API_BASE_URL ?? '/api/omni/v1').replace(/\/+$/, '');
    this.getToken = options.getToken;
    this.getWorkspaceId = options.getWorkspaceId;
  }

  /**
   * The bearer token and active workspace headers every backend call carries.
   * Shared with the omni-ai client (`@/app/aiApi`), so both services see the same identity.
   */
  authHeaders(init?: HeadersInit): Headers {
    const headers = new Headers(init);
    const token = this.getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const wsId = this.getWorkspaceId();
    // A screen of another workspace than the open one names its own.
    if (wsId !== null && !headers.has('X-Omni-Workspace-Id')) {
      headers.set('X-Omni-Workspace-Id', String(wsId));
    }
    return headers;
  }

  async fetchBlob(path: string, init: RequestInit = {}): Promise<Blob> {
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers: this.authHeaders(init.headers) });
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    return res.blob();
  }

  async request<T>(path: string, init: RequestInit = {}, baseUrl: string = this.baseUrl): Promise<T> {
    const headers = this.authHeaders(init.headers);
    headers.set('Accept', 'application/json');
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      let errBody: { message?: string; error?: string } | undefined;
      try {
        errBody = (await res.json()) as { message?: string; error?: string };
        msg = errBody.message || errBody.error || msg;
      } catch {
        // Ignore non-JSON error body
      }
      throw new ApiError(res.status, msg, errBody);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  }

  getMe(): Promise<MeResponse> {
    return this.request<MeResponse>('/me');
  }

  // Phase 11 S2: the invited person, whatever workspace is open.
  listMyInvitations(state: MyInvitation['state']): Promise<{ invitations: MyInvitation[] }> {
    return this.request<{ invitations: MyInvitation[] }>(`/me/invitations?state=${state}`);
  }

  claimInvitation(token: string): Promise<{ invitation: MyInvitation }> {
    return this.request<{ invitation: MyInvitation }>('/me/invitations/claim', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  }

  answerInvitation(id: number, answer: 'accept' | 'reject'): Promise<unknown> {
    return this.request<unknown>(`/me/invitations/${id}/${answer}`, { method: 'POST' });
  }

  /** Behind an invitation link, before the sign-in: does the person have an account already? */
  lookAtInvitation(token: string): Promise<{ account: boolean }> {
    return this.request<{ account: boolean }>('/invitation-links/look', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
  }

  openInvitation(token: string, password: string): Promise<{ email: string }> {
    return this.request<{ email: string }>('/invitation-links/open', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    });
  }

  updatePreferences(preferredLocale: SupportedLocale): Promise<{ user: OmniUserProfile }> {
    return this.request<{ user: OmniUserProfile }>('/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ preferred_locale: preferredLocale }),
    });
  }

  logout(): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
  }

  listWorkspaces(query = ''): Promise<{ workspaces: OmniWorkspaceSummary[] }> {
    const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
    return this.request<{ workspaces: OmniWorkspaceSummary[] }>(`/workspaces${qs}`);
  }

  updateWorkspaceBranding(
    workspaceId: number,
    branding: WorkspaceBranding
  ): Promise<{ workspace_id: number; branding: WorkspaceBranding }> {
    return this.request<{ workspace_id: number; branding: WorkspaceBranding }>(
      `/workspaces/${workspaceId}/branding`,
      {
        method: 'PATCH',
        body: JSON.stringify(branding),
      }
    );
  }

  getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>('/health');
  }

  listChannelHealth(): Promise<{ channels: ChannelHealthItem[] }> {
    return this.request<{ channels: ChannelHealthItem[] }>('/channels/health');
  }

  listChannels(params: { q?: string; kind?: string; page?: number; per_page?: number } = {}): Promise<ChannelsListResponse> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.kind) sp.set('kind', params.kind);
    if (params.page) sp.set('page', String(params.page));
    if (params.per_page) sp.set('per_page', String(params.per_page));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<ChannelsListResponse>(`/channels${qs}`);
  }

  getChannel(id: number | string): Promise<{ channel: ChannelDetail }> {
    return this.request<{ channel: ChannelDetail }>(`/channels/${id}`);
  }

  createChannel(payload: Record<string, unknown>): Promise<{ channel: ChannelDetail }> {
    return this.request<{ channel: ChannelDetail }>('/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateChannel(id: number | string, payload: Record<string, unknown>): Promise<{ channel: ChannelDetail }> {
    return this.request<{ channel: ChannelDetail }>(`/channels/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  deleteChannel(id: number | string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/channels/${id}`, { method: 'DELETE' });
  }

  rotateChannelHmac(id: number | string): Promise<{ hmac_token: string; channel: ChannelDetail }> {
    return this.request<{ hmac_token: string; channel: ChannelDetail }>(`/channels/${id}/rotate-hmac`, {
      method: 'POST',
    });
  }

  subscribeWhatsappWebhook(id: number | string): Promise<{ channel: ChannelDetail }> {
    return this.request(`/channels/${id}/subscribe-webhook`, { method: 'POST' });
  }

  syncWhatsappTemplates(id: number | string): Promise<{ queued: boolean; channel_id: number }> {
    return this.request<{ queued: boolean; channel_id: number }>(`/channels/${id}/sync-templates`, {
      method: 'POST',
    });
  }

  getChannelMessagingLimit(id: number): Promise<MessagingLimit> {
    return this.request(`/channels/${id}/messaging-limit`);
  }

  listCampaigns(page = 1, limit = 20, filters: { q?: string; status?: string } = {}): Promise<CampaignsPage> {
    const query = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (filters.q) query.set('q', filters.q);
    if (filters.status) query.set('status', filters.status);
    return this.request(`/campaigns?${query}`);
  }

  listAdminAlerts(): Promise<{ audit_logs: AdminAlert[] }> {
    return this.request('/audit-logs?alerts=true&limit=10');
  }

  listAuditLogs(params: AuditLogListParams = {}): Promise<AuditLogListResponse> {
    const qs = this.buildQueryString(params as Record<string, unknown>);
    return this.request<AuditLogListResponse>(`/audit-logs${qs}`);
  }

  exportAuditLogs(
    params: Omit<AuditLogListParams, 'page' | 'per_page'> = {}
  ): Promise<BinaryExportResult> {
    return this.downloadBinaryExport(
      '/audit-logs/export',
      params as Record<string, unknown>,
      'audit-logs.csv'
    );
  }

  getCampaign(id: number): Promise<CampaignDetail> {
    return this.request(`/campaigns/${id}`);
  }

  listCampaignRecipients(id: number, page = 1, limit = 20): Promise<CampaignRecipientsPage> {
    return this.request(`/campaigns/${id}/recipients?page=${page}&limit=${limit}`);
  }

  createCampaign(payload: CampaignCreatePayload): Promise<Campaign> {
    return this.request('/campaigns', { method: 'POST', body: JSON.stringify(payload) });
  }

  cancelCampaign(id: number): Promise<Campaign> {
    return this.request(`/campaigns/${id}/cancel`, { method: 'POST' });
  }

  resumeCampaign(id: number, restrictionLifted = false): Promise<Campaign> {
    return this.request(`/campaigns/${id}/resume`, {
      method: 'POST',
      ...(restrictionLifted ? { body: JSON.stringify({ confirm_restriction_lifted: true }) } : {}),
    });
  }

  uploadCampaignAudience(channelId: number, file: File, consent: CampaignConsent | null): Promise<CampaignAudienceUpload> {
    const form = new FormData();
    form.set('channel_id', String(channelId));
    form.set('file', file);
    if (consent) form.set('consent', JSON.stringify(consent));
    return this.request('/campaigns/audience-uploads', { method: 'POST', body: form });
  }

  listChannelComments(id: number | string): Promise<{ comments: SocialCommentItem[] }> {
    return this.request<{ comments: SocialCommentItem[] }>(`/channels/${id}/comments`);
  }

  replySocialComment(id: number | string, message: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/social-comments/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  }

  replySocialCommentDm(id: number | string, message: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/social-comments/${id}/reply-dm`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  }

  toggleHideSocialComment(id: number | string, hidden?: boolean): Promise<{ ok: boolean; is_hidden: boolean }> {
    return this.request<{ ok: boolean; is_hidden: boolean }>(`/social-comments/${id}/toggle-hide`, {
      method: 'POST',
      body: JSON.stringify(hidden === undefined ? {} : { hidden }),
    });
  }

  deleteSocialComment(id: number | string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(`/social-comments/${id}`, { method: 'DELETE' });
  }

  getLanguageSettings(): Promise<{ language_settings: LanguageSettings }> {
    return this.request<{ language_settings: LanguageSettings }>('/language-settings');
  }

  updateLanguageSettings(payload: Partial<LanguageSettings>): Promise<{ language_settings: LanguageSettings }> {
    return this.request<{ language_settings: LanguageSettings }>('/language-settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  listWorkgroups(params: { q?: string; priority?: number | string; sort?: string; dir?: 'asc' | 'desc' } = {}): Promise<{
    workgroups: WorkgroupSummary[];
    total: number;
    filtered_by_assigned: boolean;
  }> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.priority !== undefined && params.priority !== '') sp.set('priority', String(params.priority));
    if (params.sort) sp.set('sort', params.sort);
    if (params.dir) sp.set('dir', params.dir);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/workgroups${qs}`);
  }

  getWorkgroup(id: number | string): Promise<{ workgroup: WorkgroupDetail }> {
    return this.request<{ workgroup: WorkgroupDetail }>(`/workgroups/${id}`);
  }

  createWorkgroup(payload: Record<string, unknown>): Promise<{ workgroup: WorkgroupDetail }> {
    return this.request<{ workgroup: WorkgroupDetail }>('/workgroups', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateWorkgroup(id: number | string, payload: Record<string, unknown>): Promise<{ workgroup: WorkgroupDetail }> {
    return this.request<{ workgroup: WorkgroupDetail }>(`/workgroups/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  deleteWorkgroup(id: number | string): Promise<{ deleted: boolean; id: number }> {
    return this.request<{ deleted: boolean; id: number }>(`/workgroups/${id}`, { method: 'DELETE' });
  }

  getBusinessInfo(): Promise<BusinessInfoResponse> {
    return this.request<BusinessInfoResponse>('/business-info');
  }

  updateBusinessInfo(payload: {
    timezone?: string;
    business_profile?: Partial<BusinessProfile>;
    work_availability?: WorkAvailability | null;
    quiet_hours?: QuietHours;
  }): Promise<BusinessInfoResponse> {
    return this.request<BusinessInfoResponse>('/business-info', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  uploadBusinessLogo(
    file: File
  ): Promise<{ logo_url: string; content_type: string; byte_size: number }> {
    const body = new FormData();
    body.append('file', file);
    return this.request<{ logo_url: string; content_type: string; byte_size: number }>(
      '/business-info/logo',
      { method: 'POST', body }
    );
  }

  getWorkgroupHours(id: number | string): Promise<WorkgroupHoursResponse> {
    return this.request<WorkgroupHoursResponse>(`/workgroups/${id}/hours`);
  }

  updateWorkgroupHours(
    id: number | string,
    payload: { work_availability: WorkAvailability | null }
  ): Promise<WorkgroupHoursResponse> {
    return this.request<WorkgroupHoursResponse>(`/workgroups/${id}/hours`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  listWorkspaceMembers(): Promise<{ members: WorkspaceMemberOption[] }> {
    return this.request<{ members: WorkspaceMemberOption[] }>('/workspace-members');
  }

  getSlaSettings(): Promise<SlaSettings> {
    return this.request<SlaSettings>('/sla');
  }

  setSlaEnabled(enabled: boolean): Promise<SlaSettings> {
    return this.request<SlaSettings>('/sla/settings', { method: 'PUT', body: JSON.stringify({ enabled }) });
  }

  saveSlaPolicy(policy: Omit<SlaPolicy, 'id'>, id?: number): Promise<{ policy: SlaPolicy }> {
    return this.request<{ policy: SlaPolicy }>(id ? `/sla/policies/${id}` : '/sla/policies', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify(policy),
    });
  }

  deleteSlaPolicy(id: number): Promise<void> {
    return this.request<void>(`/sla/policies/${id}`, { method: 'DELETE' });
  }

  orderSlaPolicies(ids: number[]): Promise<SlaSettings> {
    return this.request<SlaSettings>('/sla/order', { method: 'PUT', body: JSON.stringify({ ids }) });
  }

  getSlaReport(params: ReportQueryParams = {}): Promise<SlaReportResponse> {
    const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v).map(([k, v]) => [k, String(v)]));
    return this.request<SlaReportResponse>(`/reports/sla?${sp.toString()}`);
  }

  getCapacitySettings(): Promise<{ capacity_settings: CapacitySettings }> {
    return this.request<{ capacity_settings: CapacitySettings }>('/capacity-settings');
  }

  updateCapacitySettings(
    payload: CapacitySettings
  ): Promise<{ capacity_settings: CapacitySettings }> {
    return this.request<{ capacity_settings: CapacitySettings }>('/capacity-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  updateMemberCapacity(
    userId: number,
    capacity: AgentCapacity
  ): Promise<{ member: WorkspaceMember }> {
    return this.request<{ member: WorkspaceMember }>(`/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ capacity }),
    });
  }

  // Phase 11 S1: workspace members and roles (Admin only, audited server-side).
  listMembers(
    params: { q?: string; role?: OmniRole | '' } = {}
  ): Promise<{ members: WorkspaceMember[] }> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.role) sp.set('role', params.role);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<{ members: WorkspaceMember[] }>(`/members${qs}`);
  }

  // Phase 11 S2: invitations to the current workspace (Admin only).
  listInvitations(
    params: { q?: string; role?: OmniRole | ''; page?: number } = {}
  ): Promise<{
    invitations: WorkspaceInvitation[];
    meta: { total: number; page: number; per_page: number };
  }> {
    const sp = new URLSearchParams({ page: String(params.page ?? 1) });
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.role) sp.set('role', params.role);
    return this.request(`/invitations?${sp.toString()}`);
  }

  createInvitation(payload: {
    name: string;
    email: string;
    role: OmniRole;
  }): Promise<SentInvitation> {
    return this.request<SentInvitation>('/invitations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateInvitation(
    id: number,
    payload: { name: string; role: OmniRole }
  ): Promise<{ invitation: WorkspaceInvitation }> {
    return this.request<{ invitation: WorkspaceInvitation }>(`/invitations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  resendInvitation(id: number): Promise<SentInvitation> {
    return this.request<SentInvitation>(`/invitations/${id}/resend`, { method: 'POST' });
  }

  deleteInvitation(id: number): Promise<void> {
    return this.request<void>(`/invitations/${id}`, { method: 'DELETE' });
  }

  changeMemberRole(
    userId: number,
    role: OmniRole
  ): Promise<{ member: WorkspaceMember }> {
    return this.request<{ member: WorkspaceMember }>(`/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  }

  removeMember(userId: number): Promise<{ removed: boolean; user_id: number }> {
    return this.request<{ removed: boolean; user_id: number }>(`/members/${userId}`, {
      method: 'DELETE',
    });
  }

  listRoutingRules(): Promise<{ rules: RoutingRuleItem[] }> {
    return this.request<{ rules: RoutingRuleItem[] }>('/routing-rules');
  }

  createRoutingRule(payload: Record<string, unknown>): Promise<{ rule: RoutingRuleItem }> {
    return this.request<{ rule: RoutingRuleItem }>('/routing-rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  deleteRoutingRule(id: number | string): Promise<{ deleted: boolean; id: number }> {
    return this.request<{ deleted: boolean; id: number }>(`/routing-rules/${id}`, { method: 'DELETE' });
  }

  listQueueEntries(params: { status?: string; workgroup_id?: number } = {}): Promise<{
    queue_entries: QueueEntryItem[];
    filtered_by_assigned: boolean;
  }> {
    const sp = new URLSearchParams();
    if (params.status) sp.set('status', params.status);
    if (params.workgroup_id) sp.set('workgroup_id', String(params.workgroup_id));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/queue-entries${qs}`);
  }

  getLivechatSettings(): Promise<LivechatSettingsResponse> {
    return this.request<LivechatSettingsResponse>('/livechat-settings');
  }

  updateLivechatSettings(payload: Partial<LivechatSettingsConfig>): Promise<LivechatSettingsResponse> {
    return this.request<LivechatSettingsResponse>('/livechat-settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  createNotReadyReason(name: string): Promise<{ reason: NotReadyReasonItem }> {
    return this.request<{ reason: NotReadyReasonItem }>('/livechat-settings/not-ready-reasons', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  deleteNotReadyReason(id: number | string): Promise<{ deleted: boolean; id: number }> {
    return this.request<{ deleted: boolean; id: number }>(`/livechat-settings/not-ready-reasons/${id}`, {
      method: 'DELETE',
    });
  }

  createConversationLabel(title: string, color = '#1B2559'): Promise<{ label: ConversationLabelItem }> {
    return this.request<{ label: ConversationLabelItem }>('/livechat-settings/labels', {
      method: 'POST',
      body: JSON.stringify({ title, color }),
    });
  }

  deleteConversationLabel(id: number | string): Promise<{ deleted: boolean; id: number }> {
    return this.request<{ deleted: boolean; id: number }>(`/livechat-settings/labels/${id}`, {
      method: 'DELETE',
    });
  }

  getMyAgentState(): Promise<MyAgentStateResponse> {
    return this.request<MyAgentStateResponse>('/agent-state');
  }

  updateMyAgentState(payload: {
    state?: AgentPresenceState;
    not_ready_reason_id?: number | null;
    workgroup_readiness?: Record<string, boolean>;
    /** Go offline even with open conversations; they go back to the queue. */
    confirm_release?: boolean;
  }): Promise<{ agent_state: AgentStateRecord; workgroups: AgentWorkgroupReadinessItem[] }> {
    return this.request('/agent-state', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  sendAgentHeartbeat(): Promise<{ agent_state: AgentStateRecord; server_time: string }> {
    return this.request('/agent-state/heartbeat', { method: 'POST' });
  }

  // Phase 3: Unified Inbox, Tickets, Canned Responses & Web Push
  listInboxConversations(params: {
    scope?: string;
    mode?: 'live' | 'investigate' | 'ai_desktop';
    channel_id?: number | string;
    label?: string;
    q?: string;
    sort?: string;
    page?: number;
    per_page?: number;
    include_older?: boolean;
    from_ads?: boolean;
    sla?: string;
    /** `cursor` of the last row on screen. The answer has the rows after it, without numbers. */
    after?: string;
  } = {}): Promise<InboxConversationsResponse> {
    const sp = new URLSearchParams();
    if (params.scope) sp.set('scope', params.scope);
    if (params.mode && params.mode !== 'live') sp.set('mode', params.mode);
    if (params.channel_id) sp.set('channel_id', String(params.channel_id));
    if (params.label && params.label !== 'all') sp.set('label', params.label);
    if (params.q) sp.set('q', params.q);
    if (params.sort) sp.set('sort', params.sort);
    if (params.page) sp.set('page', String(params.page));
    if (params.per_page) sp.set('per_page', String(params.per_page));
    if (params.include_older) sp.set('include_older', 'true');
    if (params.from_ads) sp.set('from_ads', 'true');
    if (params.sla) sp.set('sla', params.sla);
    if (params.after) sp.set('after', params.after);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<InboxConversationsResponse>(`/inbox/conversations${qs}`);
  }

  getInboxConversation(
    id: number | string,
    opts: { mode?: 'live' | 'investigate' | 'ai_desktop'; before_id?: number } = {}
  ): Promise<InboxConversationDetailResponse> {
    const sp = new URLSearchParams();
    if (opts.mode === 'investigate') sp.set('mode', 'investigate');
    if (opts.before_id) sp.set('before_id', String(opts.before_id));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<InboxConversationDetailResponse>(`/inbox/conversations/${id}${qs}`);
  }

  joinConversation(id: number | string): Promise<{ conversation: InboxConversationDetail; event: InboxConversationEventItem }> {
    return this.request(`/inbox/conversations/${id}/join`, { method: 'POST' });
  }

  transferConversation(
    id: number | string,
    payload: { target_type: 'agent' | 'workgroup'; target_id: number; note?: string }
  ): Promise<{ conversation: InboxConversationDetail; event: InboxConversationEventItem }> {
    return this.request(`/inbox/conversations/${id}/transfer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  snoozeConversation(
    id: number | string,
    snoozed_until: string
  ): Promise<{ conversation: InboxConversationDetail; event: InboxConversationEventItem }> {
    return this.request(`/inbox/conversations/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ snoozed_until }),
    });
  }

  unsnoozeConversation(id: number | string): Promise<{ conversation: InboxConversationDetail }> {
    return this.request(`/inbox/conversations/${id}/unsnooze`, { method: 'POST' });
  }

  resolveConversation(
    id: number | string,
    ticket?: {
      subject: string;
      description_html?: string;
      priority?: string;
      category?: string;
      tags?: string[];
      attachments?: File[];
    }
  ): Promise<{ conversation: InboxConversationDetail; ticket?: InboxTicketItem }> {
    if (ticket?.attachments && ticket.attachments.length > 0) {
      const form = new FormData();
      form.append('ticket[subject]', ticket.subject);
      if (ticket.description_html) form.append('ticket[description_html]', ticket.description_html);
      if (ticket.priority) form.append('ticket[priority]', ticket.priority);
      if (ticket.category) form.append('ticket[category]', ticket.category);
      for (const tag of ticket.tags || []) form.append('ticket[tags][]', tag);
      for (const file of ticket.attachments) form.append('ticket[attachments][]', file);
      return this.request(`/inbox/conversations/${id}/resolve`, { method: 'POST', body: form });
    }
    return this.request(`/inbox/conversations/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify(ticket ? { ticket } : {}),
    });
  }

  reopenConversation(id: number | string): Promise<{ conversation: InboxConversationDetail }> {
    return this.request(`/inbox/conversations/${id}/reopen`, { method: 'POST' });
  }

  updateConversationLabels(id: number | string, labels: string[]): Promise<{ conversation: InboxConversationDetail }> {
    return this.request(`/inbox/conversations/${id}/labels`, {
      method: 'PUT',
      body: JSON.stringify({ labels }),
    });
  }

  updateConversationSentiment(
    id: number | string,
    sentiment: SentimentOverrideValue
  ): Promise<{ sentiment: ConversationSentiment }> {
    return this.request(`/inbox/conversations/${id}/sentiment`, {
      method: 'PUT',
      body: JSON.stringify({ sentiment }),
    });
  }

  markConversationRead(id: number | string): Promise<{ agent_last_seen_at: string }> {
    return this.request(`/inbox/conversations/${id}/mark-read`, { method: 'POST' });
  }

  signalTyping(id: number | string, payload: { typing: boolean; mode: string }): Promise<void> {
    return this.request(`/inbox/conversations/${id}/typing`, { method: 'POST', body: JSON.stringify(payload) });
  }

  listTransferAgents(id: number | string): Promise<{ agents: TransferAgent[] }> {
    return this.request(`/inbox/conversations/${id}/transfer-agents`);
  }

  listMentionable(id: number | string): Promise<{ members: MentionableMember[] }> {
    return this.request(`/inbox/conversations/${id}/mentionable-members`);
  }

  listMentions(): Promise<{ mentions: MentionItem[]; unread_count: number }> {
    return this.request('/mentions');
  }

  markMentionRead(id: number): Promise<{ unread_count: number }> {
    return this.request('/mentions/read', { method: 'POST', body: JSON.stringify({ id }) });
  }

  sendInboxMessage(
    id: number | string,
    payload: { mode: 'message' | 'whisper' | 'note'; content: string; attachments?: File[]; subject?: string }
  ): Promise<{ message: InboxMessageItem }> {
    if (payload.attachments && payload.attachments.length > 0) {
      const form = new FormData();
      form.append('mode', payload.mode);
      form.append('content', payload.content);
      if (payload.subject) form.append('subject', payload.subject);
      for (const file of payload.attachments) {
        form.append('attachments[]', file);
      }
      return this.request(`/inbox/conversations/${id}/messages`, { method: 'POST', body: form });
    }
    return this.request(`/inbox/conversations/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ mode: payload.mode, content: payload.content, subject: payload.subject }),
    });
  }

  sendWhatsappTemplate(
    conversationId: number | string,
    payload: { template_name: string; language?: string; body_params?: string[]; consent_source?: string }
  ): Promise<{ message: InboxMessageItem }> {
    return this.request(`/inbox/conversations/${conversationId}/templates`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  retryMessageAttachment(
    conversationId: number | string,
    messageId: number | string
  ): Promise<{ message: InboxMessageItem; result: string }> {
    return this.request(`/inbox/conversations/${conversationId}/messages/${messageId}/retry-attachment`, {
      method: 'POST',
    });
  }

  startOutboundEmail(payload: {
    channel_id: number;
    to_email: string;
    contact_name?: string;
    subject: string;
    body: string;
    cc_emails?: string;
    bcc_emails?: string;
  }): Promise<{ conversation: InboxConversationDetail; message: InboxMessageItem }> {
    return this.request('/inbox/outbound/email', { method: 'POST', body: JSON.stringify(payload) });
  }

  startOutboundWhatsappTemplate(payload: {
    channel_id: number;
    phone_number: string;
    contact_name?: string;
    template_name: string;
    language?: string;
    body_params?: string[];
    consent_source?: string;
  }): Promise<{ conversation: InboxConversationDetail; message: InboxMessageItem }> {
    return this.request('/inbox/outbound/whatsapp-template', { method: 'POST', body: JSON.stringify(payload) });
  }

  listChannelTemplates(channelId: number | string): Promise<{ templates: WhatsappTemplateItem[] }> {
    return this.request(`/channels/${channelId}/templates`);
  }

  async exportConversationTranscript(
    id: number | string,
    exportFormat: 'txt' | 'json' | 'csv',
    includeInternal = false
  ): Promise<{ content: string; filename: string; contentType: string }> {
    const sp = new URLSearchParams({ export_format: exportFormat });
    if (includeInternal) sp.set('include_internal', 'true');
    const headers = new Headers();
    const token = this.getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const wsId = this.getWorkspaceId();
    if (wsId !== null) headers.set('X-Omni-Workspace-Id', String(wsId));

    const res = await fetch(`${this.baseUrl}/inbox/conversations/${id}/export?${sp.toString()}`, { headers });
    if (!res.ok) {
      throw new ApiError(res.status, `Export failed (HTTP ${res.status})`);
    }
    const content = await res.text();
    return {
      content,
      filename: `conversation-${id}.${exportFormat}`,
      contentType: res.headers.get('Content-Type') || 'text/plain',
    };
  }

  getConversationTroubleshoot(id: number | string): Promise<InboxTroubleshootResponse> {
    return this.request(`/inbox/conversations/${id}/troubleshoot`);
  }

  getConversationFlowsAudit(id: number | string): Promise<InboxFlowsAuditResponse> {
    return this.request(`/inbox/conversations/${id}/flows-audit`);
  }

  /** Through omni-core, which checks that the person may open the conversation. */
  getConversationFlowRun(id: number | string, runId: string, stepsPage = 1): Promise<FlowRunDetail> {
    const query = stepsPage > 1 ? `?steps_page=${stepsPage}` : '';
    return this.request(`/inbox/conversations/${id}/flow-runs/${encodeURIComponent(runId)}${query}`);
  }

  listConversationSessions(id: number | string): Promise<{ sessions: InboxSessionItem[] }> {
    return this.request(`/inbox/conversations/${id}/sessions`);
  }

  listConversationAttachments(
    id: number | string,
    fileType?: string
  ): Promise<{ attachments: InboxAttachmentItem[] }> {
    const qs = fileType && fileType !== 'all' ? `?file_type=${encodeURIComponent(fileType)}` : '';
    return this.request(`/inbox/conversations/${id}/attachments${qs}`);
  }

  updateConversationContact(
    id: number | string,
    payload: {
      name?: string;
      email?: string | null;
      phone_number?: string | null;
      gender?: string | null;
      age?: string | number | null;
      preferred_language?: string | null;
      country?: string | null;
      location?: string | null;
      tags?: string[];
      custom_attributes?: Record<string, unknown>;
    }
  ): Promise<{ contact: InboxContactFull }> {
    return this.request(`/inbox/conversations/${id}/contact`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  listTickets(params: {
    contact_id?: number;
    conversation_id?: number;
    status?: string;
    priority?: string;
    ticket_type?: string;
    workgroup_id?: number | string;
    assignee_id?: number | string;
    inbox_id?: number | string;
    quick_filter?: string;
    saved_filter_id?: number | string;
    q?: string;
    due_from?: string;
    due_to?: string;
    unassigned?: boolean;
    overdue?: boolean;
    assigned_to_me?: boolean;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    page?: number;
    per_page?: number;
  } = {}): Promise<{
    tickets: InboxTicketItem[];
    meta: { total: number; page: number; per_page: number };
  }> {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([key, val]) => {
      if (val !== undefined && val !== null && val !== '' && val !== false) {
        sp.set(key, String(val));
      }
    });
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/tickets${qs}`);
  }

  getTicketOptions(): Promise<TicketOptionsResponse> {
    return this.request<TicketOptionsResponse>('/tickets/options');
  }

  getTicket(id: number | string): Promise<{ ticket: InboxTicketItem }> {
    return this.request(`/tickets/${id}`);
  }

  createTicket(payload: {
    conversation_id?: number | null;
    contact_id?: number | null;
    inbox_id?: number | null;
    workgroup_id?: number | null;
    assignee_id?: number | null;
    subject: string;
    description_html?: string;
    ticket_type?: string;
    priority?: string;
    category?: string;
    status?: string;
    due_at?: string | null;
    tags?: string[];
    custom_attributes?: Record<string, unknown>;
    pending_blob_signed_ids?: string[];
    attachments?: File[];
  }): Promise<{ ticket: InboxTicketItem }> {
    if (payload.attachments && payload.attachments.length > 0) {
      const form = new FormData();
      if (payload.conversation_id) form.append('conversation_id', String(payload.conversation_id));
      if (payload.contact_id) form.append('contact_id', String(payload.contact_id));
      if (payload.inbox_id) form.append('inbox_id', String(payload.inbox_id));
      if (payload.workgroup_id) form.append('workgroup_id', String(payload.workgroup_id));
      if (payload.assignee_id) form.append('assignee_id', String(payload.assignee_id));
      form.append('subject', payload.subject);
      if (payload.description_html) form.append('description_html', payload.description_html);
      if (payload.ticket_type) form.append('ticket_type', payload.ticket_type);
      if (payload.priority) form.append('priority', payload.priority);
      if (payload.category) form.append('category', payload.category);
      if (payload.status) form.append('status', payload.status);
      if (payload.due_at) form.append('due_at', payload.due_at);
      for (const tag of payload.tags || []) form.append('tags[]', tag);
      for (const sid of payload.pending_blob_signed_ids || []) form.append('pending_blob_signed_ids[]', sid);
      if (payload.custom_attributes) {
        Object.entries(payload.custom_attributes).forEach(([k, v]) => {
          if (Array.isArray(v)) {
            v.forEach((item) => form.append(`custom_attributes[${k}][]`, String(item)));
          } else if (v !== undefined && v !== null) {
            form.append(`custom_attributes[${k}]`, String(v));
          }
        });
      }
      for (const file of payload.attachments) form.append('attachments[]', file);
      return this.request('/tickets', { method: 'POST', body: form });
    }
    return this.request('/tickets', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateTicket(
    id: number | string,
    payload: Record<string, unknown> & { attachments?: File[] }
  ): Promise<{ ticket: InboxTicketItem }> {
    const { attachments, ...rest } = payload;
    if (attachments && attachments.length > 0) {
      const form = new FormData();
      Object.entries(rest).forEach(([k, v]) => {
        if (v === undefined) return;
        if (k === 'custom_attributes' && v && typeof v === 'object') {
          Object.entries(v as Record<string, unknown>).forEach(([ck, cv]) => {
            if (Array.isArray(cv)) cv.forEach((item) => form.append(`custom_attributes[${ck}][]`, String(item)));
            else if (cv !== undefined && cv !== null) form.append(`custom_attributes[${ck}]`, String(cv));
          });
        } else if (Array.isArray(v)) {
          v.forEach((item) => form.append(`${k}[]`, String(item)));
        } else {
          form.append(k, v === null ? '' : String(v));
        }
      });
      attachments.forEach((f) => form.append('attachments[]', f));
      return this.request(`/tickets/${id}`, { method: 'PATCH', body: form });
    }
    return this.request(`/tickets/${id}`, { method: 'PATCH', body: JSON.stringify(rest) });
  }

  deleteTicket(id: number | string): Promise<void> {
    return this.request(`/tickets/${id}`, { method: 'DELETE' });
  }

  uploadTicketImage(file: File): Promise<{ upload: TicketPendingUploadItem }> {
    const form = new FormData();
    form.append('file', file);
    return this.request('/tickets/uploads', { method: 'POST', body: form });
  }

  addTicketAttachments(id: number | string, files: File[]): Promise<{ attachments: InboxTicketItem['attachments'] }> {
    const form = new FormData();
    files.forEach((f) => form.append('attachments[]', f));
    return this.request(`/tickets/${id}/attachments`, { method: 'POST', body: form });
  }

  deleteTicketAttachment(ticketId: number | string, attachmentId: number | string): Promise<void> {
    return this.request(`/tickets/${ticketId}/attachments/${attachmentId}`, { method: 'DELETE' });
  }

  async exportTickets(
    params: Record<string, unknown>,
    exportFormat: 'csv' | 'xlsx'
  ): Promise<BinaryExportResult> {
    return this.downloadBinaryExport('/tickets/export', { ...params, export_format: exportFormat }, `tickets.${exportFormat}`);
  }

  listTicketSavedFilters(): Promise<{ presets: Array<{ key: string; filters: Record<string, unknown> }>; saved_filters: TicketSavedFilterItem[] }> {
    return this.request('/tickets/saved-filters');
  }

  createTicketSavedFilter(payload: { name: string; filters: Record<string, unknown>; is_shared?: boolean }): Promise<{ saved_filter: TicketSavedFilterItem }> {
    return this.request('/tickets/saved-filters', { method: 'POST', body: JSON.stringify(payload) });
  }

  deleteTicketSavedFilter(id: number | string): Promise<void> {
    return this.request(`/tickets/saved-filters/${id}`, { method: 'DELETE' });
  }

  listCannedResponses(q = ''): Promise<{ canned_responses: CannedResponseItem[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.request(`/canned-responses${qs}`);
  }

  createCannedResponse(payload: { short_code: string; content: string }): Promise<{ canned_response: CannedResponseItem }> {
    return this.request('/canned-responses', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateCannedResponse(
    id: number | string,
    payload: { short_code?: string; content?: string }
  ): Promise<{ canned_response: CannedResponseItem }> {
    return this.request(`/canned-responses/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteCannedResponse(id: number | string): Promise<void> {
    return this.request(`/canned-responses/${id}`, { method: 'DELETE' });
  }

  getVapidPublicKey(): Promise<{ public_key: string | null }> {
    return this.request('/push-subscriptions/vapid-key');
  }

  savePushSubscription(payload: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }): Promise<{ subscription: { id: number; identifier: string; subscription_type: string } }> {
    return this.request('/push-subscriptions', { method: 'POST', body: JSON.stringify(payload) });
  }

  deletePushSubscription(endpoint?: string): Promise<void> {
    return this.request('/push-subscriptions', {
      method: 'DELETE',
      body: endpoint ? JSON.stringify({ endpoint }) : undefined,
    });
  }

  // Phase 4: Realtime Monitor & Supervisor Agent Presence Controls
  getMonitorOverview(params: { media_kind?: string } = {}): Promise<MonitorOverviewResponse> {
    const sp = new URLSearchParams();
    if (params.media_kind) sp.set('media_kind', params.media_kind);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<MonitorOverviewResponse>(`/monitor/overview${qs}`);
  }

  listMonitorWorkgroups(params: {
    q?: string;
    media_kind?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
  } = {}): Promise<MonitorWorkgroupsResponse> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.media_kind) sp.set('media_kind', params.media_kind);
    if (params.sort_by) sp.set('sort_by', params.sort_by);
    if (params.sort_dir) sp.set('sort_dir', params.sort_dir);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<MonitorWorkgroupsResponse>(`/monitor/workgroups${qs}`);
  }

  listMonitorMembers(params: {
    q?: string;
    media_kind?: string;
    workgroup_id?: number | string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
  } = {}): Promise<MonitorMembersResponse> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.media_kind) sp.set('media_kind', params.media_kind);
    if (params.workgroup_id) sp.set('workgroup_id', String(params.workgroup_id));
    if (params.sort_by) sp.set('sort_by', params.sort_by);
    if (params.sort_dir) sp.set('sort_dir', params.sort_dir);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<MonitorMembersResponse>(`/monitor/members${qs}`);
  }

  listMonitorInteractions(params: {
    q?: string;
    media_kind?: string;
    channel_id?: number | string;
    workgroup_id?: number | string;
    assignee_id?: number | string;
    status?: string;
    label?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    page?: number;
    per_page?: number;
  } = {}): Promise<MonitorInteractionsResponse> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.media_kind) sp.set('media_kind', params.media_kind);
    if (params.channel_id) sp.set('channel_id', String(params.channel_id));
    if (params.workgroup_id) sp.set('workgroup_id', String(params.workgroup_id));
    if (params.assignee_id) sp.set('assignee_id', String(params.assignee_id));
    if (params.status) sp.set('status', params.status);
    if (params.label && params.label !== 'all') sp.set('label', params.label);
    if (params.sort_by) sp.set('sort_by', params.sort_by);
    if (params.sort_dir) sp.set('sort_dir', params.sort_dir);
    if (params.page) sp.set('page', String(params.page));
    if (params.per_page) sp.set('per_page', String(params.per_page));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<MonitorInteractionsResponse>(`/monitor/interactions${qs}`);
  }

  resolveMonitorInteraction(id: number | string): Promise<{ interaction: MonitorInteractionRow }> {
    return this.request<{ interaction: MonitorInteractionRow }>(`/monitor/interactions/${id}/resolve`, {
      method: 'POST',
    });
  }

  transferMonitorInteraction(
    id: number | string,
    payload: { target_type: 'agent' | 'workgroup'; target_id: number; note?: string }
  ): Promise<{ interaction: MonitorInteractionRow }> {
    return this.request<{ interaction: MonitorInteractionRow }>(`/monitor/interactions/${id}/transfer`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  setAgentOffline(userId: number | string): Promise<{ agent_state: AgentStateRecord }> {
    return this.request<{ agent_state: AgentStateRecord }>(`/agent-states/${userId}/set-offline`, {
      method: 'POST',
    });
  }

  listAgentStateLogs(params: { user_id?: number | string } = {}): Promise<{ logs: AgentStateLogItem[] }> {
    const sp = new URLSearchParams();
    if (params.user_id) sp.set('user_id', String(params.user_id));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request<{ logs: AgentStateLogItem[] }>(`/agent-state-logs${qs}`);
  }

  // Phase 5: Contacts, Contact Tags (::Label), FAQs & Custom Fields Templates
  listContacts(params: {
    q?: string;
    tag?: string;
    tags?: string[];
    country?: string;
    has_phone?: boolean;
    has_email?: boolean;
    last_seen_from?: string;
    last_seen_to?: string;
    sort_by?: string;
    sort_dir?: 'asc' | 'desc';
    page?: number;
    per_page?: number;
  } = {}): Promise<{ contacts: ContactRecordItem[]; meta: { total: number; page: number; per_page: number } }> {
    const sp = new URLSearchParams();
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.tag) sp.set('tag', params.tag);
    if (params.tags?.length) params.tags.forEach((t) => sp.append('tags[]', t));
    if (params.country?.trim()) sp.set('country', params.country.trim());
    if (params.has_phone) sp.set('has_phone', 'true');
    if (params.has_email) sp.set('has_email', 'true');
    if (params.last_seen_from) sp.set('last_seen_from', params.last_seen_from);
    if (params.last_seen_to) sp.set('last_seen_to', params.last_seen_to);
    if (params.sort_by) sp.set('sort_by', params.sort_by);
    if (params.sort_dir) sp.set('sort_dir', params.sort_dir);
    if (params.page) sp.set('page', String(params.page));
    if (params.per_page) sp.set('per_page', String(params.per_page));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/contacts${qs}`);
  }

  getContact(id: number | string): Promise<ContactDetailResponse> {
    return this.request(`/contacts/${id}`);
  }

  createContact(payload: Record<string, unknown>): Promise<{ contact: ContactRecordItem }> {
    return this.request('/contacts', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateContact(id: number | string, payload: Record<string, unknown>): Promise<{ contact: ContactRecordItem }> {
    return this.request(`/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteContact(id: number | string): Promise<void> {
    return this.request(`/contacts/${id}`, { method: 'DELETE' });
  }

  createContactNote(contactId: number | string, content: string): Promise<{ note: ContactNoteItem }> {
    return this.request(`/contacts/${contactId}/notes`, { method: 'POST', body: JSON.stringify({ content }) });
  }

  deleteContactNote(contactId: number | string, noteId: number | string): Promise<void> {
    return this.request(`/contacts/${contactId}/notes/${noteId}`, { method: 'DELETE' });
  }

  exportContacts(params: Record<string, unknown>, exportFormat: 'csv' | 'xlsx'): Promise<BinaryExportResult> {
    return this.downloadBinaryExport('/contacts/export', { ...params, export_format: exportFormat }, `contacts.${exportFormat}`);
  }

  dryRunContactImport(file: File): Promise<ContactImportDryRunResponse> {
    const form = new FormData();
    form.append('file', file);
    form.append('dry_run', 'true');
    return this.request('/contacts/import', { method: 'POST', body: form });
  }

  startContactImport(file: File, name?: string): Promise<{ import: ContactImportStatusItem }> {
    const form = new FormData();
    form.append('file', file);
    if (name?.trim()) form.append('name', name.trim());
    return this.request('/contacts/import', { method: 'POST', body: form });
  }

  getContactImportStatus(id: number | string): Promise<{ import: ContactImportStatusItem }> {
    return this.request(`/contacts/imports/${id}`);
  }

  listContactTags(q = ''): Promise<{ tags: ContactTagItem[] }> {
    const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    return this.request(`/contact-tags${qs}`);
  }

  createContactTag(payload: { name: string; color?: string; description?: string }): Promise<{ tag: ContactTagItem }> {
    return this.request('/contact-tags', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateContactTag(id: number | string, payload: { name?: string; color?: string; description?: string }): Promise<{ tag: ContactTagItem }> {
    return this.request(`/contact-tags/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteContactTag(id: number | string): Promise<void> {
    return this.request(`/contact-tags/${id}`, { method: 'DELETE' });
  }

  listFaqs(params: { language?: string; q?: string; category?: string; page?: number; per_page?: number } = {}): Promise<{
    faqs: FaqRecordItem[];
    languages: string[];
    counts_by_language: Record<string, number>;
    meta: { total: number; page: number; per_page: number };
  }> {
    const sp = new URLSearchParams();
    if (params.language) sp.set('language', params.language);
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.category) sp.set('category', params.category);
    if (params.page) sp.set('page', String(params.page));
    if (params.per_page) sp.set('per_page', String(params.per_page));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/faqs${qs}`);
  }

  createFaq(payload: { language: string; title: string; answer: string; category?: string; active?: boolean }): Promise<{ faq: FaqRecordItem }> {
    return this.request('/faqs', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateFaq(id: number | string, payload: Partial<{ language: string; title: string; answer: string; category: string; active: boolean }>): Promise<{ faq: FaqRecordItem }> {
    return this.request(`/faqs/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteFaq(id: number | string): Promise<void> {
    return this.request(`/faqs/${id}`, { method: 'DELETE' });
  }

  importFaqs(payload: { file: File; language?: string; on_duplicate?: 'skip' | 'update'; dry_run?: boolean }): Promise<FaqImportResponse> {
    const form = new FormData();
    form.append('file', payload.file);
    if (payload.language) form.append('language', payload.language);
    if (payload.on_duplicate) form.append('on_duplicate', payload.on_duplicate);
    if (payload.dry_run) form.append('dry_run', 'true');
    return this.request('/faqs/import', { method: 'POST', body: form });
  }

  exportFaqs(params: { language?: string; q?: string }, exportFormat: 'csv' | 'xlsx'): Promise<BinaryExportResult> {
    return this.downloadBinaryExport('/faqs/export', { ...params, export_format: exportFormat }, `faqs.${exportFormat}`);
  }

  listCustomFieldTemplates(params: { entity_type?: 'contact' | 'ticket'; active?: boolean; q?: string } = {}): Promise<{ templates: CustomFieldTemplateItem[] }> {
    const sp = new URLSearchParams();
    if (params.entity_type) sp.set('entity_type', params.entity_type);
    if (params.active !== undefined) sp.set('active', String(params.active));
    if (params.q?.trim()) sp.set('q', params.q.trim());
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.request(`/custom-field-templates${qs}`);
  }

  createCustomFieldTemplate(payload: {
    name: string;
    description?: string;
    entity_type: 'contact' | 'ticket';
    active?: boolean;
    fields: CustomFieldDefinitionItem[];
  }): Promise<{ template: CustomFieldTemplateItem }> {
    return this.request('/custom-field-templates', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateCustomFieldTemplate(
    id: number | string,
    payload: Partial<{ name: string; description: string; active: boolean; fields: CustomFieldDefinitionItem[] }>
  ): Promise<{ template: CustomFieldTemplateItem }> {
    return this.request(`/custom-field-templates/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteCustomFieldTemplate(id: number | string): Promise<void> {
    return this.request(`/custom-field-templates/${id}`, { method: 'DELETE' });
  }

  // Phase 6: Workspace Timezone, Reports & Shifts
  updateWorkspaceTimezone(
    workspaceId: number | string,
    timezone: string
  ): Promise<{ workspace_id: number; timezone: string }> {
    return this.request(`/workspaces/${workspaceId}/timezone`, {
      method: 'PATCH',
      body: JSON.stringify({ timezone }),
    });
  }

  updateNotReadyThresholds(
    workspaceId: number | string,
    notReadyWarningMin: number,
    notReadyExceededMin: number
  ): Promise<{ workspace_id: number; not_ready_warning_min: number; not_ready_exceeded_min: number }> {
    return this.request(`/workspaces/${workspaceId}/not-ready-thresholds`, {
      method: 'PATCH',
      body: JSON.stringify({
        not_ready_warning_min: notReadyWarningMin,
        not_ready_exceeded_min: notReadyExceededMin,
      }),
    });
  }

  updateCsatGoal(
    workspaceId: number | string,
    csatGoalPct: number
  ): Promise<{ workspace_id: number; csat_goal_pct: number }> {
    return this.request(`/workspaces/${workspaceId}/csat-goal`, {
      method: 'PATCH',
      body: JSON.stringify({ csat_goal_pct: csatGoalPct }),
    });
  }

  getReportsCatalog(): Promise<ReportsCatalogResponse> {
    return this.request('/reports/catalog');
  }

  getHomeReportsSummary(): Promise<HomeReportsSummaryResponse> {
    return this.request('/reports/home-summary');
  }

  getLivePerformanceReport(params: ReportQueryParams = {}): Promise<LivePerformanceReportResponse> {
    return this.request(`/reports/live-performance${this.buildQueryString(params)}`);
  }

  getHistoricalPerformanceReport(
    params: ReportQueryParams = {}
  ): Promise<HistoricalPerformanceReportResponse> {
    return this.request(`/reports/historical-performance${this.buildQueryString(params)}`);
  }

  getCsatReport(params: ReportQueryParams = {}): Promise<CsatReportResponse> {
    return this.request(`/reports/csat${this.buildQueryString(params)}`);
  }

  getAgentsAdherenceReport(params: ReportQueryParams = {}): Promise<AgentsAdherenceReportResponse> {
    return this.request(`/reports/agents-adherence${this.buildQueryString(params)}`);
  }

  getTextSearchReport(params: ReportQueryParams = {}): Promise<TextSearchReportResponse> {
    return this.request(`/reports/text-search${this.buildQueryString(params)}`);
  }

  getSalesInsightsReport(params: ReportQueryParams = {}): Promise<SalesInsightsReportResponse> {
    return this.request(`/reports/sales-insights${this.buildQueryString(params)}`);
  }

  getConversationsLabelsReport(
    params: ReportQueryParams = {}
  ): Promise<ConversationsLabelsReportResponse> {
    return this.request(`/reports/conversations-labels${this.buildQueryString(params)}`);
  }

  getAgentsActivityReport(params: ReportQueryParams = {}): Promise<AgentsActivityReportResponse> {
    return this.request(`/reports/agents/activity${this.buildQueryString(params)}`);
  }

  getAgentsPerformanceReport(
    params: ReportQueryParams = {}
  ): Promise<AgentsPerformanceReportResponse> {
    return this.request(`/reports/agents/performance${this.buildQueryString(params)}`);
  }

  exportReport(
    slug: string,
    format: 'csv' | 'xlsx',
    params: ReportQueryParams = {}
  ): Promise<BinaryExportResult> {
    return this.downloadBinaryExport(
      `/reports/${slug}/export`,
      {},
      `report-${slug}.${format}`,
      this.buildQueryString({ ...params, format })
    );
  }


  /**
   * Staff correction of one conversation's AI insight (supervisor+). `root_cause` is kept only
   * for `abandoned_order`; an absent `evidence` keeps the stored sentence.
   */
  correctSalesInsight(
    conversationId: number,
    input: { classification: SalesOutcome; root_cause: SalesRootCause | null; evidence?: string }
  ): Promise<{ insight: SalesInsight }> {
    return this.request(`/conversation-insights/${conversationId}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  rotateSalesApiKey(): Promise<{ api_key: string; prefix: string }> {
    return this.request('/reports/sales-api-key', { method: 'POST' });
  }

  listReportShifts(): Promise<{ shifts: ReportShiftItem[] }> {
    return this.request('/reports/shifts');
  }

  createReportShift(payload: {
    name: string;
    timezone: string;
    start_time: string;
    end_time: string;
    break_allowance_min: number;
    days_of_week: number[];
    active?: boolean;
  }): Promise<{ shift: ReportShiftItem }> {
    return this.request('/reports/shifts', { method: 'POST', body: JSON.stringify(payload) });
  }

  updateReportShift(
    id: number | string,
    payload: Partial<{
      name: string;
      timezone: string;
      start_time: string;
      end_time: string;
      break_allowance_min: number;
      days_of_week: number[];
      active: boolean;
    }>
  ): Promise<{ shift: ReportShiftItem }> {
    return this.request(`/reports/shifts/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
  }

  deleteReportShift(id: number | string): Promise<void> {
    return this.request(`/reports/shifts/${id}`, { method: 'DELETE' });
  }

  listShiftSchedules(): Promise<{ schedules: ReportShiftScheduleItem[] }> {
    return this.request('/reports/shift-schedules');
  }

  createShiftSchedule(payload: {
    shift_id: number;
    user_id: number;
    effective_from: string;
    effective_to?: string | null;
  }): Promise<{ schedule: ReportShiftScheduleItem }> {
    return this.request('/reports/shift-schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  deleteShiftSchedule(id: number | string): Promise<void> {
    return this.request(`/reports/shift-schedules/${id}`, { method: 'DELETE' });
  }

  private flowsRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    return this.request<T>(path, init, this.flowsBaseUrl);
  }

  private flowsSend<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.flowsRequest<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  /** A list answer without `items` is a failure, never an empty list. */
  private async flowsList<T>(path: string): Promise<AutomationList<T>> {
    const res = await this.flowsRequest<AutomationList<T>>(path);
    if (!Array.isArray(res?.items)) throw new Error('Unexpected list response');
    return res;
  }

  private async flowsAllPages<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page += 1) {
      const res = await this.flowsList<T>(page === 1 ? path : `${path}?page=${page}`);
      items.push(...res.items);
      if (res.items.length === 0 || !(items.length < res.total)) return items;
    }
  }

  listAutomationCategories(): Promise<AutomationCategory[]> {
    return this.flowsAllPages<AutomationCategory>('/categories');
  }

  createAutomationCategory(name: string): Promise<AutomationCategory> {
    return this.flowsSend('POST', '/categories', { name });
  }

  renameAutomationCategory(id: number, name: string): Promise<AutomationCategory> {
    return this.flowsSend('PATCH', `/categories/${id}`, { name });
  }

  deleteAutomationCategory(id: number): Promise<void> {
    return this.flowsSend('DELETE', `/categories/${id}`);
  }

  exportAutomationCategory(id: number): Promise<unknown> {
    return this.flowsRequest<unknown>(`/categories/${id}/export`);
  }

  listAutomationFlows(
    params: { status?: string; category_id?: number; type?: string; q?: string; page?: number } = {}
  ): Promise<AutomationList<AutomationFlow>> {
    const sp = new URLSearchParams();
    if (params.status) sp.set('status', params.status);
    if (params.category_id !== undefined) sp.set('category_id', String(params.category_id));
    if (params.type) sp.set('type', params.type);
    if (params.q?.trim()) sp.set('q', params.q.trim());
    if (params.page) sp.set('page', String(params.page));
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return this.flowsList<AutomationFlow>(`/flows${qs}`);
  }

  createAutomationFlow(payload: {
    name: string;
    category_id: number;
    type: AutomationFlowType;
    version_label: string;
    description?: string;
  }): Promise<AutomationFlow> {
    return this.flowsSend('POST', '/flows', payload);
  }

  getAutomationFlow(id: number): Promise<AutomationFlow> {
    return this.flowsRequest<AutomationFlow>(`/flows/${id}`);
  }

  setAutomationFlowActivation(id: number, active: boolean): Promise<unknown> {
    return this.flowsSend('PATCH', `/flows/${id}/activation`, { active });
  }

  /** Only the fields in `patch` are meant to change; a stale `revision` is refused with 409. */
  saveAutomationFlowDraft(
    id: number,
    revision: number,
    patch: AutomationDraftPatch
  ): Promise<{ draft_revision: number }> {
    return this.flowsSend('PUT', `/flows/${id}/draft`, { draft_revision: revision, ...patch });
  }

  renameAutomationFlow(id: number, name: string): Promise<AutomationFlow> {
    return this.flowsSend('PATCH', `/flows/${id}`, { name });
  }

  /** The node types a flow of this channel may use. */
  async listFlowStepTypes(channel: AutomationFlowType): Promise<string[]> {
    const res = await this.flowsRequest<{ items: { type: string }[] }>(`/platforms/${channel}/steps`);
    if (!Array.isArray(res?.items)) throw new Error('Unexpected list response');
    return res.items.map((item) => item.type);
  }

  /** Publishes the saved draft; 409 when `revision` is stale, 422 with `problems`. */
  publishAutomationFlow(id: number, revision: number, activate: boolean): Promise<{ warnings?: string[] }> {
    return this.flowsSend('POST', `/flows/${id}/publish`, { draft_revision: revision, activate });
  }

  listFlowVersions(id: number): Promise<FlowVersion[]> {
    return this.flowsAllPages<FlowVersion>(`/flows/${id}/versions`);
  }

  getFlowVersion(id: number, number: number): Promise<FlowVersionDetail> {
    return this.flowsRequest<FlowVersionDetail>(`/flows/${id}/versions/${number}`);
  }

  /** Copies the version into the draft. */
  restoreFlowVersion(id: number, number: number, revision: number): Promise<unknown> {
    return this.flowsSend('POST', `/flows/${id}/versions/${number}/restore`, { draft_revision: revision });
  }

  deleteAutomationFlow(id: number): Promise<void> {
    return this.flowsSend('DELETE', `/flows/${id}`);
  }

  exportAutomationFlow(id: number): Promise<unknown> {
    return this.flowsRequest<unknown>(`/flows/${id}/export`);
  }

  /** The JSON file's content is the request body. */
  /** `problems` lists flows whose masked secrets must be set again. */
  importAutomationFlow(data: unknown): Promise<{ problems?: unknown[] }> {
    return this.flowsSend('POST', '/flows/import', data);
  }

  importAutomationFlowsBulk(data: unknown): Promise<{ problems?: unknown[] }> {
    return this.flowsSend('POST', '/flows/import/bulk', data);
  }

  /** The triggers plus the flow's draft revision they belong to. */
  getFlowTriggers(id: number): Promise<FlowTriggerList> {
    return this.flowsRequest<FlowTriggerList>(`/flows/${id}/triggers`);
  }

  /** 409 when `draftRevision` is stale; a save bumps it. */
  saveFlowTriggers(id: number, triggers: FlowTrigger[], draftRevision: number): Promise<FlowTriggerList> {
    return this.flowsSend('PUT', `/flows/${id}/triggers`, { triggers, draft_revision: draftRevision });
  }

  private tableRowsPath(id: number, key: string, rowId?: number): string {
    const base = `/flows/${id}/tables/${encodeURIComponent(key)}/rows`;
    return rowId === undefined ? base : `${base}/${rowId}`;
  }

  listFlowTableRows(id: number, key: string): Promise<FlowTableRow[]> {
    return this.flowsAllPages<FlowTableRow>(this.tableRowsPath(id, key));
  }

  createFlowTableRow(id: number, key: string, row: FlowTableRowChange): Promise<FlowTableRow> {
    return this.flowsSend('POST', this.tableRowsPath(id, key), row);
  }

  updateFlowTableRow(id: number, key: string, rowId: number, change: FlowTableRowChange): Promise<FlowTableRow> {
    return this.flowsSend('PATCH', this.tableRowsPath(id, key, rowId), change);
  }

  deleteFlowTableRow(id: number, key: string, rowId: number): Promise<void> {
    return this.flowsSend('DELETE', this.tableRowsPath(id, key, rowId));
  }

  listAutomationFunctions(): Promise<AutomationFunctionRow[]> {
    return this.flowsAllPages<AutomationFunctionRow>('/functions');
  }

  getAutomationFunction(id: number): Promise<AutomationFunction> {
    return this.flowsRequest<AutomationFunction>(`/functions/${id}`);
  }

  createAutomationFunction(input: AutomationFunctionInput): Promise<AutomationFunction> {
    return this.flowsSend('POST', '/functions', input);
  }

  updateAutomationFunction(id: number, input: AutomationFunctionInput): Promise<AutomationFunction> {
    return this.flowsSend('PUT', `/functions/${id}`, input);
  }

  deleteAutomationFunction(id: number): Promise<void> {
    return this.flowsSend('DELETE', `/functions/${id}`);
  }

  /** Runs the saved code. */
  runAutomationFunction(id: number, args: Record<string, unknown>): Promise<{ result?: unknown; logs: string[] }> {
    return this.flowsSend('POST', `/functions/${id}/run`, { args });
  }

  listFlowRuns(filters: FlowRunFilters): Promise<AutomationList<FlowRun>> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, String(value));
    const qs = query.toString();
    return this.flowsList<FlowRun>(`/flow-runs${qs ? `?${qs}` : ''}`);
  }

  getFlowRun(id: string, stepsPage = 1): Promise<FlowRunDetail> {
    return this.flowsRequest<FlowRunDetail>(`/flow-runs/${encodeURIComponent(id)}${stepsPage > 1 ? `?steps_page=${stepsPage}` : ''}`);
  }

  /** The events of the session, as they happen. Aborting `signal` ends the session. */
  async startFlowSession(flowId: number, body: FlowSessionStart, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const headers = this.authHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
    const res = await fetch(`${this.flowsBaseUrl}/flows/${flowId}/debug`, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!res.ok || !res.body) {
      const error = (await res.json().catch(() => undefined)) as { message?: string; error?: string } | undefined;
      throw new ApiError(res.status, error?.message || error?.error || `HTTP ${res.status}`, error);
    }
    return res.body;
  }

  /** The person's answer in a session; what follows arrives on the session's stream. */
  sendFlowSessionMessage(runId: string, message: { text: string; payload: string | null }): Promise<void> {
    return this.flowsSend('POST', `/flow-runs/${encodeURIComponent(runId)}/messages`, message);
  }

  /** Every flow, for a filter list. */
  listAllAutomationFlows(): Promise<AutomationFlow[]> {
    return this.flowsAllPages<AutomationFlow>('/flows');
  }

  getAutomationSettings(): Promise<AutomationSettings> {
    return this.flowsRequest<AutomationSettings>('/settings');
  }

  saveAutomationSettings(settings: AutomationSettings): Promise<AutomationSettings> {
    return this.flowsSend('PUT', '/settings', settings);
  }

  async listFlowApiKeys(): Promise<FlowApiKey[]> {
    return (await this.flowsList<FlowApiKey>('/api-keys')).items;
  }

  /** `key` is returned once, here only. */
  createFlowApiKey(): Promise<FlowApiKey & { key: string }> {
    return this.flowsSend('POST', '/api-keys');
  }

  deleteFlowApiKey(id: number): Promise<void> {
    return this.flowsSend('DELETE', `/api-keys/${id}`);
  }

  /**
   * Report query string. A string[] value becomes repeated `key[]=`
   * params so a free-text value that contains a comma survives (R8 B3).
   */
  private buildQueryString(params: Record<string, unknown>): string {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([key, val]) => {
      if (Array.isArray(val)) {
        val.forEach((item) => {
          if (item !== undefined && item !== null && item !== '') sp.append(`${key}[]`, String(item));
        });
      } else if (val !== undefined && val !== null && val !== '' && val !== false) {
        sp.set(key, String(val));
      }
    });
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
  }

  private async downloadBinaryExport(
    path: string,
    params: Record<string, unknown>,
    fallbackFilename: string,
    prebuiltQuery?: string
  ): Promise<BinaryExportResult> {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([key, val]) => {
      if (val !== undefined && val !== null && val !== '' && val !== false) {
        sp.set(key, String(val));
      }
    });
    const headers = new Headers();
    const token = this.getToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const wsId = this.getWorkspaceId();
    if (wsId !== null) headers.set('X-Omni-Workspace-Id', String(wsId));

    const query = prebuiltQuery ?? `?${sp.toString()}`;
    const res = await fetch(`${this.baseUrl}${path}${query}`, { headers });
    if (!res.ok) {
      throw new ApiError(res.status, `Export failed (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const match = /filename="?([^";]+)"?/i.exec(disp);
    return {
      blob,
      filename: match ? match[1] : fallbackFilename,
      contentType: res.headers.get('Content-Type') || 'application/octet-stream',
      truncated: res.headers.get('X-Omni-Export-Truncated') === 'true',
      limit: Number(res.headers.get('X-Omni-Export-Limit') || '10000'),
      total: Number(res.headers.get('X-Omni-Export-Total') || '0'),
      exported: Number(res.headers.get('X-Omni-Export-Exported') || '0'),
    };
  }
}
