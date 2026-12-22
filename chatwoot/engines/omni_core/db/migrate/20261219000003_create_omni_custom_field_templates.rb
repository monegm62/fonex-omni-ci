# frozen_string_literal: true

class CreateOmniCustomFieldTemplates < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.custom_field_templates' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false, limit: 120
      t.text :description, null: false, default: ''
      t.string :entity_type, null: false, limit: 32
      t.boolean :active, null: false, default: true
      t.bigint :created_by_user_id
      t.timestamps
    end

    add_foreign_key 'omni.custom_field_templates', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.custom_field_templates', 'public.users', column: :created_by_user_id, on_delete: :nullify
    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_cft_acc_entity_name
      ON omni.custom_field_templates (account_id, entity_type, lower(name))
    SQL

    create_table 'omni.custom_field_definitions' do |t|
      t.bigint :account_id, null: false
      t.bigint :template_id, null: false
      t.string :entity_type, null: false, limit: 32
      t.string :field_key, null: false, limit: 80
      t.string :label, null: false, limit: 120
      t.string :label_ar, null: false, default: '', limit: 120
      t.string :field_type, null: false, limit: 32
      t.boolean :required, null: false, default: false
      t.jsonb :options, null: false, default: []
      t.string :placeholder, null: false, default: '', limit: 160
      t.string :default_value, limit: 255
      t.integer :position, null: false, default: 0
      t.timestamps
    end

    add_foreign_key 'omni.custom_field_definitions', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.custom_field_definitions', 'omni.custom_field_templates', column: :template_id, on_delete: :cascade
    add_index 'omni.custom_field_definitions', %i[account_id entity_type field_key],
              unique: true, name: 'idx_omni_cfd_acc_entity_key'
    add_index 'omni.custom_field_definitions', %i[account_id template_id position],
              name: 'idx_omni_cfd_acc_tpl_pos'
  end

  def down
    drop_table 'omni.custom_field_definitions', if_exists: true
    drop_table 'omni.custom_field_templates', if_exists: true
  end
end
