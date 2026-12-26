# frozen_string_literal: true

module Omni
  # A conversation that holds only a stop has nothing left to do, and nobody would ever close it: where a bot
  # answers first, nobody was called. It closes without a word to the customer: no survey, no flow.
  module StopConversation
    REASON = 'customer_stop'
    # Room for the customer to answer our question, and for a bot that is still answering an earlier message.
    ANSWER_TIME = 1.hour
    SETTLE_TIME = 1.minute

    module_function

    def close_later(conversation, answered:)
      Omni::StopConversationCloseJob.set(wait: answered ? SETTLE_TIME : ANSWER_TIME).perform_later(conversation.id)
    end

    def close!(conversation)
      conversation.with_lock do
        next unless conversation.open? || conversation.pending?
        next if Omni::AiChannelRuntime.held_by_human?(conversation) || waiting?(conversation)

        conversation.update!(status: :resolved)
        Omni::ConversationEvent.record!(account: conversation.account, conversation: conversation, event_type: 'resolved',
                                        summary: 'The customer asked to stop messages, the conversation was closed',
                                        metadata: { reason: REASON })
      end
    end

    # Did the last resolve come from a stop?
    def closed?(conversation)
      last = Omni::ConversationEvent.for_account(conversation.account_id)
                                    .where(conversation_id: conversation.id, event_type: 'resolved')
                                    .reorder(occurred_at: :desc, id: :desc).first
      last&.metadata&.dig('reason') == REASON
    end

    # Anything the customer wrote since the last answer, besides a stop that can mean nothing else.
    def waiting?(conversation)
      messages = conversation.messages.where(private: false)
      answers = messages.where(message_type: :outgoing).reorder(id: :desc).limit(20)
      answered = answers.detect { |message| message.content_attributes['omni_kind'] != Omni::StopQuestion::KIND }
      open = messages.where(message_type: :incoming)
      open = open.where(::Message.arel_table[:id].gt(answered.id)) if answered
      stops = Omni::ConversationEvent.for_account(conversation.account_id)
                                     .where(conversation_id: conversation.id, event_type: 'campaign_opt_out')
                                     .where("metadata->>'unclear' IS NULL").pluck(Arel.sql("metadata->>'message_id'")).map(&:to_i)
      open.where.not(id: stops).exists?
    end
  end
end
