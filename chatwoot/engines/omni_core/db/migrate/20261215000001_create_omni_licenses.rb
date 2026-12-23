# frozen_string_literal: true

class CreateOmniLicenses < ActiveRecord::Migration[7.0]
  DEFAULT_CHANNEL_LIMITS = {
    messenger: 4,
    facebook_comments: 4,
    instagram_dm: 3,
    instagram_comments: 3,
    whatsapp_cloud: 3,
    webchat: 4,
    email: nil
  }.freeze

  def up
    create_table 'omni.licenses' do |t|
      t.bigint :account_id, null: false
      t.string :plan_name, null: false, default: 'self_hosted'
      t.integer :seats_limit, null: false, default: 25
      t.integer :monthly_conversation_limit, null: false, default: 50_000
      t.jsonb :channel_limits, null: false, default: DEFAULT_CHANNEL_LIMITS
      t.datetime :expires_at
      t.text :signature
      t.timestamps
    end

    add_index 'omni.licenses', :account_id, unique: true, name: 'idx_omni_licenses_account_id'
    add_foreign_key 'omni.licenses', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.licenses', if_exists: true
  end
end
