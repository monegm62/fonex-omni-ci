# frozen_string_literal: true

class CreateOmniTickets < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.ticket_counters', id: false do |t|
      t.bigint :account_id, primary_key: true
      t.integer :last_number, null: false, default: 1000
      t.timestamps
    end

    add_foreign_key 'omni.ticket_counters', 'public.accounts', column: :account_id, on_delete: :cascade

    create_table 'omni.tickets' do |t|
      t.bigint :account_id, null: false
      t.integer :ticket_number, null: false
      t.string :subject, null: false
      t.text :description_html, null: false, default: ''
      t.string :ticket_type, null: false, default: 'inquiry'
      t.string :priority, null: false, default: 'medium'
      t.string :status, null: false, default: 'open'
      t.bigint :inbox_id
      t.bigint :workgroup_id
      t.bigint :assignee_id
      t.bigint :contact_id
      t.bigint :conversation_id
      t.bigint :created_by_user_id
      t.datetime :due_at
      t.jsonb :custom_attributes, null: false, default: {}
      t.timestamps
    end

    add_index 'omni.tickets', %i[account_id ticket_number], unique: true, name: 'idx_omni_tickets_acc_number'
    add_index 'omni.tickets', %i[account_id conversation_id], name: 'idx_omni_tickets_acc_conv'
    add_index 'omni.tickets', %i[account_id contact_id status], name: 'idx_omni_tickets_acc_contact_status'
    add_index 'omni.tickets', %i[account_id workgroup_id status], name: 'idx_omni_tickets_acc_wg_status'

    add_foreign_key 'omni.tickets', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.tickets', 'public.inboxes', column: :inbox_id, on_delete: :nullify
    add_foreign_key 'omni.tickets', 'omni.workgroups', column: :workgroup_id, on_delete: :nullify
    add_foreign_key 'omni.tickets', 'public.users', column: :assignee_id, on_delete: :nullify
    add_foreign_key 'omni.tickets', 'public.contacts', column: :contact_id, on_delete: :nullify
    add_foreign_key 'omni.tickets', 'public.conversations', column: :conversation_id, on_delete: :nullify
    add_foreign_key 'omni.tickets', 'public.users', column: :created_by_user_id, on_delete: :nullify

    create_table 'omni.ticket_attachments' do |t|
      t.bigint :account_id, null: false
      t.bigint :ticket_id, null: false
      t.string :filename, null: false
      t.string :content_type, null: false
      t.bigint :byte_size, null: false, default: 0
      t.datetime :created_at, null: false
    end

    add_index 'omni.ticket_attachments', %i[account_id ticket_id], name: 'idx_omni_ticket_att_acc_ticket'
    add_foreign_key 'omni.ticket_attachments', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.ticket_attachments', 'omni.tickets', column: :ticket_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.ticket_attachments', if_exists: true
    drop_table 'omni.tickets', if_exists: true
    drop_table 'omni.ticket_counters', if_exists: true
  end
end
