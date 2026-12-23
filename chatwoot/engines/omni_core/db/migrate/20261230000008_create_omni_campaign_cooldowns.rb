# frozen_string_literal: true

class CreateOmniCampaignCooldowns < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.campaign_cooldowns' do |t|
      t.bigint :account_id, null: false
      t.string :phone_hmac
      t.string :bsuid_hmac
      t.string :reason_code, null: false
      t.datetime :cooldown_until, null: false
      t.timestamps
    end

    execute <<~SQL.squish
      ALTER TABLE omni.campaign_cooldowns
      ADD CONSTRAINT chk_omni_campaign_cooldowns_identity
      CHECK (phone_hmac IS NOT NULL OR bsuid_hmac IS NOT NULL)
    SQL

    add_index 'omni.campaign_cooldowns', %i[account_id phone_hmac],
              unique: true, where: 'phone_hmac IS NOT NULL', name: 'idx_omni_camp_cool_acct_phone'
    add_index 'omni.campaign_cooldowns', %i[account_id bsuid_hmac],
              unique: true, where: 'bsuid_hmac IS NOT NULL', name: 'idx_omni_camp_cool_acct_bsuid'
    add_index 'omni.campaign_cooldowns', %i[account_id cooldown_until],
              name: 'idx_omni_camp_cool_acct_until'

    add_foreign_key 'omni.campaign_cooldowns', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.campaign_cooldowns', if_exists: true
  end
end
