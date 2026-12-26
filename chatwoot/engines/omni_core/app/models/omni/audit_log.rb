# frozen_string_literal: true

module Omni
  class AuditLog < ApplicationRecord
    self.table_name = 'omni.audit_logs'

    validates :action, presence: true

    scope :recent, -> { order(created_at: :desc) }

    # What an admin is told about. A daily limit resumes by itself, and a refused token has its own alert.
    ALERTS = %w[campaign.auto_paused whatsapp.token_invalid whatsapp.policy_violation whatsapp.account_restricted
                whatsapp.account_in_review whatsapp.app_webhook_missing whatsapp.quality_dropped
                whatsapp.csat_template_recategorized_alert
                store_events.template_unusable store_events.template_category_notice
                channel.health_silent channel.health_disconnected mail_server.failed webhook.paused
                ai.cost_limit.warning ai.cost_limit.reached
                meta.page_policy_enforcement comment_rule.paused].freeze
    scope :alerts, lambda {
      where(action: ALERTS)
        .where("COALESCE(metadata->>'pause_reason', '') NOT IN ('daily_limit', 'token_invalid', 'policy_violation', 'account_review')")
        # A restriction has its own alert. Only a pause from a refused send (it has an error code) is the sole notice.
        .where("NOT (COALESCE(metadata->>'pause_reason', '') IN ('account_restricted', 'utility_restricted', 'portfolio_pacing') " \
               "AND metadata->>'error_code' IS NULL)")
    }

    def self.record!(action:, actor_user_id: nil, account_id: nil, target_type: nil, target_id: nil, metadata: {}, request: nil)
      # A call with a key of the public API has no user: the row names the key.
      api_actor = request.respond_to?(:env) ? request.env[Omni::ApiActor::ENV_KEY] : nil
      metadata = (metadata || {}).merge(api_actor.audit_metadata) if api_actor
      create!(
        action: action,
        actor_user_id: actor_user_id,
        account_id: account_id,
        target_type: target_type,
        target_id: target_id&.to_s,
        metadata: metadata || {},
        ip_address: request&.remote_ip,
        user_agent: request&.user_agent&.truncate(255),
        created_at: Time.current
      )
    end
  end
end
