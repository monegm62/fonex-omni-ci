# frozen_string_literal: true

module Omni
  module RoutingEventRecorder
    private

    def record_routed_event!(conversation, workgroup, entry, priority)
      Omni::ConversationEvent.record!(
        account: @account,
        conversation: conversation,
        event_type: 'routed',
        summary: "Routed to #{workgroup.name}",
        metadata: { workgroup_id: workgroup.id, queue_entry_id: entry.id, priority: priority },
        occurred_at: entry.enqueued_at
      )
    end

    def record_assigned_event!(conversation, member, entry, occurred_at)
      Omni::ConversationEvent.record!(
        account: @account,
        conversation: conversation,
        actor: member.user,
        event_type: 'assigned',
        summary: "Assigned to #{member.user.name}",
        metadata: { user_id: member.user_id, workgroup_id: entry.workgroup_id, queue_entry_id: entry.id },
        occurred_at: occurred_at
      )
    end

    def record_handover_timeout_event!(conversation, missed_user, missed_user_id, entry)
      Omni::ConversationEvent.record!(
        account: @account,
        conversation: conversation,
        actor: missed_user,
        event_type: 'handover_timeout',
        summary: "Handover timeout for #{missed_user&.name || 'agent'}",
        metadata: {
          missed_user_id: missed_user_id,
          workgroup_id: entry.workgroup_id,
          queue_entry_id: entry.id,
          handover_count: entry.handover_count
        }
      )
    end

    def broadcast_queue_event(event, entry)
      Omni::MonitorBroadcaster.broadcast(
        account_id: @account.id,
        event: event,
        payload: entry.slice(:conversation_id, :workgroup_id, :status, :priority, :assigned_user_id, :handover_count)
                      .merge('queue_entry_id' => entry.id)
      )
    end

    def finalize_queue_entry!(entry, now)
      if entry.assigned_at.nil?
        entry.update!(status: 'abandoned', abandoned_at: now, handover_deadline_at: nil)
        broadcast_queue_event('queue.abandoned', entry)
      else
        entry.update!(status: 'completed', completed_at: now, handover_deadline_at: nil)
        broadcast_queue_event('queue.completed', entry)
      end
    end
  end
end
