# frozen_string_literal: true

module Omni
  # Checks inbound WhatsApp messages and button replies for an exact stop keyword match
  # (see ArabicNormalizer.keyword). Records opt-out, withdraws
  # active consent, and appends a conversation event. Never blocks message delivery.
  class CampaignKeywordOptOutHandler
    # Opt-out button labels; typed text matches the workspace's stop keywords only.
    BUTTON_OPT_OUTS = ['Stop promotions', 'إيقاف العروض'].freeze

    def self.handle!(message)
      new(message).call
    end

    def self.stop_message?(message)
      new(message).stop_match?
    end

    def initialize(message)
      @message = message
    end

    def stop_match?
      eligible_message? && opt_out_source.present?
    end

    def call
      return false unless eligible_message?

      @source = opt_out_source
      return false unless @source

      phone_hmacs, bsuid_hmac = extract_identifiers
      return false if phone_hmacs.empty? && bsuid_hmac.nil?

      record_opt_outs!(phone_hmacs, bsuid_hmac)
      phone_hmacs.each { |hmac| Omni::MarketingConsent.withdraw_for_phone!(account_id: @message.account_id, phone_hmac: hmac) }
      record_event!
      true
    end

    private

    def eligible_message?
      @message.present? && @message.incoming? && !@message.private? && @message.inbox&.channel.is_a?(::Channel::Whatsapp)
    end

    def opt_out_source
      attributes = @message.content_attributes.to_h.with_indifferent_access
      button = attributes[:whatsapp_button_reply]
      # Omni::Catalogue adds the product to the text of a question about it.
      typed = attributes.dig(:omni_referred_product, :question).presence || @message.content
      return ('keyword' if matches?(typed, stop_keywords)) unless button

      replies = [@message.content, button[:payload]]
      'button' if replies.any? { |reply| matches?(reply, stop_keywords + BUTTON_OPT_OUTS) }
    end

    def matches?(text, keywords)
      typed = Omni::ArabicNormalizer.keyword(text)
      !typed.empty? && keywords.any? { |keyword| Omni::ArabicNormalizer.keyword(keyword) == typed }
    end

    def stop_keywords
      setting = Omni::WorkspaceSetting.find_by(account_id: @message.account_id)
      setting ? setting.resolved_campaign_stop_keywords : Omni::WorkspaceSetting::DEFAULT_CAMPAIGN_STOP_KEYWORDS
    end

    # The WhatsApp number that wrote and the contact's phone can differ: both refuse marketing.
    def extract_identifiers
      source_id = @message.conversation&.contact_inbox&.source_id.to_s.strip
      bsuid_hmac = source_id.match?(RegexHelper::WHATSAPP_BSUID_REGEX) ? Omni::PhoneHmac.for_bsuid(source_id) : nil
      phones = [(source_id unless bsuid_hmac), @message.conversation&.contact&.phone_number]
      [phones.filter_map { |phone| Omni::PhoneHmac.for_phone(phone) }.uniq, bsuid_hmac]
    end

    def record_opt_outs!(phone_hmacs, bsuid_hmac)
      scope = Omni::CampaignOptOut.for_account(@message.account_id)
      phone_hmacs.each { |hmac| record_phone!(scope, hmac, bsuid_hmac) }
      record_bsuid!(scope, phone_hmacs, bsuid_hmac) if bsuid_hmac
      # A Meta "resume" removes user_preferences rows only, so a typed stop must not stay one.
      scope.where(phone_hmac: phone_hmacs).or(scope.where(bsuid_hmac: [bsuid_hmac].compact))
           .where(source: 'user_preferences').find_each { |row| row.update!(source: @source) }
    end

    def record_phone!(scope, phone_hmac, bsuid_hmac)
      return if scope.exists?(phone_hmac: phone_hmac)

      same_bsuid = bsuid_hmac && scope.find_by(bsuid_hmac: bsuid_hmac)
      return same_bsuid.update!(phone_hmac: phone_hmac) if same_bsuid && same_bsuid.phone_hmac.blank?

      create_opt_out!(phone_hmac: phone_hmac, bsuid_hmac: (bsuid_hmac unless same_bsuid))
    end

    def record_bsuid!(scope, phone_hmacs, bsuid_hmac)
      return if scope.exists?(bsuid_hmac: bsuid_hmac)

      row = scope.where(phone_hmac: phone_hmacs, bsuid_hmac: nil).first
      row ? row.update!(bsuid_hmac: bsuid_hmac) : create_opt_out!(bsuid_hmac: bsuid_hmac)
    end

    def create_opt_out!(identifiers)
      Omni::CampaignOptOut.create!(
        identifiers.merge(account_id: @message.account_id, source: @source, inbox_id: @message.inbox_id)
      )
    end

    # Once per message: the retry job may run after the event was written.
    def record_event!
      return if Omni::ConversationEvent.for_account(@message.account_id)
                                       .where(conversation_id: @message.conversation_id, event_type: 'campaign_opt_out')
                                       .exists?(["metadata->>'message_id' = ?", @message.id.to_s])

      Omni::ConversationEvent.record!(
        account: @message.account, conversation: @message.conversation,
        event_type: 'campaign_opt_out',
        summary: 'Customer opted out of marketing messages',
        metadata: { source: @source, message_id: @message.id }
      )
    end
  end
end
