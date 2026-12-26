# frozen_string_literal: true

module Omni
  # Checks inbound WhatsApp messages and button replies for a stop: the whole message must be a
  # stop keyword or phrase (see ArabicNormalizer.keyword). Records opt-out, withdraws
  # active consent, and appends a conversation event. Never blocks message delivery.
  class CampaignKeywordOptOutHandler
    # What people write besides the workspace's own stop keywords. Compared with the whole message,
    # so each must mean "no more marketing" when it stands alone; "cancel the order" never may.
    PHRASES = [
      'Stop promotions', 'Stop offers', 'Stop messages', 'Stop sending messages', 'Please stop', 'No more messages',
      'No more offers', 'Unsubscribe me', 'Opt out', 'Remove me from your list',
      'Stop please', 'Stop messaging me', 'Unsubscribe please',
      'إيقاف العروض', 'وقف العروض', 'إيقاف الرسائل', 'وقف الرسائل', 'إلغاء الاشتراك', 'الغي الاشتراك',
      'لا أريد رسائل', 'لا أريد عروض', 'بلاش رسايل', 'بلاش عروض', 'كفاية رسايل', 'كفاية عروض',
      'وقف', 'وقفوا الرسايل', 'وقف الرسايل', 'وقف الاعلانات', 'متبعتوش رسايل', 'متبعتوش رسايل تاني',
      'بلاش رسائل', 'بلاش رسايل لو سمحت', 'بلاش رسائل لو سمحت',
      *%w[عايز عاوز عايزة عاوزة عايزين عاوزين].flat_map do |want|
        %w[رسايل عروض اعلانات].flat_map { |what| ["مش #{want} #{what}", "مش #{want} #{what} تاني"] }
      end
    ].freeze

    # These also mean "cancel my order". They are a stop only as an answer to an offer, and even then nothing closes.
    UNCLEAR = %w[إلغاء cancel].map { |word| Omni::ArabicNormalizer.keyword(word) }.freeze
    CONVERSATION_GOES_ON = 24.hours

    def self.handle!(message)
      message.omni_stop_check.call
    end

    def self.stop_message?(message)
      message.omni_stop_check.stop_match?
    end

    def initialize(message)
      @message = message
    end

    def stop_match?
      return @stop_match if defined?(@stop_match)

      @stop_match = eligible_message? && (Omni::StopQuestion.answer(@message) || opt_out_source).present?
    end

    def call
      return false unless eligible_message?

      answer = Omni::StopQuestion.answer(@message)
      @source = answer ? 'keyword' : opt_out_source
      return false unless @source

      phone_hmacs, bsuid_hmac = extract_identifiers
      return false if phone_hmacs.empty? && bsuid_hmac.nil?

      record_opt_outs!(phone_hmacs, bsuid_hmac)
      phone_hmacs.each { |hmac| Omni::MarketingConsent.withdraw_for_phone!(account_id: @message.account_id, phone_hmac: hmac) }
      mark_all_messages!(answer == 'all') if answer
      ask = record_event! && !answer && @source == 'keyword'
      Omni::StopQuestion.ask!(@message) if ask
      # The order behind an unclear word may still have to be cancelled, by somebody.
      Omni::StopConversation.close_later(@message.conversation, answered: !ask) unless unclear?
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
      said = [typed, button && button[:payload]].compact
      return if said.none? { |text| matches?(text, stop_words) }
      return if unclear? && !answers_offer?

      button ? 'button' : 'keyword'
    end

    def unclear?
      said = [@message.content, @message.content_attributes.to_h.with_indifferent_access.dig(:whatsapp_button_reply, :payload)]
      said.compact.any? { |text| UNCLEAR.include?(Omni::ArabicNormalizer.keyword(text.to_s.squish)) }
    end

    # Is an unclear word about our offers? The message it answers decides, else the last one this person got.
    def answers_offer?
      quoted = @message.content_attributes.to_h.with_indifferent_access[:in_reply_to_external_id].presence
      campaign = quoted && campaign_messages.find_by(wamid: quoted)
      return campaign.campaign.template_category == 'MARKETING' if campaign

      written = our_messages.find_by(source_id: quoted) if quoted
      return offer?(written) if written

      last = our_messages.where(id: ...@message.id).reorder(id: :desc).first
      campaign = campaign_messages.where.not(sent_at: nil).order(sent_at: :desc).first
      return campaign.campaign.template_category == 'MARKETING' if campaign && (last.nil? || campaign.sent_at > last.created_at)

      last.nil? || offer?(last)
    end

    # Not an offer: what a person or a bot wrote, a service template, and a choice of ours.
    def offer?(message)
      attributes = message.content_attributes.to_h.stringify_keys
      template = message.additional_attributes.to_h['template_params']
      return Omni::MarketingOptOutGuard.marketing_template?(@message.inbox.channel, template['name'], template['language']) if template

      campaign = attributes['campaign_id']
      return Omni::Campaign.exists?(id: campaign, template_category: 'MARKETING') if campaign
      return false if attributes.values_at('items', 'omni_flow_buttons').any?(&:present?)

      written = message.sender_type || attributes['external_echo']
      written.blank? || message.created_at < CONVERSATION_GOES_ON.ago
    end

    def our_messages = @message.conversation.messages.where(message_type: %i[outgoing template], private: false)

    def campaign_messages
      phone_hmacs, bsuid_hmac = extract_identifiers
      rows = Omni::CampaignRecipient.for_account(@message.account_id).includes(:campaign)
      rows.where(phone_hmac: phone_hmacs).or(rows.where(bsuid_hmac: [bsuid_hmac].compact))
    end

    def matches?(text, keywords)
      typed = Omni::ArabicNormalizer.keyword(text.to_s.squish)
      !typed.empty? && keywords.any? { |keyword| Omni::ArabicNormalizer.keyword(keyword) == typed }
    end

    def stop_words
      return @stop_words if @stop_words

      setting = Omni::WorkspaceSetting.find_by(account_id: @message.account_id)
      @stop_words = (setting ? setting.resolved_campaign_stop_keywords : Omni::WorkspaceSetting::DEFAULT_CAMPAIGN_STOP_KEYWORDS) + PHRASES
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

    def mark_all_messages!(value)
      phone_hmacs, bsuid_hmac = extract_identifiers
      scope = Omni::CampaignOptOut.for_account(@message.account_id)
      scope.where(phone_hmac: phone_hmacs).or(scope.where(bsuid_hmac: [bsuid_hmac].compact)).find_each do |row|
        row.update!(all_messages: value)
      end
      value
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
        # The screen has its own words for this event type (conversationEvents.ts).
        summary: 'Customer opted out of marketing messages',
        metadata: { source: @source, message_id: @message.id, unclear: (true if unclear?) }.compact
      )
    end
  end
end
