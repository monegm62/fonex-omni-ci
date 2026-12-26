# frozen_string_literal: true

module Omni
  # Handles agent & workgroup transfers for Unified Inbox and Realtime Monitor (🟡 8)
  # while enforcing existing inbox access boundaries (🟠 2) without creating InboxMember rows,
  # and arming handover_deadline_at + assigned_at on agent transfers (Phase 4 🟠 2).
  class InboxTransferService
    DEFAULT_HANDOVER_SEC = 60

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def transfer!(conversation, target_type:, target_id:, note: nil, audit_action: 'inbox.conversation_transferred')
      case target_type.to_s
      when 'agent' then transfer_to_agent!(conversation, target_id.to_i, note, audit_action)
      when 'workgroup' then transfer_to_workgroup!(conversation, target_id.to_i, note, audit_action)
      else raise Omni::InboxActionService::ValidationError, 'target_type must be agent or workgroup'
      end
    end

    # Why this person cannot receive the conversation, or nil.
    def agent_refusal(conversation, target)
      return 'Collaborators cannot be assigned conversations' if target && Omni::WorkspaceMembership.collaborator?(@account.id, target.id)

      'Target agent does not have access to this inbox' unless target && with_inbox_access(conversation.inbox_id).exists?(id: target.id)
    end

    # Everybody #agent_refusal accepts, by name.
    def receivers(conversation)
      with_inbox_access(conversation.inbox_id)
        .where(id: Omni::WorkspaceMembership.active.where(account_id: @account.id).select(:user_id))
        .where.not(id: Omni::WorkspaceMembership.collaborator_users(@account.id).select(:id))
        .order(:name, :id)
    end

    private

    def transfer_to_agent!(conversation, target_user_id, note, audit_action)
      target = ::User.find_by(id: target_user_id)
      refusal = agent_refusal(conversation, target)
      raise Omni::InboxActionService::ValidationError, refusal if refusal

      previous_assignee = conversation.assignee
      now = Time.current
      result = ActiveRecord::Base.transaction do
        conversation.update!(assignee_id: target.id)
        sync_queue_entry_for_agent_transfer!(conversation, target.id, now)
        add_transfer_note!(conversation, note) if note.present?
        event = record_event!(conversation, 'transferred_agent', "#{@user.name} transferred to #{target.name}",
                              { from_user_id: @user.id, to_user_id: target.id, note: note })
        record_audit!(audit_action, conversation, { target_type: 'agent', target_id: target.id })
        [conversation.reload, event]
      end
      drain_previous_assignee!(previous_assignee) if previous_assignee && previous_assignee.id != target.id
      Omni::Sla.sync(conversation, rematch: true)
      Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'conversation.transferred_agent')
      result
    end

    def transfer_to_workgroup!(conversation, workgroup_id, note, audit_action)
      workgroup = Omni::Workgroup.for_account(@account.id).find_by(id: workgroup_id)
      raise Omni::InboxActionService::ValidationError, 'Target workgroup not found' unless workgroup

      previous_assignee = conversation.assignee
      result = ActiveRecord::Base.transaction do
        Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active
                        .find_each { |e| e.update!(status: 'completed', completed_at: Time.current, handover_deadline_at: nil) }
        conversation.update!(assignee_id: nil, team_id: workgroup.chatwoot_team_id)
        add_transfer_note!(conversation, note) if note.present?
        Omni::RoutingEngine.new(account: @account).route_conversation!(conversation, workgroup: workgroup)
        event = record_event!(conversation, 'transferred_workgroup', "#{@user.name} transferred to #{workgroup.name}",
                              { from_user_id: @user.id, to_workgroup_id: workgroup.id, note: note })
        record_audit!(audit_action, conversation, { target_type: 'workgroup', target_id: workgroup.id })
        [conversation.reload, event]
      end
      drain_previous_assignee!(previous_assignee)
      Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'conversation.transferred_workgroup',
                                             workgroup_ids: [workgroup.id])
      result
    end

    def drain_previous_assignee!(previous_assignee)
      return unless previous_assignee

      Omni::RoutingEngine.new(account: @account).drain_for_agent!(previous_assignee)
    end

    def with_inbox_access(inbox_id)
      account_users = ::AccountUser.where(account_id: @account.id)
      admins = Omni::WorkspaceMembership.active.where(account_id: @account.id, role: 'admin')
      ::User.where(id: account_users.select(:user_id)).and(
        ::User.where(id: ::InboxMember.where(inbox_id: inbox_id).select(:user_id))
              .or(::User.where(id: admins.select(:user_id)))
              .or(::User.where(id: account_users.where(role: :administrator).select(:user_id)))
      )
    end

    # Sets assigned_at = now and handover_deadline_at = now + timeout so transferred chats show
    # as Pending for the receiving agent with handle time ~= 0 until they reply (Phase 4 🟠 2).
    def sync_queue_entry_for_agent_transfer!(conversation, user_id, now)
      entry = Omni::QueueEntry.for_account(@account.id).where(conversation_id: conversation.id).active.first
      wg = entry&.workgroup || resolve_workgroup_for_transfer(conversation)
      deadline = now + effective_handover_timeout_sec(wg).seconds

      if entry
        entry.update!(status: 'assigned', assigned_user_id: user_id, assigned_at: now, handover_deadline_at: deadline)
      elsif wg
        Omni::QueueEntry.create!(
          account: @account, conversation: conversation, workgroup: wg,
          status: 'assigned', priority: wg.priority, assigned_user_id: user_id,
          enqueued_at: now, assigned_at: now, handover_deadline_at: deadline,
          operational_at_enqueue: Omni::WorkingHours.state_at(now, account: @account, inbox: conversation.inbox, workgroup: wg)
        )
      end
    end

    def resolve_workgroup_for_transfer(conversation)
      if conversation.team_id.present?
        wg = Omni::Workgroup.for_account(@account.id).find_by(chatwoot_team_id: conversation.team_id)
        return wg if wg
      end

      Omni::RoutingRule.for_account(@account.id).where(inbox_id: conversation.inbox_id)
                       .enabled_rules.includes(:workgroup).first&.workgroup
    end

    def effective_handover_timeout_sec(workgroup)
      wg_sec = workgroup&.handover_timeout_sec.to_i
      return wg_sec if wg_sec.positive?

      ws_sec = Omni::WorkspaceSetting.find_by(account_id: @account.id)&.default_handover_timeout_sec.to_i
      ws_sec.positive? ? ws_sec : DEFAULT_HANDOVER_SEC
    end

    def add_transfer_note!(conversation, note)
      conversation.messages.create!(
        account: @account, inbox: conversation.inbox, sender: @user,
        message_type: :outgoing, private: true, content: note.to_s.strip,
        content_attributes: { 'omni_kind' => 'note' }
      )
    end

    def record_event!(conversation, event_type, summary, metadata)
      Omni::ConversationEvent.record!(
        account: @account, conversation: conversation, actor: @user,
        event_type: event_type, summary: summary, metadata: metadata
      )
    end

    def record_audit!(action, conversation, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Conversation', target_id: conversation.id, metadata: metadata, request: @request
      )
    end
  end
end
