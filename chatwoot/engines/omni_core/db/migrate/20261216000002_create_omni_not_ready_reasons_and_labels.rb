# frozen_string_literal: true

class CreateOmniNotReadyReasonsAndLabels < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.not_ready_reasons' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false
      t.integer :position, null: false, default: 0
      t.boolean :active, null: false, default: true
      t.timestamps
    end

    add_index 'omni.not_ready_reasons', %i[account_id position], name: 'idx_omni_not_ready_reasons_acc_pos'
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_not_ready_reasons_acc_lower_name
      ON omni.not_ready_reasons (account_id, LOWER(name));
    SQL
    add_foreign_key 'omni.not_ready_reasons', 'public.accounts', column: :account_id, on_delete: :cascade

    create_table 'omni.conversation_labels' do |t|
      t.bigint :account_id, null: false
      t.string :title, null: false
      t.string :slug, null: false
      t.string :color, null: false, default: '#0C646E'
      t.integer :position, null: false, default: 0
      t.timestamps
    end

    add_index 'omni.conversation_labels', %i[account_id position], name: 'idx_omni_conv_labels_acc_pos'
    add_index 'omni.conversation_labels', %i[account_id slug], unique: true, name: 'idx_omni_conv_labels_acc_slug'
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_conv_labels_acc_lower_title
      ON omni.conversation_labels (account_id, LOWER(title));
    SQL
    add_foreign_key 'omni.conversation_labels', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.conversation_labels', if_exists: true
    drop_table 'omni.not_ready_reasons', if_exists: true
  end
end
