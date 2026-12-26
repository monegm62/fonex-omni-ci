# frozen_string_literal: true

module Omni
  # The other screens of a suspended or closed company are shut; those about personal data are not.
  module OpenWhileClosed
    private

    def resolve_active_workspace!
      id = request.headers['X-Omni-Workspace-Id'].to_i
      membership = Omni::WorkspaceMembership.active.includes(:account).find_by(user_id: @current_omni_user.id, account_id: id)
      return super if membership.nil? || membership.account.active?

      @current_workspace = membership.account
      @current_workspace_role = effective_role_in(membership)
    end
  end
end
