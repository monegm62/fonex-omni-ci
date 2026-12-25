# frozen_string_literal: true

module Omni
  # Which conversations of comment channels a user may reach. A comment channel has no member
  # list of its own, so every agent of the workspace reaches it, unless the workgroup limit is
  # on or the user is a Collaborator: then the Unified Inbox's own limits apply
  # (security review 2026-12-25, finding 4).
  module CommentVisibility
    module_function

    def conversations(account:, user:, role:)
      scope = Omni::WorkgroupVisibilityScope.new(account: account, user: user, role: role)
      return ::Conversation.where(account_id: account.id) unless role.to_s == 'collaborator' || scope.restricted?

      Omni::InboxQueryService.new(account: account, user: user, role: role).accessible_relation
    end
  end
end
