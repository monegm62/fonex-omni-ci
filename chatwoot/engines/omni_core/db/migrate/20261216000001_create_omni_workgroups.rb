# frozen_string_literal: true

class CreateOmniWorkgroups < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.workgroups' do |t|
      t.bigint :account_id, null: false
      t.bigint :chatwoot_team_id
      t.string :name, null: false
      t.text :description
      t.integer :priority, null: false, default: 5
      t.boolean :allow_agent_readiness, null: false, default: false
      t.string :routing_strategy, null: false, default: 'least_busy'
      t.integer :max_concurrent_conversations, null: false, default: 5
      t.integer :handover_timeout_sec, null: false, default: 60
      t.timestamps
    end

    add_index 'omni.workgroups', :account_id, name: 'idx_omni_workgroups_account_id'
    add_index 'omni.workgroups', :chatwoot_team_id, unique: true, name: 'idx_omni_workgroups_chatwoot_team_id'
    add_index 'omni.workgroups', %i[account_id priority], name: 'idx_omni_workgroups_account_priority'
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_workgroups_account_lower_name
      ON omni.workgroups (account_id, LOWER(name));
    SQL

    add_foreign_key 'omni.workgroups', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.workgroups', 'public.teams', column: :chatwoot_team_id, on_delete: :nullify

    create_table 'omni.workgroup_members' do |t|
      t.bigint :workgroup_id, null: false
      t.bigint :user_id, null: false
      t.jsonb :skills, null: false, default: []
      t.integer :max_concurrent_conversations
      t.boolean :agent_ready, null: false, default: true
      t.datetime :last_assigned_at
      t.timestamps
    end

    add_index 'omni.workgroup_members', %i[workgroup_id user_id], unique: true,
                                                                  name: 'idx_omni_wg_members_wg_user'
    add_index 'omni.workgroup_members', :user_id, name: 'idx_omni_wg_members_user_id'

    add_foreign_key 'omni.workgroup_members', 'omni.workgroups', column: :workgroup_id, on_delete: :cascade
    add_foreign_key 'omni.workgroup_members', 'public.users', column: :user_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.workgroup_members', if_exists: true
    drop_table 'omni.workgroups', if_exists: true
  end
end
