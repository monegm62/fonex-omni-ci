# frozen_string_literal: true

class CreateOmniRoutingRulesAndQueueEntries < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.routing_rules' do |t|
      t.bigint :account_id, null: false
      t.bigint :inbox_id, null: false
      t.bigint :workgroup_id, null: false
      t.string :name, null: false
      t.jsonb :conditions, null: false, default: {}
      t.integer :priority_override
      t.integer :position, null: false, default: 0
      t.boolean :enabled, null: false, default: true
      t.timestamps
    end

    add_index 'omni.routing_rules', %i[account_id inbox_id enabled position],
              name: 'idx_omni_routing_rules_lookup'
    add_index 'omni.routing_rules', :workgroup_id, name: 'idx_omni_routing_rules_workgroup_id'

    add_foreign_key 'omni.routing_rules', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.routing_rules', 'public.inboxes', column: :inbox_id, on_delete: :cascade
    add_foreign_key 'omni.routing_rules', 'omni.workgroups', column: :workgroup_id, on_delete: :cascade

    create_table 'omni.queue_entries' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :workgroup_id, null: false
      t.bigint :routing_rule_id
      t.string :status, null: false, default: 'queued'
      t.integer :priority, null: false, default: 5
      t.jsonb :required_skills, null: false, default: []
      t.bigint :assigned_user_id
      t.integer :handover_count, null: false, default: 0
      t.jsonb :excluded_user_ids, null: false, default: []
      t.datetime :enqueued_at, null: false
      t.datetime :assigned_at
      t.datetime :handover_deadline_at
      t.datetime :completed_at
      t.datetime :abandoned_at
      t.timestamps
    end

    add_index 'omni.queue_entries', %i[account_id status priority enqueued_at],
              name: 'idx_omni_queue_entries_priority_fifo'
    add_index 'omni.queue_entries', %i[workgroup_id status priority enqueued_at],
              name: 'idx_omni_queue_entries_wg_priority_fifo'
    add_index 'omni.queue_entries', %i[status handover_deadline_at],
              name: 'idx_omni_queue_entries_handover_sweep'
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_queue_entries_active_conv
      ON omni.queue_entries (conversation_id)
      WHERE status IN ('queued', 'assigned');
    SQL

    add_foreign_key 'omni.queue_entries', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.queue_entries', 'public.conversations', column: :conversation_id, on_delete: :cascade
    add_foreign_key 'omni.queue_entries', 'omni.workgroups', column: :workgroup_id, on_delete: :cascade
    add_foreign_key 'omni.queue_entries', 'omni.routing_rules', column: :routing_rule_id, on_delete: :nullify
    add_foreign_key 'omni.queue_entries', 'public.users', column: :assigned_user_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.queue_entries', if_exists: true
    drop_table 'omni.routing_rules', if_exists: true
  end
end
