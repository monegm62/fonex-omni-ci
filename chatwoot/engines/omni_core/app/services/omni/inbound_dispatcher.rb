# frozen_string_literal: true

module Omni
  # Who answers a customer message (design section 9), decided once per message, one message at a
  # time per conversation: a person, then a flow (omni-flows resumes a waiting run or starts one),
  # then the AI Agent, then a workgroup. A workspace with no active flow never comes here: its
  # messages go straight to the Phase 7 hook, unchanged.
  module InboundDispatcher
    # ChannelConfig kind -> contract channel. Comments, email and API inboxes have no flows.
    CHANNELS = { 'webchat' => 'web_chat', 'messenger' => 'facebook', 'instagram_dm' => 'instagram',
                 'whatsapp_cloud' => 'whatsapp' }.freeze
    # Longer than any backlog: an expired set would drop messages.
    PENDING_TTL = 1.day.to_i

    module_function

    def channel_config(inbox_id)
      Omni::ChannelConfig.find_by(inbox_id: inbox_id, channel_kind: CHANNELS.keys)
    end

    def flows?(account_id, inbox_id)
      Omni::FlowWorkspace.active?(account_id) && channel_config(inbox_id)&.meta_blocked? == false
    end

    def channel_of(conversation, config)
      return 'instagram' if conversation.additional_attributes&.dig('type') == 'instagram_direct_message'

      CHANNELS.fetch(config.channel_kind)
    end

    # Routing on create / reopen waits for the message when a flow may answer it first.
    def claims?(conversation)
      conversation.open? && flows?(conversation.account_id, conversation.inbox_id) &&
        Omni::AiChannelRuntime.available_to_ai?(conversation)
    end

    # The entry point for an incoming message (the Phase 7 hook and a finished voice transcript).
    def request!(message, after_transcript: false)
      return unless Omni::AutomationGate.open?(message)

      unless message.incoming? && !message.private? && ours?(message)
        if message.incoming? && !message.private? && (after_transcript || !Omni::VoiceTranscription.eligible?(message))
          Omni::OutOfHoursReplyService.maybe_send!(message.conversation, message: message, reason: :inbound)
        end
        return Omni::AiChannelRuntime.request_run!(message, after_transcript: after_transcript)
      end

      Omni::FlowEvents.out_of_hours(message.conversation) unless after_transcript
      return if !after_transcript && Omni::VoiceTranscription.eligible?(message)

      enqueue(message)
    end

    def ours?(message)
      flows?(message.account_id, message.inbox_id) ||
        (channel_config(message.inbox_id).present? && Omni::ConversationOwner.left_to_flow?(message.conversation))
    end

    def enqueue(message)
      key = queue_key(message.conversation_id)
      ::Redis::Alfred.zadd(key, message.id, message.id.to_s)
      ::Redis::Alfred.expire(key, PENDING_TTL)
      Omni::InboundDispatchJob.perform_later(message.account_id, message.conversation_id)
    rescue StandardError => e
      # Without a queue or a job nothing would answer: give it to people now.
      Rails.logger.error("[Omni::InboundDispatcher] could not queue message #{message.id}: #{e.class}")
      Omni::DispatchFallback.route(message.conversation)
    end

    def next_pending_id(conversation_id)
      ::Redis::Alfred.zrangebyscore(queue_key(conversation_id), '-inf', '+inf', limit: [0, 1]).first&.to_i
    end

    def done!(conversation_id, message_id) = ::Redis::Alfred.zremrangebyscore(queue_key(conversation_id), message_id, message_id)

    def queue_key(conversation_id) = "omni:dispatch:pending:#{conversation_id}"

    # Call only under the conversation's dispatch lock (Omni::InboundDispatchJob). Acts first and
    # records after: each action is safe to repeat, a recorded message is never decided again.
    def dispatch(message)
      conversation = message.conversation.reload
      return unless Omni::CompanyStatus.active?(conversation.account_id)
      return if Omni::ConversationOwner.decided?(conversation, message)
      return leave_to_people(conversation, message) unless Omni::AiChannelRuntime.available_to_ai?(conversation)

      # Flows turned off since one handled this conversation: go straight to the next owner.
      return Omni::DispatchFallback.settle(conversation, message, {}) unless flows?(conversation.account_id, conversation.inbox_id)

      consult_flows(conversation, message)
    end

    # Queued or assigned: a person answers, maybe not before opening time.
    def leave_to_people(conversation, message)
      Omni::OutOfHoursReplyService.maybe_send!(conversation, message: message)
      Omni::ConversationOwner.record!(conversation, message, 'human')
      Omni::PersonElsewhere.watch(message)
    end

    def consult_flows(conversation, message)
      before = conversation.messages.maximum(:id)
      Omni::ConversationOwner.asking!(conversation.id)
      answer = ask_flows(conversation, message)
      return Omni::ConversationOwner.record_flow!(conversation, message, answer['run_id']) if answer && answer['status'] == 'handled'
      return if close_ask(conversation, message, answer, before)

      Omni::DispatchFallback.settle(conversation, message, answer ? {} : { 'flows' => 'unavailable' })
    end

    # Under the conversation's row lock a flow's post is either already there, or comes after and
    # is refused. true: an unanswered omni-flows had written after all, recorded as `flow`.
    def close_ask(conversation, message, answer, before)
      conversation.with_lock do
        Omni::ConversationOwner.asked!(conversation.id)
        if answer.nil? && Omni::ConversationOwner.flow_posted_since?(conversation, before)
          Omni::ConversationOwner.record!(conversation, message, 'flow')
          true
        else
          Omni::ConversationOwner.refuse!(conversation.id)
          false
        end
      end
    end

    # Dispatching kept failing: answer without flows (AI Agent, then workgroup), never raising,
    # so that the messages behind this one are not held.
    def give_up(message)
      conversation = message.conversation.reload
      return if Omni::ConversationOwner.decided?(conversation, message)

      Omni::ConversationOwner.asked!(conversation.id)
      Omni::ConversationOwner.refuse!(conversation.id)
      Omni::DispatchFallback.settle(conversation, message, { 'flows' => 'unavailable', 'error' => 'dispatch_failed' })
    rescue StandardError => e
      Rails.logger.error("[Omni::InboundDispatcher] could not fall through for message #{message.id}: #{e.class}")
    end

    # nil when omni-flows is down or slow: the message goes on to the AI Agent or a workgroup.
    def ask_flows(conversation, message)
      Omni::FlowsClient.new.dispatch(account_id: conversation.account_id,
                                     body: Omni::FlowMessagePayload.new(conversation, message)
                                                                   .to_h(may_start: !Omni::ConversationOwner.ai?(conversation)))
    rescue StandardError => e
      # The class only: messages can carry customer text.
      Rails.logger.error("[Omni::InboundDispatcher] flows unavailable for conversation #{conversation.id}: #{e.class}")
      nil
    end
  end
end
