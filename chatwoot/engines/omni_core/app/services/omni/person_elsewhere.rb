# frozen_string_literal: true

module Omni
  # Somebody of the company answered from Meta's own inbox or from the WhatsApp Business phone app: no bot speaks
  # in that conversation until it is resolved, or until a day has passed without another such answer.
  module PersonElsewhere
    EVENT = 'answered_elsewhere'
    HOLD = 24.hours
    # Instant replies and away messages arrive as the same kind of copy, but nobody types this fast.
    AUTOMATIC_WITHIN = 15.seconds
    # The owner's decision for now: after this much time in business hours without an answer, others get the chat.
    ANSWER_WITHIN = 30.minutes

    module_function

    def record!(message)
      return unless message.outgoing? && message.content_attributes['external_echo'] && Omni::MessageAuthor.person?(message)
      return mark_automatic!(message) if automatic?(message)

      Omni::ConversationEvent.record!(
        account: message.account, conversation: message.conversation, event_type: EVENT,
        summary: 'Answered outside this inbox', metadata: { message_id: message.id }
      )
    end

    # Remembered on the message, so that the first reply, the SLA clock and the AI see no person in it either.
    # Without callbacks: this runs inside those of the new message.
    def mark_automatic!(message)
      message.update_columns(content_attributes: message.content_attributes.merge('omni_automated' => true), updated_at: Time.current)
    end

    # The copy of a message of ours came before we knew its id.
    def forget!(message)
      Omni::ConversationEvent.for_account(message.account_id).where(conversation_id: message.conversation_id, event_type: EVENT)
                             .where("metadata->>'message_id' = ?", message.id.to_s).delete_all
    end

    # Counted from the first message nobody has answered yet: a person who answers the third line of three has
    # read them all.
    def automatic?(message)
      before = message.conversation.messages.where(private: false).where(::Message.arel_table[:id].lt(message.id))
      answered = before.where(message_type: %i[outgoing template]).maximum(:id)
      waiting = before.where(message_type: :incoming)
      waiting = waiting.where(::Message.arel_table[:id].gt(answered)) if answered
      asked = waiting.reorder(:id).first
      asked.present? && written_at(message) - written_at(asked) < AUTOMATIC_WITHIN
    end

    # Meta's own time, where the event had one: a webhook can reach us long after it was written.
    def written_at(message)
      milliseconds = message.content_attributes['omni_meta_time'].to_i
      milliseconds.positive? ? Time.zone.at(milliseconds / 1000.0) : message.created_at
    end

    def holding?(conversation)
      events = Omni::ConversationOwner.events(conversation)
      events.where(event_type: EVENT).exists? && holds?(events, Omni::ConversationOwner.last_resolved_at(conversation))
    end

    # A customer writes while somebody answers from Meta's app: if nobody does, the chat goes to the queue.
    def watch(message)
      return unless message.incoming? && holding?(message.conversation)

      Omni::ElsewhereUnansweredJob.set(wait: ANSWER_WITHIN).perform_later(message.id)
    end

    # events: those of one conversation; resolved_at: its last resolve.
    def holds?(events, resolved_at)
      since = [resolved_at, HOLD.ago].compact.max
      events.where(event_type: EVENT).where(Omni::ConversationEvent.arel_table[:occurred_at].gt(since)).exists?
    end
  end
end
