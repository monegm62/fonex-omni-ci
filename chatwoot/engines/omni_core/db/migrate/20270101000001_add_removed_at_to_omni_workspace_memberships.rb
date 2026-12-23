# frozen_string_literal: true

# Phase 11 slice S1: removing a member marks the membership removed instead of
# deleting it, so IdentityMapper can never re-add a removed member at sign-in
# (including through the default-workspace fallback). Re-inviting clears the mark.
class AddRemovedAtToOmniWorkspaceMemberships < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_memberships', :removed_at, :datetime
    add_column 'omni.workspace_memberships', :removed_by_id, :bigint
    add_index 'omni.workspace_memberships', %i[account_id removed_at], name: 'idx_omni_ws_memberships_account_removed'
  end

  def down
    remove_index 'omni.workspace_memberships', name: 'idx_omni_ws_memberships_account_removed', if_exists: true
    remove_column 'omni.workspace_memberships', :removed_by_id, if_exists: true
    remove_column 'omni.workspace_memberships', :removed_at, if_exists: true
  end
end
