# frozen_string_literal: true

class CreateOmniCampaigns < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.campaigns' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false, limit: 255
      t.bigint :channel_config_id, null: false
      t.bigint :inbox_id, null: false
      t.string :template_name, null: false
      t.string :template_language, null: false
      t.string :template_category, null: false
      t.jsonb :template_snapshot, null: false, default: {}
      t.string :parameter_format, null: false, default: 'positional'
      t.jsonb :static_params, null: false, default: {}
      t.string :status, null: false, default: 'scheduled'
      t.string :pause_reason
      t.datetime :scheduled_at
      t.datetime :started_at
      t.datetime :completed_at
      t.datetime :cancelled_at
      t.bigint :created_by
      t.string :audience_file_name, limit: 40
      t.integer :audience_rows, null: false, default: 0
      t.jsonb :skipped, null: false, default: {}
      t.string :idempotency_key, null: false
      t.integer :lock_version, null: false, default: 0
      t.timestamps
    end

    add_index 'omni.campaigns', %i[account_id idempotency_key],
              unique: true, name: 'idx_omni_campaigns_account_idempotency'
    add_index 'omni.campaigns', %i[account_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_campaigns_account_created_at'
    add_index 'omni.campaigns', %i[account_id status],
              name: 'idx_omni_campaigns_account_status'
    add_index 'omni.campaigns', %i[channel_config_id status],
              name: 'idx_omni_campaigns_channel_status'

    add_foreign_key 'omni.campaigns', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.campaigns', 'omni.channel_configs', column: :channel_config_id, on_delete: :restrict
    add_foreign_key 'omni.campaigns', 'public.inboxes', column: :inbox_id, on_delete: :restrict
    add_foreign_key 'omni.campaigns', 'public.users', column: :created_by, on_delete: :nullify
  end

  def down
    drop_table 'omni.campaigns', if_exists: true
  end
end
