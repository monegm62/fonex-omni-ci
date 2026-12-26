# frozen_string_literal: true

module Omni
  # The line that says a machine is answering, where the law asks for it (Meta names California and Germany).
  # Before a bot's first message, and again after a person wrote or after a day without a message.
  # https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy
  module BotNotice
    AGAIN_AFTER = 24.hours

    module_function

    # nil: nothing to say now.
    def text_for(conversation)
      setting = Omni::WorkspaceSetting.find_by(account_id: conversation.account_id)
      return unless setting&.bot_notice_enabled

      last = last_answer(conversation)
      return if last&.sender.is_a?(::AgentBot) && last.created_at > AGAIN_AFTER.ago

      texts = setting.resolved_auto_reply_texts
      asked = Omni::FlowMessagePayload.new(conversation, nil).language.to_s.split(/[-_]/).first.to_s.downcase
      (texts[asked] || texts[setting.default_locale] || texts.values.first).to_h['bot_notice'].to_s.strip.presence
    end

    # What a person or a bot said. The product's own lines (out of hours, the stop question) are neither.
    def last_answer(conversation)
      sent = conversation.messages.where(message_type: :outgoing, private: false).reorder(id: :desc).limit(20)
      sent.detect do |message|
        message.content_attributes['omni_kind'].blank? && (message.sender_type || message.content_attributes['omni_automated'].blank?)
      end
    end
  end
end
