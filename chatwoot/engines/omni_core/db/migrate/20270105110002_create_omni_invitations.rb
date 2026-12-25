# frozen_string_literal: true

# An offer to join one workspace in one role. It gives nothing until the person accepts.
class CreateOmniInvitations < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.invitations' do |t|
      t.bigint :account_id, null: false
      t.string :email, null: false
      t.string :full_name, null: false
      t.string :role, null: false
      t.string :state, null: false, default: 'pending'
      t.string :token_digest, null: false
      t.string :delivery, null: false
      t.datetime :expires_at, null: false
      t.datetime :last_sent_at, null: false
      t.bigint :inviter_user_id
      t.string :keycloak_user_id
      t.bigint :claimed_user_id
      t.bigint :accepted_user_id
      t.datetime :decided_at
      t.timestamps
    end

    add_check_constraint 'omni.invitations', "role IN ('admin', 'supervisor', 'agent', 'collaborator')", name: 'chk_omni_invitations_role'
    add_check_constraint 'omni.invitations', "state IN ('pending', 'accepted', 'rejected')", name: 'chk_omni_invitations_state'
    add_check_constraint 'omni.invitations', "delivery IN ('email', 'link')", name: 'chk_omni_invitations_delivery'

    add_index 'omni.invitations', :token_digest, unique: true, name: 'idx_omni_invitations_token'
    add_index 'omni.invitations', %i[account_id email], unique: true, where: "state = 'pending'", name: 'idx_omni_invitations_pending'
    add_index 'omni.invitations', %i[account_id created_at], name: 'idx_omni_invitations_account_created'
    add_index 'omni.invitations', :email, name: 'idx_omni_invitations_email'
    add_index 'omni.invitations', :claimed_user_id, name: 'idx_omni_invitations_claimed'
    add_index 'omni.invitations', :keycloak_user_id, name: 'idx_omni_invitations_keycloak'

    add_foreign_key 'omni.invitations', 'public.accounts', column: :account_id, on_delete: :cascade
    %i[inviter_user_id claimed_user_id accepted_user_id].each do |column|
      add_foreign_key 'omni.invitations', 'public.users', column: column, on_delete: :nullify
    end
  end

  def down
    drop_table 'omni.invitations'
  end
end
