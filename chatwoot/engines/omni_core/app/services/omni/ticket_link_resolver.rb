# frozen_string_literal: true

module Omni
  # Validates and resolves workspace-scoped foreign references for Omni::Ticket writes (🔴 2).
  class TicketLinkResolver
    # `contacts` is the part of the workspace's contacts the caller may link (Omni::ContactScope).
    def initialize(account:, contacts:)
      @account = account
      @contacts = contacts
    end

    def resolve_links!(params, conversation)
      inbox_id = resolve_inbox_id!(params[:inbox_id], conversation)
      {
        inbox_id: inbox_id,
        workgroup_id: resolve_workgroup_id!(params[:workgroup_id], conversation),
        assignee_id: resolve_assignee_id!(params[:assignee_id], conversation, inbox_id),
        contact_id: resolve_contact_id!(params[:contact_id], conversation),
        conversation_id: conversation&.id
      }
    end

    def apply_updates!(ticket, params)
      inbox_id = params.key?(:inbox_id) ? resolve_inbox_id!(params[:inbox_id], nil) : ticket.inbox_id
      ticket.inbox_id = inbox_id
      ticket.workgroup_id = resolve_workgroup_id!(params[:workgroup_id], nil) if params.key?(:workgroup_id)
      # The form echoes the current contact back; only a change needs the caller's scope.
      if params.key?(:contact_id) && params[:contact_id].to_s != ticket.contact_id.to_s
        ticket.contact_id = resolve_contact_id!(params[:contact_id], nil)
      end
      return unless params.key?(:assignee_id)

      ticket.assignee_id = params[:assignee_id].blank? ? nil : resolve_assignee_id!(params[:assignee_id], nil, inbox_id)
    end

    def resolve_inbox_id!(raw_id, conversation)
      return conversation&.inbox_id if raw_id.blank?

      @account.inboxes.find_by(id: raw_id.to_i)&.id || raise(Omni::TicketService::ValidationError, 'Inbox not found in this workspace')
    end

    def resolve_contact_id!(raw_id, conversation)
      return conversation&.contact_id if raw_id.blank?

      @contacts.find_by(id: raw_id.to_i)&.id || raise(Omni::TicketService::ValidationError, 'Contact not found in this workspace')
    end

    def resolve_workgroup_id!(raw_id, conversation)
      if raw_id.present?
        wg = Omni::Workgroup.for_account(@account.id).find_by(id: raw_id.to_i)
        raise Omni::TicketService::ValidationError, 'Workgroup not found in this workspace' unless wg

        return wg.id
      end
      return nil unless conversation&.team_id

      Omni::Workgroup.for_account(@account.id).find_by(chatwoot_team_id: conversation.team_id)&.id
    end

    def resolve_assignee_id!(raw_id, conversation, inbox_id)
      return conversation&.assignee_id if raw_id.blank?

      uid = raw_id.to_i
      unless ::AccountUser.exists?(account_id: @account.id, user_id: uid)
        raise Omni::TicketService::ValidationError, 'Assignee does not belong to this workspace'
      end
      if inbox_id.present? && !user_has_inbox_access?(uid, inbox_id)
        raise Omni::TicketService::ValidationError, 'Assignee does not have access to the selected inbox'
      end

      uid
    end

    private

    def user_has_inbox_access?(user_id, inbox_id)
      ::InboxMember.exists?(inbox_id: inbox_id, user_id: user_id) ||
        Omni::WorkspaceMembership.active.exists?(account_id: @account.id, user_id: user_id, role: 'admin') ||
        ::AccountUser.exists?(account_id: @account.id, user_id: user_id, role: :administrator)
    end
  end
end
