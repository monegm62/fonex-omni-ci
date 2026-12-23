# frozen_string_literal: true

class CreateOmniCampaignOptOuts < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.campaign_opt_outs' do |t|
      t.bigint :account_id, null: false
      t.string :phone_hmac
      t.string :bsuid_hmac
      t.string :source, null: false
      t.bigint :inbox_id
      t.timestamps
    end

    execute <<~SQL.squish
      ALTER TABLE omni.campaign_opt_outs
      ADD CONSTRAINT chk_omni_campaign_opt_outs_identity
      CHECK (phone_hmac IS NOT NULL OR bsuid_hmac IS NOT NULL)
    SQL

    add_index 'omni.campaign_opt_outs', %i[account_id phone_hmac],
              unique: true, where: 'phone_hmac IS NOT NULL', name: 'idx_omni_camp_opt_outs_acct_phone'
    add_index 'omni.campaign_opt_outs', %i[account_id bsuid_hmac],
              unique: true, where: 'bsuid_hmac IS NOT NULL', name: 'idx_omni_camp_opt_outs_acct_bsuid'

    add_foreign_key 'omni.campaign_opt_outs', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.campaign_opt_outs', 'public.inboxes', column: :inbox_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.campaign_opt_outs', if_exists: true
  end
end
