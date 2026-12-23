# frozen_string_literal: true

class CreateOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.workspace_settings' do |t|
      t.bigint :account_id, null: false
      t.jsonb :branding, null: false, default: {}
      t.string :default_locale, null: false, default: 'en'
      t.jsonb :supported_locales, null: false, default: %w[en ar]
      t.string :timezone, null: false, default: 'UTC'
      t.timestamps
    end

    add_index 'omni.workspace_settings', :account_id, unique: true, name: 'idx_omni_ws_settings_account_id'
    add_foreign_key 'omni.workspace_settings', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.workspace_settings', if_exists: true
  end
end
