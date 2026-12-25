# frozen_string_literal: true

module Omni
  # The body of omni-flows' POST /internal/v1/dispatch, and the conversation facts its calls read.
  class FlowMessagePayload
    def initialize(conversation, message = nil)
      @conversation = conversation
      @message = message
    end

    def to_h(may_start:)
      config = Omni::InboundDispatcher.channel_config(@conversation.inbox_id)
      {
        message_id: @message.id, conversation_id: @conversation.id, contact_id: @conversation.contact_id,
        inbox_id: @conversation.inbox_id, channel: Omni::InboundDispatcher.channel_of(@conversation, config),
        inbox_channel_id: config.id, language: language, message: message_body, contact: contact, may_start: may_start
      }
    end

    def language
      @message&.content_attributes&.dig('visitor_locale').presence ||
        @conversation.additional_attributes&.dig('visitor_locale').presence ||
        @conversation.contact&.additional_attributes&.dig('language').presence ||
        Omni::WorkspaceSetting.find_by(account_id: @conversation.account_id)&.default_locale.presence || 'en'
    end

    def contact
      record = @conversation.contact
      extra = record&.additional_attributes || {}
      { name: record&.name, email: record&.email, phone: record&.phone_number, city: extra['city'], gender: extra['gender'] }
        .merge(ad)
    end

    private

    # The ad this conversation came from, so a flow can branch on it.
    def ad
      referral = @conversation.omni_ad_referral
      referral ? { ad_id: referral.source_id, ad_title: referral.headline, ad_source: referral.source_type } : {}
    end

    def message_body
      text = Omni::VoiceTranscription.content_for_ai(@message).to_s
      { text: text, payload: pressed_payload(text),
        attachments: @message.attachments.map { |a| { type: a.file_type, url: a.download_url } } }
    end

    # Channels give back a pressed button as its title only: find it among the last buttons a flow sent.
    def pressed_payload(text)
      sent = @conversation.messages.where(message_type: :outgoing, private: false, sender_type: 'AgentBot')
                          .where(::Message.arel_table[:id].lt(@message.id)).reorder(id: :desc).limit(5)
      buttons = sent.filter_map { |m| m.content_attributes['omni_flow_buttons'] }.first
      buttons&.find { |button| button['title'].to_s.casecmp?(text.strip) }&.fetch('payload', nil)
    end
  end
end
