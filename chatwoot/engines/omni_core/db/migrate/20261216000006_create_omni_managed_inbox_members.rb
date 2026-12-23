# frozen_string_literal: true

class CreateOmniManagedInboxMembers < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.managed_inbox_members' do |t|
      t.bigint :account_id, null: false
      t.bigint :inbox_id, null: false
      t.bigint :user_id, null: false
      t.timestamps
    end

    add_index 'omni.managed_inbox_members', %i[inbox_id user_id],
              unique: true, name: 'idx_omni_managed_inbox_members_inbox_user'
    add_index 'omni.managed_inbox_members', %i[account_id user_id],
              name: 'idx_omni_managed_inbox_members_acc_user'

    add_foreign_key 'omni.managed_inbox_members', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.managed_inbox_members', 'public.inboxes', column: :inbox_id, on_delete: :cascade
    add_foreign_key 'omni.managed_inbox_members', 'public.users', column: :user_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.managed_inbox_members', if_exists: true
  end
end
