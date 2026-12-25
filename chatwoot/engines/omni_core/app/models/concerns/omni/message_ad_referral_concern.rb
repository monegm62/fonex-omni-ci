# frozen_string_literal: true

module Omni
  # Keeps the ad a conversation came from. A failure never blocks the message.
  module MessageAdReferralConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_record_ad_referral
    end

    private

    def omni_record_ad_referral
      Omni::AdReferralRecorder.record!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageAdReferralConcern] not recorded message_id=#{id} error=#{e.class}")
    end
  end
end
