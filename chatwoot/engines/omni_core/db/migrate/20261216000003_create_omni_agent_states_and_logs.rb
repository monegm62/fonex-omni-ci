# frozen_string_literal: true

class CreateOmniAgentStatesAndLogs < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.agent_states' do |t|
      t.bigint :account_id, null: false
      t.bigint :user_id, null: false
      t.string :state, null: false, default: 'offline'
      t.bigint :not_ready_reason_id
      t.datetime :since, null: false
      t.datetime :last_heartbeat_at
      t.datetime :disconnected_at
      t.timestamps
    end

    add_index 'omni.agent_states', %i[account_id user_id], unique: true, name: 'idx_omni_agent_states_acc_user'
    add_index 'omni.agent_states', %i[account_id state last_heartbeat_at],
              name: 'idx_omni_agent_states_sweep'

    add_foreign_key 'omni.agent_states', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.agent_states', 'public.users', column: :user_id, on_delete: :cascade
    add_foreign_key 'omni.agent_states', 'omni.not_ready_reasons', column: :not_ready_reason_id, on_delete: :nullify

    create_table 'omni.agent_state_logs' do |t|
      t.bigint :account_id, null: false
      t.bigint :user_id, null: false
      t.string :previous_state
      t.string :state, null: false
      t.bigint :not_ready_reason_id
      t.string :reason_name_snapshot
      t.string :source, null: false, default: 'user'
      t.bigint :changed_by_user_id
      t.datetime :started_at, null: false
      t.datetime :ended_at
      t.integer :duration_sec
      t.timestamps
    end

    add_index 'omni.agent_state_logs', %i[account_id user_id started_at], name: 'idx_omni_agent_state_logs_user_time'
    add_index 'omni.agent_state_logs', %i[account_id started_at], name: 'idx_omni_agent_state_logs_acc_time'

    add_foreign_key 'omni.agent_state_logs', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.agent_state_logs', 'public.users', column: :user_id, on_delete: :cascade
    add_foreign_key 'omni.agent_state_logs', 'omni.not_ready_reasons', column: :not_ready_reason_id, on_delete: :nullify
    add_foreign_key 'omni.agent_state_logs', 'public.users', column: :changed_by_user_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.agent_state_logs', if_exists: true
    drop_table 'omni.agent_states', if_exists: true
  end
end
