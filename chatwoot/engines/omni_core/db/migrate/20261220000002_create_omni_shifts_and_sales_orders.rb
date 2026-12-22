# frozen_string_literal: true

class CreateOmniShiftsAndSalesOrders < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.shifts' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false
      t.string :timezone, null: false, default: 'UTC'
      t.string :start_time, null: false
      t.string :end_time, null: false
      t.integer :break_allowance_min, null: false, default: 60
      t.jsonb :days_of_week, null: false, default: [0, 1, 2, 3, 4]
      t.boolean :active, null: false, default: true
      t.timestamps
    end

    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_shifts_account_lower_name
      ON omni.shifts (account_id, lower(name));
    SQL
    add_foreign_key 'omni.shifts', 'public.accounts', column: :account_id, on_delete: :cascade

    create_table 'omni.shift_schedules' do |t|
      t.bigint :account_id, null: false
      t.bigint :shift_id, null: false
      t.bigint :user_id, null: false
      t.date :effective_from, null: false
      t.date :effective_to
      t.timestamps
    end

    add_index 'omni.shift_schedules', %i[account_id user_id effective_from effective_to],
              name: 'idx_omni_shift_schedules_user_range'
    add_index 'omni.shift_schedules', :shift_id, name: 'idx_omni_shift_schedules_shift_id'

    add_foreign_key 'omni.shift_schedules', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.shift_schedules', 'omni.shifts', column: :shift_id, on_delete: :cascade
    add_foreign_key 'omni.shift_schedules', 'public.users', column: :user_id, on_delete: :cascade

    create_table 'omni.sales_orders' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id
      t.bigint :contact_id
      t.bigint :inbox_id
      t.bigint :agent_id
      t.string :external_order_id, null: false
      t.string :source_platform, null: false, default: 'api'
      t.string :status, null: false, default: 'confirmed'
      t.string :currency, null: false, default: 'USD'
      t.bigint :amount_cents, null: false, default: 0
      t.string :campaign_ref
      t.datetime :ordered_at, null: false
      t.jsonb :metadata, null: false, default: {}
      t.timestamps
    end

    add_index 'omni.sales_orders', %i[account_id source_platform external_order_id],
              unique: true, name: 'idx_omni_sales_orders_external_unique'
    add_index 'omni.sales_orders', %i[account_id ordered_at],
              name: 'idx_omni_sales_orders_account_ordered_at'
    add_index 'omni.sales_orders', %i[account_id conversation_id],
              name: 'idx_omni_sales_orders_account_conversation'

    add_foreign_key 'omni.sales_orders', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.sales_orders', 'public.conversations', column: :conversation_id, on_delete: :nullify
    add_foreign_key 'omni.sales_orders', 'public.contacts', column: :contact_id, on_delete: :nullify
    add_foreign_key 'omni.sales_orders', 'public.inboxes', column: :inbox_id, on_delete: :nullify
    add_foreign_key 'omni.sales_orders', 'public.users', column: :agent_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.sales_orders', if_exists: true
    drop_table 'omni.shift_schedules', if_exists: true
    drop_table 'omni.shifts', if_exists: true
  end
end
