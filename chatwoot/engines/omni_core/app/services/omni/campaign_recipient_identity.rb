# frozen_string_literal: true

module Omni
  # Extracts normalized phone/BSUID HMAC hashes from an inbound WhatsApp message
  # so reply attribution and context preservation share one identity rule.
  module CampaignRecipientIdentity
    module_function

    def for_message(message)
      source_id = message.conversation&.contact_inbox&.source_id.to_s.strip
      bsuid_hmac = source_id.match?(RegexHelper::WHATSAPP_BSUID_REGEX) ? Omni::PhoneHmac.for_bsuid(source_id) : nil
      phones = [(source_id unless bsuid_hmac), message.conversation&.contact&.phone_number]
      [phones.filter_map { |phone| Omni::PhoneHmac.for_phone(phone) }.uniq, bsuid_hmac]
    end

    def matches_scope(scope, phone_hmacs, bsuid_hmac)
      parts = []
      parts << scope.where(phone_hmac: phone_hmacs) if phone_hmacs.any?
      parts << scope.where(bsuid_hmac: bsuid_hmac) if bsuid_hmac.present?
      return nil if parts.empty?

      parts.reduce(:or)
    end
  end
end
