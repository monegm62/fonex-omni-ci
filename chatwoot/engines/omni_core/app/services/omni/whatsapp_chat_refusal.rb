# frozen_string_literal: true

module Omni
  # What Meta's refusal of a chat message means beyond that message, as it already does for a campaign: a code
  # about the number closes it to templates and rings the bell, a code about the person is kept for that person.
  module WhatsappChatRefusal
    # One busy number refuses many messages a second for the same reason.
    NOTE_EVERY = 5.minutes.to_i
    ALERT_EVERY = 1.day.to_i
    Person = Struct.new(:account_id, :phone_hmac, :bsuid_hmac, :campaign)

    class << self
      include Omni::CampaignRecipientSideEffects

      def call(message, code)
        return if code.blank? || message.blank?

        decision = Omni::MetaErrorClassifier.classify_error_code(code)
        case decision.action
        when :pause then close_number(message, decision.pause_reason)
        when :failed then apply_side_effect!(person(message), decision)
        end
      rescue StandardError => e
        # The report itself has to be stored whatever happens here.
        Rails.logger.error("[Omni::WhatsappChatRefusal] message #{message.id}: #{e.class}")
      end

      private

      def close_number(message, reason)
        return unless Omni::CampaignSendGate::RESTRICTION_WAITS.key?(reason)

        config = Omni::ChannelConfig.find_by(inbox_id: message.inbox_id, channel_kind: 'whatsapp_cloud')
        return unless config && first?("noted:#{config.id}:#{reason}", NOTE_EVERY)

        Omni::CampaignSendGate.restrict!(config, reason)
        return unless first?("alerted:#{config.id}:#{reason}", ALERT_EVERY)

        Omni::AuditLog.record!(
          action: 'whatsapp.account_restricted', account_id: config.account_id, target_type: 'Omni::ChannelConfig', target_id: config.id,
          metadata: { channel: config.inbox.name, restriction: reason }
        )
      end

      def first?(key, seconds) = ::Redis::Alfred.set("omni:wa:refusal:#{key}", '1', nx: true, ex: seconds)

      def person(message)
        source_id = message.conversation.contact_inbox.source_id.to_s
        bsuid = source_id.match?(RegexHelper::WHATSAPP_BSUID_REGEX)
        # The message stands where a campaign's recipient has its campaign: only the inbox is read from it.
        Person.new(message.account_id, (Omni::PhoneHmac.for_phone(source_id) unless bsuid),
                   (Omni::PhoneHmac.for_bsuid(source_id) if bsuid), message)
      end
    end
  end
end
