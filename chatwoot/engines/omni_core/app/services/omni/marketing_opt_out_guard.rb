# frozen_string_literal: true

module Omni
  # Shared guard blocking MARKETING WhatsApp templates to opted-out recipients
  # across Inbox, outbound initiation, and Chatwoot's SendOnWhatsappService.
  # UTILITY templates are blocked only to those who stopped every message; free-form replies never.
  module MarketingOptOutGuard
    ERROR_KEY = 'customer_opted_out'

    # code is what the API answers and what a message that was not sent keeps.
    class NotAllowedError < StandardError
      attr_reader :code

      def initialize(message = nil, code: nil)
        super(message)
        @code = code
      end
    end

    class CustomerOptedOutError < NotAllowedError
      def initialize(message = 'Customer has opted out of marketing messages')
        super(message, code: ERROR_KEY)
      end
    end

    REFUSALS = {
      'contact_blocked' => 'This contact is blocked in WhatsApp',
      'cooldown' => 'Meta asked to pause marketing messages to this person',
      'no_consent' => 'There is no recorded consent of this person to marketing messages',
      'frequency_cap' => 'This person already got the allowed number of marketing messages'
    }.freeze

    class << self
      def ensure_allowed!(account:, channel:, recipient:, template_name:, language: nil, contact: nil)
        return unless account && channel.is_a?(::Channel::Whatsapp)
        return ensure_not_stopped!(account, channel, recipient, contact, template_name) unless marketing_template?(channel, template_name,
                                                                                                                   language)
        raise CustomerOptedOutError if opted_out?(account_id: account.id, recipient: recipient, contact: contact)

        refuse!('contact_blocked') if blocked?(account.id, recipient, contact)
      end

      # A marketing template a person or a program sends to one customer keeps the rules of a campaign:
      # no stop, no pause Meta asked for, a consent on record and the weekly limit. message: the one
      # being sent now. consent: { source:, user: }, how this person agreed, to be kept as evidence.
      def ensure_sendable!(account:, channel:, recipient:, template_name:, language: nil, contact: nil, message: nil, consent: nil)
        ensure_allowed!(account: account, channel: channel, recipient: recipient, template_name: template_name,
                        language: language, contact: contact)
        return unless marketing_template?(channel, template_name, language)

        phones, bsuids = collect_identity_hashes(recipient, contact)
        settings = (Omni::WorkspaceSetting.find_by(account_id: account.id) || Omni::WorkspaceSetting.new).resolved_campaign_settings
        refuse!('cooldown') if cooling_down?(account.id, phones, bsuids)
        record_consent!(account.id, phones + bsuids, consent) if consent && consent[:source].present?
        refuse!('no_consent') if settings[:require_consent] && !consented?(account.id, phones + bsuids)
        refuse!('frequency_cap') unless within_limit?(account.id, phones.first, bsuids.first, settings, message)
      end

      def opted_out?(account_id:, recipient:, contact: nil, scope: Omni::CampaignOptOut.all)
        phone_hmacs, bsuid_hmacs = collect_identity_hashes(recipient, contact)
        return false if phone_hmacs.empty? && bsuid_hmacs.empty?

        scope = scope.for_account(account_id)
        return true if phone_hmacs.any? && scope.exists?(phone_hmac: phone_hmacs)

        bsuid_hmacs.any? && scope.exists?(bsuid_hmac: bsuid_hmacs)
      end

      def marketing_template?(channel, template_name, language)
        Array(channel.message_templates).any? do |item|
          item['name'].to_s == template_name.to_s &&
            (language.blank? || item['language'].to_s.casecmp?(language.to_s)) &&
            item['category'].to_s.casecmp?('MARKETING')
        end
      end

      private

      # A sign-in code is what the person has just asked for.
      def ensure_not_stopped!(account, channel, recipient, contact, name)
        return if template_category(channel, name) == 'AUTHENTICATION'

        stopped = Omni::CampaignOptOut.where(all_messages: true)
        raise CustomerOptedOutError if opted_out?(account_id: account.id, recipient: recipient, contact: contact, scope: stopped)
      end

      def template_category(channel, name)
        Array(channel.message_templates).find { |item| item['name'].to_s == name.to_s }.to_h['category'].to_s.upcase
      end

      def refuse!(code)
        raise NotAllowedError.new(REFUSALS.fetch(code), code: code)
      end

      def cooling_down?(account_id, phones, bsuids)
        scope = Omni::CampaignCooldown.for_account(account_id).active
        scope.where(phone_hmac: phones).or(scope.where(bsuid_hmac: bsuids)).exists?
      end

      # A person known only by a WhatsApp user id is kept under the hash of that id.
      def consented?(account_id, identities)
        Omni::MarketingConsent.for_account(account_id).active.exists?(phone_hmac: identities, category: 'MARKETING')
      end

      def record_consent!(account_id, identities, consent)
        now = Time.current
        user = consent[:user]
        Omni::MarketingConsent.insert_all(identities.map do |identity|
          { account_id: account_id, phone_hmac: identity, category: 'MARKETING', source: consent[:source].to_s.strip.first(64),
            given_at: now, created_by: (user.id if user.is_a?(::User)), created_at: now, updated_at: now }
        end)
      end

      def within_limit?(account_id, phone_hmac, bsuid_hmac, settings, message)
        identity = { phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac }
        own = message && Omni::MarketingSend.create_with(account_id: account_id, **identity).find_or_create_by!(message_id: message.id)
        return true if Omni::CampaignFrequencyCap.room?(account_id: account_id, cap: settings[:frequency_cap],
                                                        window_days: settings[:frequency_cap_days], own: own, **identity)

        own&.destroy!
        false
      end

      # 130403: the company blocked this person in WhatsApp's own tools.
      def blocked?(account_id, recipient, contact)
        phone_hmacs, bsuid_hmacs = collect_identity_hashes(recipient, contact)
        scope = Omni::CampaignCooldown.for_account(account_id).active.where(reason_code: '130403')
        scope.where(phone_hmac: phone_hmacs).or(scope.where(bsuid_hmac: bsuid_hmacs)).exists?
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
