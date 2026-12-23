# frozen_string_literal: true

# Phase 8 S5. flow_workspaces: what omni-flows told omni-core about a workspace (does it have an
# active flow, its Handover Timeout) and the bot its flows post as, so a workspace without flows
# never costs a call. flow_requests: batch_id / action_id already done, purged after a week.
class CreateOmniFlowTables < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.flow_workspaces' do |t|
      t.bigint :account_id, null: false
      t.boolean :active, null: false, default: false
      t.integer :handover_timeout_sec, null: false, default: 0
      t.bigint :agent_bot_id
      t.timestamps
    end
    add_index 'omni.flow_workspaces', :account_id, unique: true, name: 'idx_omni_flow_workspaces_account'
    add_foreign_key 'omni.flow_workspaces', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.flow_workspaces', 'public.agent_bots', column: :agent_bot_id, on_delete: :nullify

    create_table 'omni.flow_requests' do |t|
      t.bigint :account_id, null: false
      t.string :kind, null: false
      t.string :key, null: false
      t.jsonb :response, null: false, default: {}
      t.datetime :created_at, null: false
    end
    add_index 'omni.flow_requests', %i[account_id kind key], unique: true, name: 'idx_omni_flow_requests_key'
    add_index 'omni.flow_requests', :created_at, name: 'idx_omni_flow_requests_created'
    add_foreign_key 'omni.flow_requests', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.flow_requests', if_exists: true
    drop_table 'omni.flow_workspaces', if_exists: true
  end
end
