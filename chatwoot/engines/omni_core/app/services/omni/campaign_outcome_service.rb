# frozen_string_literal: true

module Omni
  # Applies MetaErrorClassifier decisions consistently for both synchronous HTTP
  # responses (CampaignDispatcher) and asynchronous failed status webhooks
  # (CampaignStatusHandler). Never logs phone numbers or variable values.
  module CampaignOutcomeService
    NO_ANSWER_LIMIT = 5
    GENERIC_135000 = '135000'

    class << self
      include Omni::CampaignRecipientSideEffects

      # Meta that keeps not answering (5xx, timeouts) gets no more requests until someone looks.
      def track_no_answer!(campaign, unanswered)
        streak = unanswered ? Omni::Campaign.where(id: campaign.id).pick(:no_answer_streak).to_i + 1 : 0
        scope = Omni::Campaign.where(id: campaign.id)
        scope = scope.where('no_answer_streak > 0') unless unanswered
        scope.update_all(no_answer_streak: streak)
        return false if streak < NO_ANSWER_LIMIT

        pause_campaign!(campaign, 'rate_limited', extra_meta: { unanswered_in_a_row: streak })
      end

      # Meta answers 200 and then drops with 135000, so only a delivery ends that streak.
      def delivered!(campaign)
        reset_unknown_streak!(campaign) if campaign.unknown_error_code == GENERIC_135000
      end

      def apply_decision!(campaign:, recipient:, decision:)
        case decision.action
        when :sent, :held
          reset_unknown_streak!(campaign) unless campaign.unknown_error_code == GENERIC_135000
        when :pause
          pause_campaign!(campaign, decision.pause_reason, error_code: decision.error_code,
                                                           resync_templates: decision.resync_templates)
          restrict_number!(campaign, decision.pause_reason)
        when :failed
          apply_side_effect!(recipient, decision)
          handle_streak!(campaign, decision)
        end
      end

      def apply_webhook_failure!(recipient:, error_code:, error_title:, held: false)
        return nil if error_code.blank?
        # Meta kept the message for a quality check and then dropped it: the feedback on the first ones was bad.
        return Omni::PortfolioPacing.hold!(recipient.campaign.channel_config) if held && error_code == GENERIC_135000

        decision = Omni::MetaErrorClassifier.classify_webhook_error(error_code: error_code, error_title: error_title)
        apply_decision!(campaign: recipient.campaign, recipient: recipient, decision: decision)
        decision
      end

      def pause_campaign!(campaign, reason, error_code: nil, resync_templates: false, extra_meta: {})
        changed = false
        campaign.with_lock do
          waiting_for_limit = campaign.status == 'paused' && campaign.pause_reason == 'daily_limit' && reason != 'daily_limit'
          next unless %w[running scheduled].include?(campaign.status) || waiting_for_limit

          campaign.update!(status: 'paused', pause_reason: reason)
          changed = true
        end
        return false unless changed

        Omni::AuditLog.record!(
          action: 'campaign.auto_paused', account_id: campaign.account_id,
          target_type: 'Omni::Campaign', target_id: campaign.id,
          metadata: { pause_reason: reason, error_code: error_code, template_name: campaign.template_name, name: campaign.name,
                      origin: campaign.origin }
            .merge(extra_meta).compact
        )
        Omni::WhatsappTemplateSyncJob.request(campaign.channel_config) if resync_templates
        Omni::WhatsappTokenAlert.call(campaign.channel_config.inbox.channel) if reason == 'token_invalid'
        true
      end

      private

      def restrict_number!(campaign, reason)
        return unless Omni::CampaignSendGate::RESTRICTION_WAITS.key?(reason)

        Omni::CampaignSendGate.restrict!(campaign.channel_config, reason)
      end

      def handle_streak!(campaign, decision)
        if decision.streak_limit.nil?
          reset_unknown_streak!(campaign) unless campaign.unknown_error_code == GENERIC_135000
          return
        end

        should_pause = false
        campaign.with_lock do
          code = decision.error_code.to_s
          streak = campaign.unknown_error_code == code ? campaign.unknown_error_streak + 1 : 1
          campaign.update_columns(unknown_error_code: code, unknown_error_streak: streak, updated_at: Time.current)
          should_pause = streak >= decision.streak_limit
        end
        return unless should_pause

        pause_campaign!(campaign, 'parameter_error', error_code: decision.error_code,
                                                     extra_meta: { consecutive_failures: decision.streak_limit })
      end

      def reset_unknown_streak!(campaign)
        return if campaign.unknown_error_streak.to_i.zero? && campaign.unknown_error_code.nil?

        campaign.update_columns(unknown_error_code: nil, unknown_error_streak: 0, updated_at: Time.current)
      end
    end
  end
end
