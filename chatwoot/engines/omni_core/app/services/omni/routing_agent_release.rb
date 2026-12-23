# frozen_string_literal: true

module Omni
  # Field feedback A4/A7 (docs/reference-screens/next-phases/field-feedback.md):
  # when an agent goes Offline or is marked Disconnected, the open
  # conversations assigned to that agent go back to their queue instead of
  # waiting on someone who is no longer there. Conversations of an inbox
  # with no routing rule are left alone: nothing would pick them up.
  module RoutingAgentRelease
    # The agent's open conversations that a release gives back: the ones with
    # an active queue entry or an inbox routing rule.
    def releasable_conversations_for(user)
      ::Conversation.where(account_id: @account.id, assignee_id: user.id, status: :open).order(:id)
                    .select { |conversation| release_entry_for(conversation) || matching_rule_for(conversation) }
    end

    # Returns the number of conversations released.
    def release_agent_conversations!(user, reason:)
      releasable_conversations_for(user).count { |conversation| release_conversation!(conversation, user, reason) }
    end

    # The same release split in two for a caller that holds its own
    # transaction (Omni::MemberRemoval): this half unassigns and closes the
    # queue entries and commits with the caller (an error rolls the caller
    # back), and returns what #route_released! routes after the commit.
    def unassign_releasable_conversations!(user, reason:)
      releasable_conversations_for(user).filter_map do |conversation|
        released, entry = unassign_for_release!(conversation, user, reason)
        [conversation, entry] if released
      end
    end

    # Runs after the caller's commit; one failed routing never stops the rest.
    def route_released!(released)
      released.each do |conversation, entry|
        route_after_release!(conversation, entry)
      rescue StandardError => e
        Rails.logger.error("[Omni::RoutingAgentRelease] Failed routing released conversation #{conversation.id}: #{e.class}: #{e.message}")
      end
    end

    private

    def release_entry_for(conversation)
      Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active.first
    end

    # The unassign, the event and the closing of the current queue entry commit
    # together under a row lock, and only when the conversation is still open
    # and still assigned to this agent (someone may have taken it meanwhile).
    # The old entry is closed as completed, so it keeps its first enqueue and
    # assign times, and the conversation is queued again with a NEW entry: the
    # wait time of the second turn starts at the release, not at the first
    # enqueue (same as a workgroup transfer, InboxTransferService). The next
    # agent is picked after the commit.
    def release_conversation!(conversation, user, reason)
      released, entry = unassign_for_release!(conversation, user, reason)
      return false unless released

      route_after_release!(conversation, entry)
      true
    rescue StandardError => e
      Rails.logger.error("[Omni::RoutingAgentRelease] Failed releasing conversation #{conversation.id}: #{e.class}: #{e.message}")
      false
    end

    # Returns [released, closed queue entry or nil].
    def unassign_for_release!(conversation, user, reason)
      entry = nil
      released = conversation.with_lock do
        next false unless conversation.open? && conversation.assignee_id == user.id

        entry = release_entry_for(conversation)
        entry&.update!(status: 'completed', completed_at: Time.current, handover_deadline_at: nil)
        conversation.update!(assignee_id: nil)
        record_released_event!(conversation, user, reason)
        true
      end
      [released, entry]
    end

    def route_after_release!(conversation, entry)
      broadcast_queue_event('queue.completed', entry) if entry
      route_conversation!(conversation, workgroup: entry&.workgroup, priority_override: entry&.priority,
                                        required_skills: entry&.required_skills)
    end

    def record_released_event!(conversation, user, reason)
      Omni::ConversationEvent.record!(
        account: @account, conversation: conversation, actor: user, event_type: 'released',
        summary: "Released to the queue: #{user.name} went #{reason}",
        metadata: { user_id: user.id, reason: reason }
      )
    end
  end
end
