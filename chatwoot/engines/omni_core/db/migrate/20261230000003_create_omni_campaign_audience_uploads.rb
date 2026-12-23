# frozen_string_literal: true

class CreateOmniCampaignAudienceUploads < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.campaign_audience_uploads' do |t|
      t.bigint :account_id, null: false
      t.bigint :channel_config_id, null: false
      t.bigint :uploaded_by
      t.string :file_name, null: false, limit: 40
      t.jsonb :columns, null: false, default: []
      t.text :encrypted_rows
      t.integer :row_count, null: false, default: 0
      t.integer :valid_count, null: false, default: 0
      t.jsonb :skipped, null: false, default: {}
      t.text :encrypted_first_row_preview
      t.datetime :expires_at, null: false
      t.timestamps
    end

    add_index 'omni.campaign_audience_uploads', %i[account_id created_at],
              order: { created_at: :desc }, name: 'idx_omni_camp_uploads_acct_created'
    add_index 'omni.campaign_audience_uploads', :expires_at,
              name: 'idx_omni_camp_uploads_expires_at'

    add_foreign_key 'omni.campaign_audience_uploads', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.campaign_audience_uploads', 'omni.channel_configs', column: :channel_config_id, on_delete: :cascade
    add_foreign_key 'omni.campaign_audience_uploads', 'public.users', column: :uploaded_by, on_delete: :nullify
  end

  def down
    drop_table 'omni.campaign_audience_uploads', if_exists: true
  end
end
