import { i18n } from '@/app/i18n';

/**
 * Canonical catalogue of omni-core + Flow Studio audit log actions for plain-word
 * localization and the server-synced missing-translation test (Phase 11 B4 + F12).
 */
export const KNOWN_AUDIT_ACTIONS = [
  'agent.set_offline',
  'ai.agent.created',
  'ai.agent.deleted',
  'ai.agent.draft_discarded',
  'ai.agent.published',
  'ai.agent.restored',
  'ai.agent.updated',
  'ai.catalog_enrichment.turned_off',
  'ai.catalog_enrichment.turned_on',
  'ai.channel_link.deleted',
  'ai.channel_link.updated',
  'ai.cost_limit.reached',
  'ai.cost_limit.warning',
  'ai.custom_tool.created',
  'ai.custom_tool.deleted',
  'ai.custom_tool.updated',
  'ai.knowledge_source.created',
  'ai.knowledge_source.deleted',
  'ai.knowledge_source.updated',
  'ai.mcp_server.created',
  'ai.mcp_server.deleted',
  'ai.mcp_server.updated',
  'ai.settings.updated',
  'ai.skill.created',
  'ai.skill.deleted',
  'ai.skill.updated',
  'ai.transcription_settings.updated',
  'api_key.created',
  'api_key.revoked',
  'ai_message.created',
  'ai_message.note_created',
  'audit_log.exported',
  'auth.logout',
  'campaign.audience_uploaded',
  'campaign.auto_paused',
  'campaign.auto_resumed',
  'campaign.cancelled',
  'campaign.created',
  'campaign.opt_out_updated',
  'campaign.recipient_erased',
  'campaign.restriction_confirmed_lifted',
  'campaign.resumed',
  'campaign.retention_purged',
  'campaign.started',
  'campaign.user_preference_updated',
  'canned_response.created',
  'canned_response.deleted',
  'canned_response.updated',
  'channel.catalogue_connected',
  'channel.catalogue_disconnected',
  'channel.catalogue_updated',
  'channel.created',
  'channel.deleted',
  'channel.health_disconnected',
  'channel.health_silent',
  'channel.page_released',
  'channel.hmac_rotated',
  'channel.templates_sync_requested',
  'channel.updated',
  'channel.webhook_subscribed',
  'comment_rule.created',
  'comment_rule.deleted',
  'comment_rule.paused',
  'comment_rule.updated',
  'contact.created',
  'contact.deleted',
  'contact.exported',
  'contact.import_started',
  'contact.note_created',
  'contact.note_deleted',
  'contact.updated',
  'contact_tag.created',
  'contact_tag.deleted',
  'contact_tag.updated',
  'conversation_insight.corrected',
  'custom_field_template.created',
  'custom_field_template.deleted',
  'custom_field_template.updated',
  'help_article.created',
  'help_article.deleted',
  'help_article.published',
  'help_article.restored',
  'help_article.unpublished',
  'help_article.updated',
  'help_category.created',
  'help_category.deleted',
  'help_category.updated',
  'help_center.updated',
  'faq.created',
  'faq.deleted',
  'faq.imported',
  'faq.updated',
  'flows.api_key.created',
  'flows.api_key.deleted',
  'flows.category.created',
  'flows.category.deleted',
  'flows.category.exported',
  'flows.category.updated',
  'flows.flow.activated',
  'flows.flow.created',
  'flows.flow.deactivated',
  'flows.flow.deleted',
  'flows.flow.draft_saved',
  'flows.flow.exported',
  'flows.flow.imported',
  'flows.flow.published',
  'flows.flow.triggers_updated',
  'flows.flow.updated',
  'flows.flow.version_restored',
  'flows.function.created',
  'flows.function.deleted',
  'flows.function.tested',
  'flows.function.updated',
  'flows.settings.updated',
  'flows.table_row.created',
  'flows.table_row.deleted',
  'flows.table_row.updated',
  'inbox.chat_exported',
  'inbox.contact_updated',
  'inbox.conversation_priority_changed',
  'inbox.conversation_joined',
  'inbox.conversation_snoozed',
  'inbox.conversation_transferred',
  'inbox.outbound_email_started',
  'inbox.outbound_template_started',
  'installation.licence_refused',
  'installation.licence_state_changed',
  'installation.licence_uploaded',
  'installation.maintenance_updated',
  'installation.message_cleanup_off',
  'installation.message_cleanup_on',
  'installation.owner_set',
  'installation.support_updated',
  'invitation.accepted',
  'invitation.account_created',
  'invitation.created',
  'invitation.deleted',
  'invitation.rejected',
  'invitation.resent',
  'invitation.updated',
  'livechat.label_created',
  'livechat.label_deleted',
  'livechat.not_ready_reason_created',
  'livechat.not_ready_reason_deleted',
  'macro.created',
  'macro.deleted',
  'macro.updated',
  'member.capacity_updated',
  'installation.mail_server_tested',
  'installation.mail_server_updated',
  'mail_server.failed',
  'mail_server.tested',
  'mail_server.updated',
  'member.invited',
  'member.removed',
  'member.role_changed',
  'meta.page_policy_enforcement',
  'meta.page_policy_lifted',
  'message_retention.*',
  'message_retention.changed',
  'message_retention.deleted',
  'message_retention.taken_back',
  'privacy.*',
  'privacy.downloaded',
  'privacy.erase_completed',
  'privacy.erase_requested',
  'privacy.export_completed',
  'privacy.export_requested',
  'privacy.failed',
  'privacy.file_deleted',
  'privacy.hold_placed',
  'privacy.hold_released',
  'privacy.refused',
  'privacy.retried',
  'profile.preferences_updated',
  'report.shift_created',
  'report.shift_deleted',
  'report.shift_schedule_created',
  'report.shift_schedule_deleted',
  'report.shift_updated',
  'report.text_search',
  'sales_order.upserted',
  'social_comment.deleted',
  'social_comment.visibility_changed',
  'social_post.muted',
  'social_post.unmuted',
  'sla.policies_reordered',
  'sla.policy_created',
  'sla.policy_deleted',
  'sla.policy_updated',
  'ticket.attachment_deleted',
  'ticket.created',
  'ticket.deleted',
  'ticket.exported',
  'ticket.updated',
  'ticket_saved_filter.created',
  'ticket_saved_filter.deleted',
  'ticket_saved_filter.updated',
  'webhook.created',
  'webhook.deleted',
  'webhook.paused',
  'webhook.secret_rotated',
  'webhook.tested',
  'webhook.updated',
  'whatsapp.account_in_review',
  'store_events.consent_stated',
  'store_events.template_category_notice',
  'store_events.template_unusable',
  'whatsapp.account_restricted',
  'whatsapp.app_webhook_missing',
  'whatsapp.csat_template_recategorized_alert',
  'whatsapp.policy_violation',
  'whatsapp.quality_dropped',
  'whatsapp.token_invalid',
  'workgroup.created',
  'workgroup.deleted',
  'workgroup.hours_updated',
  'workgroup.updated',
  'workspace.ai_switches_updated',
  'workspace.branding_updated',
  'workspace.business_info_updated',
  'workspace.business_logo_updated',
  'workspace.capacity_settings_updated',
  'workspace.closed',
  'workspace.created',
  'workspace.csat_goal_updated',
  'workspace.csat_survey_updated',
  'workspace.csat_agent_request_updated',
  'workspace.comment_rules_switch_updated',
  'workspace.language_settings_updated',
  'workspace.limits_updated',
  'workspace.livechat_settings_updated',
  'workspace.not_ready_thresholds_updated',
  'workspace.public_api_updated',
  'workspace.reactivated',
  'workspace.renamed',
  'workspace.sales_api_key_rotated',
  'workspace.sla_updated',
  'workspace.suspended',
  'workspace.timezone_updated',
] as const;

/** Readable fallback when an action key has no translation yet (never shows raw dots/underscores). */
export function humanizeAuditAction(action: string): string {
  const cleaned = action.replace(/[._-]+/g, ' ').trim();
  if (!cleaned) return action;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** F11: maps technical class/target names to plain-word i18n keys. */
export const TARGET_TYPE_KEYS: Record<string, string> = {
  'Omni::WorkspaceMembership': 'user',
  'ai.agent': 'aiAgent',
  'ai.skill': 'aiSkill',
  'ai.knowledge_source': 'aiKnowledgeSource',
  'ai.mcp_server': 'aiMcpServer',
  'ai.custom_tool': 'aiCustomTool',
  'ai.channel_link': 'aiChannelLink',
  'ai.settings': 'aiSettings',
  'ai.cost_limit': 'aiCostLimit',
  'ai.transcription_settings': 'aiTranscriptionSettings',
  'ai.catalog_enrichment': 'aiCatalogEnrichment',
  'Omni::Invitation': 'invitation',
  'Omni::MailSetting': 'mailServer',
  'Omni::HelpArticle': 'helpArticle',
  'Omni::HelpCategory': 'helpCategory',
  'Omni::HelpCenter': 'helpCenter',
  'Omni::WorkspaceSetting': 'workspace',
  'Omni::LivechatSetting': 'livechatSettings',
  'Omni::ChannelConfig': 'channel',
  'Omni::Workgroup': 'workgroup',
  'Omni::Campaign': 'campaign',
  'Omni::Ticket': 'ticket',
  'Omni::AuditLog': 'auditLog',
  'Omni::Shift': 'shift',
  'Omni::ShiftSchedule': 'shiftSchedule',
  'Omni::CustomFieldTemplate': 'customField',
  'Omni::Faq': 'faq',
  'Omni::CannedResponse': 'quickReply',
  Macro: 'macro',
  'Omni::CommentRule': 'commentRule',
  'Omni::SocialPost': 'socialPost',
  'Omni::SlaPolicy': 'slaPolicy',
  'Omni::ApiKey': 'apiKey',
  'Omni::WebhookEndpoint': 'webhook',
  Contact: 'contact',
  Conversation: 'conversation',
  User: 'user',
  'flows.flow': 'flow',
  'flows.category': 'flowCategory',
  'flows.function': 'flowFunction',
  'flows.table_row': 'flowTableRow',
  'flows.api_key': 'flowApiKey',
  'flows.settings': 'flowSettings',
};

export function extractTargetName(metadata: Record<string, unknown> | undefined): string | null {
  if (!metadata) return null;
  for (const key of ['name', 'channel', 'title', 'email', 'template_name', 'tag', 'host']) {
    const val = metadata[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

export function formatMetadataEntries(
  metadata: Record<string, unknown> | undefined,
  t?: (key: string, opts?: Record<string, unknown>) => string
): Array<{ label: string; value: string }> {
  if (!metadata) return [];
  const translateKey = (k: string): string => {
    if (t) {
      const i18nKey = `auditLog.metadataKeys.${k}`;
      const res = t(i18nKey, { defaultValue: '' });
      if (res && res !== i18nKey) return res;
    }
    return humanizeAuditAction(k);
  };
  const translateScalar = (val: unknown): string => {
    if (val === null || val === undefined) return '—';
    if (typeof val === 'boolean') {
      if (t) return t(val ? 'auditLog.metadataValues.yes' : 'auditLog.metadataValues.no');
      return val ? 'Yes' : 'No';
    }
    if (typeof val === 'string' && t) {
      const i18nKey = `auditLog.metadataValues.${val}`;
      const res = t(i18nKey, { defaultValue: '' });
      if (res && res !== i18nKey) return res;
    }
    return String(val);
  };

  return Object.entries(metadata).map(([key, val]) => {
    const label = translateKey(key);
    let value: string;
    if (t && typeof val === 'number' && (/_months$/.test(key) || (key === 'months' && val === 0))) {
      value = t(`messageRetention.time.${val}`);
    } else if (/^(starts|ends)_at$/.test(key) && typeof val === 'string' && !Number.isNaN(Date.parse(val))) {
      value = new Date(val).toLocaleString(i18n.language);
    } else if (val === null || val === undefined || typeof val === 'boolean') {
      value = translateScalar(val);
    } else if (Array.isArray(val)) {
      value =
        val
          .map((item) => (typeof item === 'object' ? JSON.stringify(item) : translateScalar(item)))
          .join(', ') || '—';
    } else if (typeof val === 'object') {
      value = Object.entries(val as Record<string, unknown>)
        .map(([k, v]) => `${translateKey(k)}: ${translateScalar(v)}`)
        .join(', ');
    } else {
      value = translateScalar(val);
    }
    return { label, value };
  });
}
