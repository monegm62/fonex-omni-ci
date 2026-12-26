# frozen_string_literal: true

module Omni
  # Two machines that answer each other never stop by themselves. The same sentence three times, or thirty
  # messages of theirs that a bot answered in ten minutes, and people take over.
  module BotLoop
    WITHIN = 10.minutes
    SAME_TEXT = 3
    # A customer may send "1" or "yes" three times; an automatic reply is a sentence.
    MIN_LENGTH = 15
    MAX_ANSWERS = 30
    MAX_MESSAGES = 200
    REASON = 'The other side also looks like an automatic system. The conversation was handed over.'

    module_function

    # true: handed over, no bot may answer.
    def stop!(message)
      conversation = message.conversation
      return false unless looping?(recent_messages(conversation), message.content.to_s.strip) &&
                          Omni::AiChannelRuntime.available_to_ai?(conversation)

      bot = recent_messages(conversation).find_by(message_type: :outgoing, sender_type: 'AgentBot').sender
      Omni::AiHandoverService.new(account: conversation.account, conversation: conversation,
                                  actor: Omni::AiActor.new(agent_bot: bot, ai_agent_id: nil)).call(reason: REASON)
      true
    end

    # Asked for every message of a customer: three small columns, never the messages themselves.
    def looping?(recent, text)
      same = ::Message.sanitize_sql_array(["btrim(content, E' \\t\\n\\v\\f\\r') = ?", text])
      rows = recent.pluck(:message_type, :sender_type, Arel.sql(same))
      writers = rows.map { |type, sender,| type == 'incoming' ? :customer : (sender == 'AgentBot' && :bot) }
      return false unless writers.include?(:bot)
      return true if answered(writers) >= MAX_ANSWERS

      times = rows.count { |type, _, same_text| type == 'incoming' && same_text }
      text.length >= MIN_LENGTH && times >= SAME_TEXT && !offered?(recent, text)
    end

    # A flow can answer one message with several, so theirs are counted: those a bot wrote after. Newest first.
    def answered(writers)
      writers.each_cons(2).count { |pair| pair == %i[bot customer] }
    end

    # The title of a button or a menu entry of ours, tapped again and again.
    def offered?(recent, text)
      recent.where(message_type: :outgoing).any? do |one|
        choices = one.content_attributes.values_at('items', 'omni_flow_buttons').compact.flatten
        choices.any? { |choice| choice['title'].to_s.strip == text }
      end
    end

    def recent_messages(conversation)
      conversation.messages.where(private: false, message_type: %i[incoming outgoing], created_at: WITHIN.ago..)
                  .reorder(id: :desc).limit(MAX_MESSAGES)
    end
  end
end
