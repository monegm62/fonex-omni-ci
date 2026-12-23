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

      incoming = conversation.messages.where(message_type: :incoming, private: false).reorder(id: :desc)
      message = (message_id && incoming.find_by(id: message_id)) || incoming.first
      return false unless message && !moved_on?(conversation, run_id, message, message_id)

      settle(conversation, message, { 'released_run_id' => run_id, 'reason' => reason.presence })
      true
    end

    def moved_on?(conversation, run_id, message, message_id)
      last = Omni::ConversationOwner.last_decision(conversation)
      return false unless last

      decided = last.metadata['message_id'].to_i
      return decided >= message.id if last.metadata['released_run_id'] == run_id # already handed on
      return false if last.metadata['run_id'].to_s == run_id
      return decided > message_id if message_id

      # No id: while a message is being decided, the last record is about an older one.
      !Omni::ConversationOwner.asking?(conversation.id)
    end

    def fall_through(conversation, message)
      # A person may have taken over while omni-flows was working.
      return 'human' unless Omni::AiChannelRuntime.available_to_ai?(conversation)

      if ai_assignment?(conversation)
        Omni::AiChannelRuntime.request_run!(message, after_transcript: true)
        return 'ai_agent'
      end
      # A released run may already have answered this message.
      unless Omni::ConversationOwner.flow_posted_since?(conversation, message.id)
        Omni::OutOfHoursReplyService.maybe_send!(conversation, message: message, reason: :inbound)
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
