# frozen_string_literal: true

module Omni
  # Runs stop-keyword opt-out detection after an inbound WhatsApp message commits.
  # Errors are rescued and logged without message text or phone numbers so an
  # opt-out bug can never stop a customer's message from reaching the Inbox.
  module MessageCampaignOptOutConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_check_campaign_stop_keyword
    end

    # Asked for by several hooks of one message: the workspace's words are read once.
    def omni_stop_check = @omni_stop_check ||= Omni::CampaignKeywordOptOutHandler.new(self)

    private

    def omni_check_campaign_stop_keyword
      Omni::CampaignKeywordOptOutHandler.handle!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageCampaignOptOutConcern] keyword check failed message_id=#{id} error=#{e.class}")
      retry_campaign_stop_keyword
    end

    def retry_campaign_stop_keyword
      Omni::CampaignOptOutRetryJob.perform_later(id)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageCampaignOptOutConcern] retry not queued message_id=#{id} error=#{e.class}")
    end
  end
end
