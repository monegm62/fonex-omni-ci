# frozen_string_literal: true

class CreateOmniFaqs < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.faqs' do |t|
      t.bigint :account_id, null: false
      t.string :language, null: false, default: 'en', limit: 16
      t.string :title, null: false, limit: 300
      t.text :answer, null: false
      t.string :category, null: false, default: '', limit: 120
      t.integer :position, null: false, default: 0
      t.boolean :active, null: false, default: true
      t.bigint :created_by_user_id
      t.bigint :updated_by_user_id
      t.timestamps
    end

    add_foreign_key 'omni.faqs', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.faqs', 'public.users', column: :created_by_user_id, on_delete: :nullify
    add_foreign_key 'omni.faqs', 'public.users', column: :updated_by_user_id, on_delete: :nullify

    execute <<~SQL.squish
      CREATE UNIQUE INDEX idx_omni_faqs_acc_lang_title
      ON omni.faqs (account_id, language, lower(title))
    SQL
    add_index 'omni.faqs', %i[account_id language position created_at],
              order: { created_at: :desc }, name: 'idx_omni_faqs_acc_lang_pos'
  end

  def down
    drop_table 'omni.faqs', if_exists: true
  end
end
