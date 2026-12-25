# frozen_string_literal: true

# Macros. Not Chatwoot's `macros` table: its own API would run those rows past our inbox rules.
class CreateOmniMacros < ActiveRecord::Migration[7.1]
  def change
    create_table 'omni.macros' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false, limit: 80
      t.string :description, limit: 255
      t.boolean :shared, null: false, default: false
      t.bigint :workgroup_ids, array: true, null: false, default: []
      t.bigint :created_by_id, null: false
      t.jsonb :actions, null: false, default: []
      t.timestamps
    end
    add_index 'omni.macros', %i[account_id shared created_by_id], name: 'ix_omni_macros_owner'

    # One row per click, so a repeated request answers with the first result.
    create_table 'omni.macro_runs' do |t|
      t.bigint :account_id, null: false
      t.bigint :user_id, null: false
      t.string :idempotency_key, null: false, limit: 64
      t.bigint :macro_id, null: false
      t.bigint :conversation_id, null: false
      t.jsonb :result
      t.datetime :created_at, null: false
    end
    add_index 'omni.macro_runs', %i[account_id user_id idempotency_key], unique: true, name: 'ux_omni_macro_runs_click'
  end
end
