# frozen_string_literal: true

class CreateOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.channel_configs' do |t|
      t.bigint :account_id, null: false
      t.bigint :inbox_id, null: false
      t.string :channel_kind, null: false
      t.string :tag, null: false
      t.string :brand_label
      t.boolean :enabled, null: false, default: true
      t.string :connection_status, null: false, default: 'connected'
      t.string :last_error
      t.text :banner_url
      t.jsonb :widget_settings, null: false, default: {}
      t.text :encrypted_credentials
      t.string :external_account_id
      t.string :webhook_verify_token
      t.timestamps
    end

    add_index 'omni.channel_configs', :inbox_id, unique: true, name: 'idx_omni_channel_configs_inbox_id'
    add_index 'omni.channel_configs', %i[account_id tag], unique: true, name: 'idx_omni_channel_configs_account_tag'
    add_index 'omni.channel_configs', %i[account_id channel_kind], name: 'idx_omni_channel_configs_account_kind'
    add_index 'omni.channel_configs', %i[channel_kind external_account_id], name: 'idx_omni_channel_configs_kind_external'

    add_foreign_key 'omni.channel_configs', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.channel_configs', 'public.inboxes', column: :inbox_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.channel_configs', if_exists: true
  end
end
