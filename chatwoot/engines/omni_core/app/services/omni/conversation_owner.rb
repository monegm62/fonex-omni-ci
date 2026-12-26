# frozen_string_literal: true

module Omni
  # Which of the automations holds a conversation, read from its events since the last resolve
  # (Phase 8 S5). People are Omni::AiChannelRuntime.held_by_human?.
  module ConversationOwner
    # Longer than the whole call to omni-flows; a worker that dies leaves it to expire.
    ASKING_TTL = 10
    REFUSED_TTL = 600
    # Runs started by these events speak to a customer who is still waiting in a queue.
    QUEUE_EVENTS = %w[handover_timeout bot_handover out_of_working_hours].freeze
    RESOLVED_EVENT = 'conversation_resolved'
    SYSTEM_EVENTS = [*QUEUE_EVENTS, RESOLVED_EVENT].freeze

    module_function

    # The AI Agent holds the current session: it was given the last message, or (before any flow
    # was active) it replied since the last resolve.
    def ai?(conversation)
      decision = last_decision(conversation)
      return decision.metadata['decision'] == 'ai_agent' if decision

      bots = Omni::AiAgentBot.for_account(conversation.account_id).pluck(:agent_bot_id)
      replies = conversation.messages.where(message_type: :outgoing, private: false, sender_type: 'AgentBot', sender_id: bots)
      since = last_resolved_at(conversation)
      replies = replies.where(::Message.arel_table[:created_at].gt(since)) if since
      replies.exists?
    end

    # May a run write, resolve or hand over? system_event: the event that started it, if any.
    # A resolved conversation takes only the run its resolve started, and none after a customer's stop.
    def may_act?(conversation, system_event = nil)
      return system_event == RESOLVED_EVENT && !Omni::StopConversation.closed?(conversation) if conversation.resolved?
      return true if QUEUE_EVENTS.include?(system_event) && waiting_in_queue?(conversation)

      flow_may_speak?(conversation)
    end

    # Queued and nobody assigned: no person has the conversation yet.
    def waiting_in_queue?(conversation)
      conversation.assignee_id.blank? &&
        Omni::QueueEntry.for_account(conversation.account_id).where(conversation_id: conversation.id, status: 'queued').exists?
    end

    # May a flow send to the customer? Not when a person holds the conversation, nor after the
    # message went elsewhere (a late answer to a timed-out dispatch must not answer twice).
    def flow_may_speak?(conversation)
      return false unless Omni::AiChannelRuntime.available_to_ai?(conversation)
      # omni-flows is being asked about the newest message: the last record is about an older one.
      return true if ::Redis::Alfred.exists?(asking_key(conversation.id))

      return false if ::Redis::Alfred.exists?(refused_key(conversation.id))

      !ai?(conversation) && last_decision(conversation)&.metadata&.dig('flows') != 'unavailable'
    end

    # A run that failed fast may be released before its dispatch is answered: the release's
    # record stays the last one. Under the row lock, which a release holds too.
    def record_flow!(conversation, message, run_id)
      conversation.with_lock do
        record!(conversation, message, 'flow', 'run_id' => run_id) unless released?(conversation.account_id, run_id)
        asked!(conversation.id)
      end
    end

    def released?(account_id, run_id)
      Omni::FlowRequest.exists?(account_id: account_id, kind: 'released_run', key: run_id.to_s)
    end

    def asking?(conversation_id)
      ::Redis::Alfred.exists?(asking_key(conversation_id))
    end

    def asking!(conversation_id)
      allow!(conversation_id)
      ::Redis::Alfred.set(asking_key(conversation_id), '1', ex: ASKING_TTL)
    end

    def asked!(conversation_id)
      ::Redis::Alfred.delete(asking_key(conversation_id))
    end

    # Between giving up on omni-flows and recording who answers instead.
    def refuse!(conversation_id)
      ::Redis::Alfred.set(refused_key(conversation_id), '1', ex: REFUSED_TTL)
    end

    def allow!(conversation_id)
      ::Redis::Alfred.delete(refused_key(conversation_id))
    end

    def refused_key(conversation_id)
      "omni:dispatch:refused:#{conversation_id}"
    end

    # Did a flow write after message `after_id`? Queue and resolve event runs do not count:
    # they answer an event, not the customer.
    def flow_posted_since?(conversation, after_id)
      bot_id = Omni::FlowWorkspace.where(account_id: conversation.account_id).pick(:agent_bot_id)
      return false unless bot_id

      conversation.messages.where(message_type: :outgoing, private: false, sender_type: 'AgentBot', sender_id: bot_id)
                  .where(::Message.arel_table[:id].gt(after_id))
                  .any? { |message| message.content_attributes['omni_system_event'].blank? }
    end

    # The conversation a flow handled stays unqueued; if flows are then turned off, its next
    # message must still reach the dispatcher.
    def left_to_flow?(conversation)
      Omni::FlowWorkspace.where(account_id: conversation.account_id).exists? &&
        last_decision(conversation)&.metadata&.dig('decision') == 'flow' &&
        Omni::AiChannelRuntime.available_to_ai?(conversation)
    end

    def asking_key(conversation_id)
      "omni:dispatch:asking:#{conversation_id}"
    end

    def decided?(conversation, message)
      key = Arel::Nodes::InfixOperation.new('->>', Omni::ConversationEvent.arel_table[:metadata],
                                            Arel::Nodes.build_quoted('message_id'))
      events(conversation).where(event_type: 'automation_dispatch').where(key.eq(message.id.to_s)).exists?
    end

    def record!(conversation, message, decision, extra = {})
      label = extra['flows'] == 'unavailable' ? "flows_unavailable, #{decision}" : decision
      Omni::ConversationEvent.record!(
        account: conversation.account, conversation: conversation, event_type: 'automation_dispatch',
        summary: "automation_dispatch: #{label}",
        metadata: { 'message_id' => message.id, 'decision' => decision }.merge(extra).compact
      )
    end

    def last_decision(conversation)
      scope = events(conversation).where(event_type: 'automation_dispatch')
      since = last_resolved_at(conversation)
      scope = scope.where(Omni::ConversationEvent.arel_table[:occurred_at].gt(since)) if since
      scope.reorder(occurred_at: :desc, id: :desc).first
    end

    def last_resolved_at(conversation)
      events(conversation).where(event_type: 'resolved').maximum(:occurred_at)
    end

    def events(conversation)
      Omni::ConversationEvent.for_account(conversation.account_id).where(conversation_id: conversation.id)
    end
  end
end
