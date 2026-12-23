# frozen_string_literal: true

module Omni
  # Which contacts a member may read: all of the workspace's, except that a
  # Collaborator reads only those of conversations and tickets in their scope.
  class ContactScope
    def initialize(account:, user:, role:)
      @account = account
      @user = user
      @role = role.to_s
    end

    def apply(relation)
      return relation unless @role == 'collaborator'

      context = { account: @account, user: @user, role: @role }
      conversation_contact_ids = Omni::InboxQueryService.new(**context).accessible_relation.select(:contact_id)
      ticket_contact_ids = Omni::TicketQueryService.new(**context).visible_relation.where.not(contact_id: nil).select(:contact_id)
      relation.where(id: conversation_contact_ids).or(relation.where(id: ticket_contact_ids))
    end
  end
end
