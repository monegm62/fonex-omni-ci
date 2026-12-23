# frozen_string_literal: true

module Omni
  # SYSTEM_EVENT of design 8.3. Called from where each thing already happens; only queues a job,
  # only for a workspace with an active flow, and never breaks the caller.
  module FlowEvents
    module_function

    # Every resolve passes here (dashboard, widget, public API, automations, auto-resolve). The
    # `resolved` event is what gives the next session back to the flows (Omni::ConversationOwner);
    # it is written here only when the caller has not written its own. Active-flow workspaces only.
    def resolved(conversation)
      return unless Omni::FlowWorkspace.active?(conversation.account_id)

      record_resolved(conversation)
      emit(conversation, 'conversation_resolved')
    end

    def record_resolved(conversation)
      occurred = Omni::ConversationEvent.arel_table[:occurred_at]
      return if Omni::ConversationEvent.for_account(conversation.account_id)
                                       .where(conversation_id: conversation.id, event_type: 'resolved')
                                       .where(occurred.gteq(conversation.status_changed_at)).exists?

      Omni::ConversationEvent.record!(account: conversation.account, conversation: conversation, event_type: 'resolved',
                                      summary: 'Conversation resolved')
    rescue StandardError => e
      Rails.logger.error("[Omni::FlowEvents] resolve not recorded for #{conversation.id}: #{e.class}")
    end

    # Once a day per conversation, for a customer who writes outside working hours.
    def out_of_hours(conversation, now: Time.current)
      workgroup = if conversation.team_id.present?
                    Omni::Workgroup.for_account(conversation.account_id).find_by(chatwoot_team_id: conversation.team_id)
                  end
      workgroup ||= Omni::RoutingRule.for_account(conversation.account_id).where(inbox_id: conversation.inbox_id)
                                     .enabled_rules.includes(:workgroup).first&.workgroup
      return if Omni::WorkingHours.open_at?(now, account: conversation.account, inbox: conversation.inbox, workgroup: workgroup)

      emit(conversation, 'out_of_working_hours', event_id: "out_of_working_hours:#{conversation.id}:#{now.to_date.iso8601}")
    end

    def emit(conversation, event, event_id: nil)
      return unless Omni::FlowWorkspace.active?(conversation.account_id)
      return unless Omni::InboundDispatcher.channel_config(conversation.inbox_id)

      event_id ||= "#{event}:#{conversation.id}:#{conversation.updated_at.to_f}"
      Omni::FlowEventJob.perform_later(
        conversation.account_id,
        { 'event_id' => event_id, 'event' => event, 'occurred_at' => Time.now.utc.iso8601(3), 'conversation_id' => conversation.id,
          'contact_id' => conversation.contact_id, 'inbox_id' => conversation.inbox_id, 'data' => {} }
      )
    rescue StandardError => e
      Rails.logger.error("[Omni::FlowEvents] #{event} not queued for conversation #{conversation.id}: #{e.class}")
    end
  end
end
