# frozen_string_literal: true

module Omni
  # Who wrote a message: the one answer for everything that asks "did a person write this?".
  module MessageAuthor
    BOTS = %w[AgentBot Captain::Assistant].freeze
    # Lines of the product itself, also when a bot sends them.
    PRODUCT_LINES = %w[out_of_hours bot_notice stop_question].freeze
    # The Page's own inbox at Meta. A copy with another app's id is another program, not a person.
    PAGE_INBOX_APP = '263902037430900'

    module_function

    # 'customer' | 'person' | 'bot' | 'automatic' (a notice, a campaign, an automation rule). No query.
    def kind(message)
      return 'customer' if message.incoming?

      attributes = message.content_attributes.to_h.with_indifferent_access
      return 'automatic' if automatic?(message, attributes)
      return 'bot' if BOTS.include?(message.sender_type)

      message.sender_type == 'User' || attributes[:external_echo] ? 'person' : 'automatic'
    end

    def person?(message) = kind(message) == 'person'

    # Every private message is a whisper or a note, also of a kind the screens do not know (an AI handover
    # summary): otherwise it looks sent to the customer.
    def private_mode(message)
      [nil, '', 'whisper'].include?(message.content_attributes.to_h['omni_kind']) ? 'whisper' : 'note'
    end

    # What omni-ai calls them.
    def ai_role(message)
      { 'customer' => 'customer', 'person' => 'agent', 'bot' => 'assistant', 'automatic' => 'notice' }.fetch(kind(message))
    end

    def automatic?(message, attributes)
      return true if PRODUCT_LINES.include?(attributes[:omni_kind]) || attributes[:automation_rule_id].present?
      return true if attributes[:campaign_id].present? || message.additional_attributes.to_h['campaign_id'].present?
      return true if attributes[:omni_automated].present? && BOTS.exclude?(message.sender_type)

      attributes[:external_echo].present? && [nil, '', PAGE_INBOX_APP].exclude?(attributes[:omni_echo_app]&.to_s)
    end
  end
end
