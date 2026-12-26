# frozen_string_literal: true

class CreateOmniCampaignRecipients < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.campaign_recipients' do |t|
      t.bigint :campaign_id, null: false
      t.bigint :account_id, null: false
      t.string :phone_e164
      t.string :phone_hmac
      t.string :bsuid_hmac
      t.text :encrypted_variables
      t.string :status, null: false, default: 'pending'
      t.string :message_status
      t.string :wamid
      t.string :error_code
      t.string :error_title
      t.integer :attempts, null: false, default: 0
      t.datetime :claimed_at
      t.datetime :sent_at
      t.datetime :delivered_at
      t.datetime :read_at
      t.datetime :failed_at
      t.datetime :replied_at
      t.bigint :conversation_id
      t.string :pricing_category
      t.boolean :billable
      t.timestamps
    end

    execute <<~SQL.squish
      ALTER TABLE omni.campaign_recipients
      ADD CONSTRAINT chk_omni_campaign_recipients_identity
      CHECK (phone_hmac IS NOT NULL OR bsuid_hmac IS NOT NULL)
    SQL

    add_index 'omni.campaign_recipients', %i[campaign_id phone_e164],
              unique: true, where: 'phone_e164 IS NOT NULL', name: 'idx_omni_camp_rec_campaign_phone'
    add_index 'omni.campaign_recipients', %i[campaign_id bsuid_hmac],
              unique: true, where: 'bsuid_hmac IS NOT NULL', name: 'idx_omni_camp_rec_campaign_bsuid'
    add_index 'omni.campaign_recipients', :wamid,
              unique: true, where: 'wamid IS NOT NULL', name: 'idx_omni_camp_rec_wamid'
    add_index 'omni.campaign_recipients', %i[campaign_id status],
              name: 'idx_omni_camp_rec_campaign_status'
    add_index 'omni.campaign_recipients', %i[account_id phone_hmac sent_at],
              where: 'phone_hmac IS NOT NULL', name: 'idx_omni_camp_rec_acct_phone_sent'
    add_index 'omni.campaign_recipients', %i[account_id bsuid_hmac sent_at],
              where: 'bsuid_hmac IS NOT NULL', name: 'idx_omni_camp_rec_acct_bsuid_sent'

    add_foreign_key 'omni.campaign_recipients', 'omni.campaigns', column: :campaign_id, on_delete: :cascade
    add_foreign_key 'omni.campaign_recipients', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.campaign_recipients', 'public.conversations', column: :conversation_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.campaign_recipients', if_exists: true
  end
end
