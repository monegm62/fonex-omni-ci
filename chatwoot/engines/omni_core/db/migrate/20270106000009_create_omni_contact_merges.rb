# frozen_string_literal: true

# Merging two contacts of one person: the workspace switch (Off), the record of each merge and the
# pairs a person said are not the same. Both tables go with the surviving contact (privacy).
class CreateOmniContactMerges < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :contact_merge_enabled, :boolean, null: false, default: false

    create_table 'omni.contact_merges' do |t|
      t.bigint :account_id, null: false
      t.bigint :removed_contact_id, null: false
      t.bigint :surviving_contact_id, null: false
      t.bigint :user_id
      t.jsonb :snapshot, null: false, default: {}
      t.jsonb :moved, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_index 'omni.contact_merges', %i[account_id removed_contact_id], unique: true, name: 'idx_omni_contact_merges_removed'
    add_index 'omni.contact_merges', :surviving_contact_id, name: 'idx_omni_contact_merges_survivor'
    add_foreign_key 'omni.contact_merges', 'public.contacts', column: :surviving_contact_id, on_delete: :cascade
    add_foreign_key 'omni.contact_merges', 'public.users', column: :user_id, on_delete: :nullify

    create_table 'omni.contact_duplicate_rejections' do |t|
      t.bigint :account_id, null: false
      t.bigint :first_contact_id, null: false
      t.bigint :second_contact_id, null: false
      t.datetime :created_at, null: false
    end
    add_index 'omni.contact_duplicate_rejections', %i[first_contact_id second_contact_id],
              unique: true, name: 'idx_omni_contact_rejections_pair'
    add_index 'omni.contact_duplicate_rejections', :second_contact_id, name: 'idx_omni_contact_rejections_second'
    %i[first_contact_id second_contact_id].each do |column|
      add_foreign_key 'omni.contact_duplicate_rejections', 'public.contacts', column: column, on_delete: :cascade
    end
  end

  def down
    drop_table 'omni.contact_duplicate_rejections', if_exists: true
    drop_table 'omni.contact_merges', if_exists: true
    remove_column 'omni.workspace_settings', :contact_merge_enabled, if_exists: true
  end
end
