# frozen_string_literal: true

module Omni
  # Everything this product does with a new message, in the order it happens: ours, then Chatwoot's (the live
  # update, the webhooks, sending the reply), then the SLA clock. Written here, so that no setting of Rails and
  # no order of `include` decides it.
  module MessageHooks
    FIRST = %i[
      omni_answered_elsewhere
      omni_record_ad_referral
      omni_touch_channel_last_inbound
      omni_schedule_customer_sentiment
      omni_clear_campaign_block_safely
      omni_check_campaign_stop_keyword
      omni_attribute_campaign_reply
      omni_voice_note_start
      omni_ai_request_run
    ].freeze

    def self.install!
      [Omni::MessageAnsweredElsewhereConcern, Omni::MessageAdReferralConcern, Omni::MessageChannelHealthConcern,
       Omni::MessageSentimentConcern, Omni::MessageCampaignUnblockConcern, Omni::MessageCampaignOptOutConcern,
       Omni::MessageCampaignReplyConcern, Omni::MessageVoiceNoteConcern, Omni::MessageAiHookConcern].each do |steps|
        ::Message.include(steps) unless ::Message.include?(steps)
      end
      [Omni::MessageBatchDeliveryConcern, Omni::MessageReopenConcern, self].each { |ours| Omni::Patch.prepend!(::Message, ours) }
    end

    private

    def execute_after_create_commit_callbacks
      FIRST.each { |step| omni_step(step) }
      super
      Omni::Sla.on_message(self) # Has its own rescue, which is loud in tests.
    end

    # One step that fails stops no other one. Most have a better answer of their own.
    def omni_step(step)
      send(step)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageHooks] #{step} failed message_id=#{id} error=#{e.class}")
    end
  end
end
