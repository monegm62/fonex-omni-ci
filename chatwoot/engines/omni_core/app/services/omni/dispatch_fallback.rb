# frozen_string_literal: true

module Omni
  # Rules 5 and 6 of design section 9: nobody else takes the message, so the AI Agent or a
  # workgroup does, and the decision is recorded.
  module DispatchFallback
    module_function

    def settle(conversation, message, meta)
      Omni::ConversationOwner.record!(conversation, message, fall_through(conversation.reload, message), meta)
      Omni::ConversationOwner.allow!(conversation.id)
    end

    # Rules 5 and 6 for a message a run gave up. false: there is nothing left to hand on, because
    # a person holds the conversation, it is resolved, or a later message was decided elsewhere.
    def release(conversation, run_id:, message_id:, reason:)
      return false if conversation.resolved? || !Omni::AiChannelRuntime.available_to_ai?(conversation)
      return false if moved_on?(conversation, run_id, message_id)

      incoming = conversation.messages.where(message_type: :incoming, private: false).reorder(id: :desc)
      message = (message_id && incoming.find_by(id: message_id)) || incoming.first
      return false unless message

      settle(conversation, message, { 'released_run_id' => run_id, 'reason' => reason.presence })
      true
    end

    def moved_on?(conversation, run_id, message_id)
      last = Omni::ConversationOwner.last_decision(conversation)
      return false if last.nil? || last.metadata['run_id'].to_s == run_id

      message_id.nil? || last.metadata['message_id'].to_i > message_id
    end

    def fall_through(conversation, message)
      # A person may have taken over while omni-flows was working.
      return 'human' unless Omni::AiChannelRuntime.available_to_ai?(conversation)

      if ai_assignment?(conversation)
        Omni::AiChannelRuntime.request_run!(message, after_transcript: true)
        return 'ai_agent'
      end
      route(conversation) ? 'workgroup' : 'none'
    end

    def ai_assignment?(conversation)
      Omni::AiChannelRuntime.assignment_for(conversation).present?
    rescue StandardError => e
      Rails.logger.warn("[Omni::DispatchFallback] AI assignment check failed for #{conversation.id}: #{e.class}")
      false
    end

    def route(conversation)
      Omni::RoutingEngine.new(account: conversation.account).route_conversation!(conversation)
    end
  end
end
