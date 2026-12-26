# frozen_string_literal: true

module Omni
  module ConversationRoutingConcern
    extend ActiveSupport::Concern

    # Set by Omni::MessageReopenConcern while a customer message reopens the conversation.
    attr_accessor :omni_reopened_by_message

    included do
      after_commit :omni_route_on_create, on: :create
      after_commit :omni_handle_after_update, on: :update
    end

    private

    def omni_route_on_create
      omni_notify_monitor!('conversation.created')
      Omni::FlowEvents.emit(self, 'conversation_created', event_id: "conversation_created:#{id}")
      return if assignee_id.present? || !open?
      return unless omni_routed_inbox?
      return if omni_automation_claims?

      Omni::RoutingEngine.new(account: account).route_conversation!(self)
    rescue StandardError => e
      log_and_retry_routing_failure('create', e)
    end

    def omni_handle_after_update
      omni_clear_pending_handover_on_reply! if saved_change_to_waiting_since? && waiting_since.nil? && open? && assignee_id.present?

      if saved_change_to_status?
        Omni::FlowEvents.resolved(self) if resolved?
        if resolved? || snoozed?
          complete_active_queue_entries!
        elsif omni_reopened_from_resolved_or_snoozed?
          omni_route_reopened_conversation!
        end
      end

      omni_notify_monitor!('conversation.updated') if omni_monitor_fields_changed?
    end

    def omni_monitor_fields_changed?
      saved_change_to_status? || saved_change_to_assignee_id? || saved_change_to_team_id? ||
        saved_change_to_waiting_since? || saved_change_to_first_reply_created_at?
    end

    # When an assigned agent replies, Chatwoot clears waiting_since -> clear handover_deadline_at
    # so the conversation transitions immediately from Pending to Active in Realtime Monitor (🟠 2).
    def omni_clear_pending_handover_on_reply!
      Omni::QueueEntry.for_account(account_id)
                      .where(conversation_id: id, status: 'assigned', assigned_user_id: assignee_id)
                      .where.not(handover_deadline_at: nil)
                      .update_all(handover_deadline_at: nil, updated_at: Time.current)
    rescue StandardError => e
      Rails.logger.warn("[Omni::ConversationRoutingConcern] Failed clearing handover deadline for #{id}: #{e.message}")
    end

    def omni_reopened_from_resolved_or_snoozed?
      prev_status, next_status = saved_change_to_status
      %w[resolved snoozed].include?(prev_status.to_s) && next_status.to_s == 'open'
    end

    def omni_route_reopened_conversation!
      prev_status = saved_change_to_status.first.to_s
      record_unsnoozed_event! if prev_status == 'snoozed'
      # A resolved conversation keeps its assignee for reports; they may since have lost the right to own it.
      update!(assignee_id: nil) if assignee_id.present? && !Omni::WorkspaceMembership.may_own_conversations?(account_id, assignee_id)
      workgroup = Omni::Csat::AgentRequest.workgroup_of(self)
      return unless workgroup || omni_routed_inbox?

      ready = assignee_id.present? && Omni::AgentState.for_account(account_id).ready.exists?(user_id: assignee_id)
      return if ready && !Omni::Csat::AgentRequest.takes_from_assignee?(self, prev_status)

      update!(assignee_id: nil) if assignee_id.present?
      return if omni_automation_claims?(flows: omni_reopened_by_message)

      Omni::RoutingEngine.new(account: account).route_conversation!(self, workgroup: workgroup)
    rescue StandardError => e
      log_and_retry_routing_failure('reopen', e)
    end

    def record_unsnoozed_event!
      Omni::ConversationEvent.record!(
        account: account, conversation: self,
        event_type: 'unsnoozed', summary: 'Conversation reopened after snooze'
      )
    rescue StandardError => e
      Rails.logger.error("[Omni::ConversationRoutingConcern] Failed recording unsnoozed event for #{id}: #{e.message}")
    end

    # Completes active queue entries + enqueues one drain for the freed assignee, including
    # conversations without a queue entry (manual joins, outbound email/template) (Phase 4 review 🔴 1).
    def complete_active_queue_entries!
      engine = Omni::RoutingEngine.new(account: account)
      if Omni::QueueEntry.for_account(account_id).where(conversation_id: id).active.exists?
        engine.complete_for_conversation!(self)
      else
        engine.enqueue_drain_for_agent(assignee_id || assignee_id_before_last_save)
      end
    rescue StandardError => e
      Rails.logger.error(
        "[Omni::ConversationRoutingConcern] Complete failed for conversation #{id}: #{e.class}: #{e.message}"
      )
    end

    def omni_notify_monitor!(reason)
      Omni::MonitorSnapshotPublisher.notify!(account_id: account_id, reason: reason)
    rescue StandardError => e
      Rails.logger.warn("[Omni::ConversationRoutingConcern] Monitor notify failed for #{id}: #{e.message}")
    end

    # A flow (Phase 8) or the inbox's AI Agent (Phase 7) answers first; the dispatcher or
    # Omni::AiReplyJob queues the conversation for humans later. A lookup failure routes as before.
    def omni_automation_claims?(flows: true)
      (flows && Omni::InboundDispatcher.claims?(self)) || Omni::AiChannelRuntime.claims?(self)
    rescue StandardError => e
      Rails.logger.warn("[Omni::ConversationRoutingConcern] automation claim check failed for #{id}: #{e.message}")
      false
    end

    def omni_routed_inbox?
      Omni::RoutingRule.for_account(account_id).where(inbox_id: inbox_id).enabled_rules.exists?
    end

    def log_and_retry_routing_failure(phase, error)
      Rails.logger.error(
        "[Omni::ConversationRoutingConcern] Route failed on #{phase} for conversation #{id}: " \
        "#{error.class}: #{error.message}"
      )
      Omni::ConversationRouteRetryJob.perform_later(account_id, id)
    end
  end
end
