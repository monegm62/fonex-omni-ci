# frozen_string_literal: true

module Omni
  # Shared guard blocking MARKETING WhatsApp templates to opted-out recipients
  # across Inbox, outbound initiation, and Chatwoot's SendOnWhatsappService.
  # UTILITY templates and free-form replies are never blocked here.
  module MarketingOptOutGuard
    class CustomerOptedOutError < StandardError; end

    ERROR_KEY = 'customer_opted_out'

    class << self
      def ensure_allowed!(account:, channel:, recipient:, template_name:, language: nil, contact: nil)
        return unless account && channel.is_a?(::Channel::Whatsapp)
        return unless marketing_template?(channel, template_name, language)
        return unless opted_out?(account_id: account.id, recipient: recipient, contact: contact) ||
                      blocked_us?(account.id, recipient, contact)

        raise CustomerOptedOutError, 'Customer has opted out of marketing messages'
      end

      def opted_out?(account_id:, recipient:, contact: nil)
        phone_hmacs, bsuid_hmacs = collect_identity_hashes(recipient, contact)
        return false if phone_hmacs.empty? && bsuid_hmacs.empty?

        scope = Omni::CampaignOptOut.for_account(account_id)
        return true if phone_hmacs.any? && scope.exists?(phone_hmac: phone_hmacs)

        bsuid_hmacs.any? && scope.exists?(bsuid_hmac: bsuid_hmacs)
      end

      private

      # 130403: the person blocked the business. Lifted when they write again.
      def blocked_us?(account_id, recipient, contact)
        phone_hmacs, bsuid_hmacs = collect_identity_hashes(recipient, contact)
        scope = Omni::CampaignCooldown.for_account(account_id).active.where(reason_code: '130403')
        scope.where(phone_hmac: phone_hmacs).or(scope.where(bsuid_hmac: bsuid_hmacs)).exists?
      end

      def marketing_template?(channel, template_name, language)
        Array(channel.message_templates).any? do |item|
          item['name'].to_s == template_name.to_s &&
            (language.blank? || item['language'].to_s.casecmp?(language.to_s)) &&
            item['category'].to_s.casecmp?('MARKETING')
        end
      end

      def collect_identity_hashes(recipient, contact)
        phone_hmacs = []
        bsuid_hmacs = []

        rec = recipient.to_s.delete_prefix('whatsapp:').strip
        if rec.present?
          if rec.match?(RegexHelper::WHATSAPP_BSUID_REGEX)
            bsuid_hmacs << Omni::PhoneHmac.for_bsuid(rec)
          else
            phone_hmacs << Omni::PhoneHmac.for_phone(rec)
          end
        end

        phone_hmacs << Omni::PhoneHmac.for_phone(contact.phone_number) if contact&.phone_number.present?
        [phone_hmacs.compact.uniq, bsuid_hmacs.compact.uniq]
      end
    end
  end
end
