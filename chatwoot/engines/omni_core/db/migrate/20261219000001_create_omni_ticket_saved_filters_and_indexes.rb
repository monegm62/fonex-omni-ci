# frozen_string_literal: true

class CreateOmniTicketSavedFiltersAndIndexes < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.ticket_saved_filters' do |t|
      t.bigint :account_id, null: false
      t.bigint :created_by_user_id, null: false
      t.string :name, null: false, limit: 120
      t.boolean :is_shared, null: false, default: false
      t.jsonb :filters, null: false, default: {}
      t.timestamps
    end

    add_foreign_key 'omni.ticket_saved_filters', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.ticket_saved_filters', 'public.users', column: :created_by_user_id, on_delete: :cascade

    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_tkt_filters_shared_name
      ON omni.ticket_saved_filters (account_id, lower(name))
      WHERE is_shared = true
    SQL
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_tkt_filters_personal_name
      ON omni.ticket_saved_filters (account_id, created_by_user_id, lower(name))
      WHERE is_shared = false
    SQL

    add_index 'omni.tickets', %i[account_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_created_at'
    add_index 'omni.tickets', %i[account_id status created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_status_created'
    add_index 'omni.tickets', %i[account_id priority created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_priority_created'
    add_index 'omni.tickets', %i[account_id workgroup_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_wg_created'
    add_index 'omni.tickets', %i[account_id assignee_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_assignee_created'
    add_index 'omni.tickets', %i[account_id created_by_user_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_tickets_acc_creator_created'
    add_index 'omni.tickets', %i[account_id due_at],
              where: 'due_at IS NOT NULL', name: 'idx_omni_tickets_acc_due_at'
  end

  def down
    %w[
      idx_omni_tickets_acc_due_at
      idx_omni_tickets_acc_creator_created
      idx_omni_tickets_acc_assignee_created
      idx_omni_tickets_acc_wg_created
      idx_omni_tickets_acc_priority_created
      idx_omni_tickets_acc_status_created
      idx_omni_tickets_acc_created_at
    ].each do |idx_name|
      remove_index 'omni.tickets', name: idx_name, if_exists: true
    end

    drop_table 'omni.ticket_saved_filters', if_exists: true
  end
end
