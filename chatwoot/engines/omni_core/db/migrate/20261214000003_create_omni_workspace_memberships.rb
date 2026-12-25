# frozen_string_literal: true

class CreateOmniWorkspaceMemberships < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.workspace_memberships' do |t|
      t.bigint :account_id, null: false
      t.bigint :user_id, null: false
      t.string :role, null: false, default: 'agent'
      t.timestamps
    end

    add_index 'omni.workspace_memberships', [:account_id, :user_id], unique: true, name: 'idx_omni_ws_memberships_account_user'
    add_index 'omni.workspace_memberships', :user_id, name: 'idx_omni_ws_memberships_user_id'
    add_foreign_key 'omni.workspace_memberships', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.workspace_memberships', 'public.users', column: :user_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.workspace_memberships', if_exists: true
  end
end
