# frozen_string_literal: true

module Omni
  # Runs campaign reply attribution after an inbound WhatsApp message commits.
  # Errors are rescued and logged without message text or phone numbers so an
  # attribution failure never blocks message delivery or InboundDispatcher.
  module MessageCampaignReplyConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_attribute_campaign_reply
    end

    private

    def omni_attribute_campaign_reply
      Omni::CampaignReplyAttributionService.handle!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageCampaignReplyConcern] attribution failed message_id=#{id} error=#{e.class}")
      retry_campaign_reply_attribution
    end

    def retry_campaign_reply_attribution
      Omni::CampaignReplyRetryJob.perform_later(id)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageCampaignReplyConcern] retry not queued message_id=#{id} error=#{e.class}")
    end
  end
end
