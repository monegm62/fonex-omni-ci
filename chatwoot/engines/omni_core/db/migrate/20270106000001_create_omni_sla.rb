# frozen_string_literal: true

# SLA policies. Our own tables: Chatwoot's sla_* columns and tables are not used.
class CreateOmniSla < ActiveRecord::Migration[7.1]
  def change
    add_column 'omni.workspace_settings', :sla_enabled, :boolean, null: false, default: false

    create_table 'omni.sla_policies' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false, limit: 80
      t.integer :position, null: false, default: 0
      t.boolean :business_hours, null: false, default: false
      t.integer :first_response_min
      t.integer :next_response_min
      t.integer :resolution_min
      t.integer :warn_before_min, null: false, default: 15
      t.boolean :notify_warning, null: false, default: true
      t.boolean :notify_breach, null: false, default: true
      t.bigint :inbox_ids, array: true, null: false, default: []
      t.bigint :workgroup_ids, array: true, null: false, default: []
      t.string :priorities, array: true, null: false, default: []
      t.string :contact_tags, array: true, null: false, default: []
      t.timestamps
    end
    add_index 'omni.sla_policies', %i[account_id position], name: 'ix_omni_sla_policies_order'

    create_sla_conversations
    create_sla_targets
  end

  private

  # One row per conversation: the policy fixed on it, and what the screens compare with now.
  def create_sla_conversations
    create_table 'omni.sla_conversations' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :policy_id
      t.jsonb :terms, null: false, default: {}
      t.bigint :workgroup_id
      t.bigint :team_id
      t.integer :priority
      t.integer :cycle, null: false, default: 1
      t.datetime :cycle_started_at, null: false
      t.datetime :resolved_at
      t.string :kind, limit: 20
      t.datetime :due_at
      t.datetime :warn_at
      t.datetime :answer_due_at
      t.boolean :paused, null: false, default: false
      t.timestamps
    end
    add_index 'omni.sla_conversations', :conversation_id, unique: true, name: 'ux_omni_sla_conversations_conv'
    add_index 'omni.sla_conversations', %i[account_id due_at], where: 'due_at IS NOT NULL',
                                                              name: 'ix_omni_sla_conversations_due'
  end

  # One row per target that ran: what the report counts.
  def create_sla_targets
    create_table 'omni.sla_targets' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :policy_id, null: false
      t.string :policy_name, null: false, limit: 80
      t.string :kind, null: false, limit: 20
      t.string :state, null: false, limit: 10, default: 'running'
      t.integer :cycle, null: false, default: 1
      t.bigint :workgroup_id
      t.bigint :user_id
      t.boolean :business_hours, null: false, default: false
      t.integer :target_sec, null: false
      t.integer :remaining_sec, null: false
      t.datetime :started_at, null: false
      t.datetime :resumed_at
      t.datetime :warn_at
      t.datetime :due_at
      t.datetime :warned_at
      t.datetime :breached_at
      t.datetime :completed_at
      t.datetime :settled_at
      t.timestamps
    end
    add_index 'omni.sla_targets', %i[conversation_id state], name: 'ix_omni_sla_targets_conv'
    add_index 'omni.sla_targets', :due_at, where: "state = 'running' AND breached_at IS NULL", name: 'ix_omni_sla_targets_due'
    add_index 'omni.sla_targets', :warn_at, where: "state = 'running' AND breached_at IS NULL AND warned_at IS NULL",
                                            name: 'ix_omni_sla_targets_warn'
    add_index 'omni.sla_targets', %i[account_id settled_at], include: %i[policy_id policy_name workgroup_id user_id breached_at
                                                                         conversation_id],
                                                             where: 'settled_at IS NOT NULL', name: 'ix_omni_sla_targets_report'
  end
end
