# frozen_string_literal: true

module Omni
  # Enforces strict server-side ownership (🔴 1) and join access boundaries (🟠 2)
  # for Unified Inbox conversation lifecycle mutations.
  class InboxActionService
    class ForbiddenError < StandardError; end
    class ValidationError < StandardError; end

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def join!(conversation)
      require_inbox_reply!
      event = nil
      # The lock reads the row again: of two people who join together, the second sees the first.
      conversation.with_lock do
        prev_assignee_id = conversation.assignee_id
        if prev_assignee_id.present? && prev_assignee_id != @user.id && !Omni::Rbac.at_least?(@role, 'supervisor')
          raise ForbiddenError, 'Only supervisors can take over a conversation assigned to another agent'
        end

        updates = { assignee_id: @user.id, assignee_agent_bot_id: nil, ai_assignee_type: nil }
        updates[:status] = :open if conversation.pending?
        conversation.update!(updates)
        sync_queue_entry_assignee!(conversation, @user.id)
        event = record_event!(
          conversation, 'manual_joined', "#{@user.name} joined the conversation",
          { previous_assignee_id: prev_assignee_id, new_assignee_id: @user.id }
        )
        record_audit!('inbox.conversation_joined', conversation, { previous_assignee_id: prev_assignee_id })
      end
      [conversation.reload, event]
    end

    def transfer!(conversation, target_type:, target_id:, note: nil, supervisor_override: false)
      require_inbox_reply!
      authorize_mutation!(conversation, supervisor_override: supervisor_override)
      audit_action = supervisor_override ? 'monitor.interaction_transferred' : 'inbox.conversation_transferred'
      Omni::InboxTransferService.new(account: @account, user: @user, request: @request)
                                .transfer!(conversation, target_type: target_type, target_id: target_id,
                                                         note: note, audit_action: audit_action)
    end

    def snooze!(conversation, snoozed_until:)
      require_inbox_reply!
      require_assignee!(conversation)
      parsed = parse_future_time!(snoozed_until)
      conversation.update!(status: :snoozed, snoozed_until: parsed)
      event = record_event!(conversation, 'snoozed', "#{@user.name} snoozed until #{parsed.iso8601}",
                            { snoozed_until: parsed.iso8601 })
      record_audit!('inbox.conversation_snoozed', conversation, { snoozed_until: parsed.iso8601 })
      [conversation.reload, event]
    end

    def unsnooze!(conversation)
      require_inbox_reply!
      require_assignee!(conversation)
      conversation.update!(status: :open, snoozed_until: nil)
      [conversation.reload]
    end

    def resolve!(conversation, ticket_params: nil, supervisor_override: false)
      require_inbox_reply!
      authorize_mutation!(conversation, supervisor_override: supervisor_override)
      summary = supervisor_override ? "Resolved by supervisor #{@user.name}" : "#{@user.name} resolved the conversation"
      audit_action = supervisor_override ? 'monitor.interaction_resolved' : 'inbox.conversation_resolved'

      ticket = nil
      ActiveRecord::Base.transaction do
        ticket = create_ticket_if_requested!(conversation, ticket_params)
        conversation.resolved!
        record_event!(conversation, 'resolved', summary, { ticket_id: ticket&.id, supervisor_override: supervisor_override })
        record_audit!(audit_action, conversation, { ticket_id: ticket&.id })
      end
      Omni::CsatSurveyJob.perform_later(conversation.id, @user.id) if Omni::Csat.enabled?(@account.id)
      [conversation.reload, ticket]
    end

    def reopen!(conversation)
      require_inbox_reply!
      require_assignee!(conversation)
      conversation.open!
      record_event!(conversation, 'reopened', "#{@user.name} reopened the conversation")
      conversation.reload
    end

    def update_labels!(conversation, slugs:)
      require_inbox_reply!
      # A key of the public API has its own permission for labels and is never an assignee.
      require_assignee!(conversation) unless @user.is_a?(Omni::ApiActor)
      valid_slugs = Omni::ConversationLabel.for_account(@account.id).where(slug: Array(slugs).map(&:to_s)).pluck(:slug)
      prev = conversation.cached_label_list_array
      conversation.update_labels(valid_slugs)
      log_label_diffs!(conversation, prev, valid_slugs)
      conversation.reload
    end

    def update_priority!(conversation, priority:)
      require_inbox_reply!
      require_assignee!(conversation)
      raise ValidationError, 'priority is not valid' unless ::Conversation.priorities.key?(priority.to_s)

      previous = conversation.priority
      conversation.update!(priority: priority)
      record_event!(conversation, 'priority_changed', "#{@user.name} set priority to #{priority}", { priority: priority })
      record_audit!('inbox.conversation_priority_changed', conversation, { priority: priority, previous_priority: previous })
      conversation.reload
    end

    def mark_read!(conversation)
      require_inbox_reply!
      require_assignee!(conversation)
      now = Time.current
      unread = conversation.unread_messages.where(account_id: conversation.account_id).incoming.exists?
      conversation.update!(agent_last_seen_at: now)
      Omni::LiveInbox.tell!(conversation) if unread
      now
    end

    def update_contact!(conversation, attrs:)
      require_inbox_reply!
      require_assignee!(conversation)
      contact = conversation.contact
      Omni::ContactService.new(account: @account, user: @user, role: @role, request: @request).update!(contact, attrs)
      record_audit!('inbox.contact_updated', contact, { conversation_id: conversation.id })
      contact.reload
    rescue Omni::ContactService::ValidationError => e
      raise ValidationError, e.message
    end

    private

    def require_inbox_reply!
      return if Omni::Rbac.can?(@role, :inbox_reply)

      raise ForbiddenError, 'Collaborators cannot modify or reply to conversations'
    end

    def authorize_mutation!(conversation, supervisor_override: false)
      return require_assignee!(conversation) unless supervisor_override
      return if Omni::Rbac.at_least?(@role, 'supervisor')

      raise ForbiddenError, 'Supervisor role required for monitor override actions'
    end

    def require_assignee!(conversation)
      return if conversation.assignee_id == @user.id

      raise ForbiddenError, 'Only the assigned agent can perform this action; join the conversation first'
    end

    def create_ticket_if_requested!(conversation, ticket_params)
      return nil if ticket_params.blank?

      Omni::TicketService.new(account: @account, user: @user, role: @role, request: @request)
                         .create!(ticket_params.merge(conversation_id: conversation.id))
    end

    def sync_queue_entry_assignee!(conversation, user_id)
      entry = Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active.first
      entry&.update!(status: 'assigned', assigned_user_id: user_id, assigned_at: Time.current, handover_deadline_at: nil)
    end

    def parse_future_time!(raw)
      parsed = Time.zone.parse(raw.to_s)
      raise ValidationError, 'snoozed_until must be a valid future timestamp' unless parsed && parsed > Time.current

      parsed
    end

    def log_label_diffs!(conversation, prev, curr)
      (curr - prev).each { |s| record_event!(conversation, 'label_added', "#{@user.name} added label #{s}", { label_slug: s }) }
      (prev - curr).each { |s| record_event!(conversation, 'label_removed', "#{@user.name} removed label #{s}", { label_slug: s }) }
    end

    def record_event!(conversation, event_type, summary, metadata = {})
      Omni::ConversationEvent.record!(
        account: @account, conversation: conversation, actor: @user,
        event_type: event_type, summary: summary, metadata: metadata
      )
    end

    def record_audit!(action, target, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: target.class.name, target_id: target.id, metadata: metadata, request: @request
      )
    end
  end
end
