# frozen_string_literal: true

module Omni
  # Clears indefinite 130403 recipient-block suppression when the customer sends
  # a new inbound WhatsApp message. Never touches opt-outs or 131049/131066 cooldowns.
  module MessageCampaignUnblockConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_clear_campaign_block_safely
    end

    private

    def omni_clear_campaign_block_safely
      return unless incoming? && !private? && inbox&.channel.is_a?(::Channel::Whatsapp)

      phone_hmac, bsuid_hmac = omni_unblock_identity_hashes
      Omni::CampaignCooldown.clear_block!(account_id: account_id, phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac)
    rescue StandardError => e
      Rails.logger.warn("[Omni::MessageCampaignUnblockConcern] ignored error=#{e.class} message_id=#{id}")
    end

    def omni_unblock_identity_hashes
      source_id = conversation&.contact_inbox&.source_id.to_s.strip
      contact_phone = conversation&.contact&.phone_number.to_s.strip
      bsuid_hmac = source_id.match?(RegexHelper::WHATSAPP_BSUID_REGEX) ? Omni::PhoneHmac.for_bsuid(source_id) : nil
      phone_src = contact_phone.presence || (bsuid_hmac.nil? ? source_id : nil)
      [Omni::PhoneHmac.for_phone(phone_src), bsuid_hmac]
    end
  end
end
