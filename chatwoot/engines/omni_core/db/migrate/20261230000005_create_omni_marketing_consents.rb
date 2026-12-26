# frozen_string_literal: true

# Consent evidence is deliberately separate from campaign retention purges.
class CreateOmniMarketingConsents < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.marketing_consents' do |t|
      t.bigint :account_id, null: false
      t.string :phone_hmac, null: false
      t.string :category, null: false, default: 'MARKETING'
      t.string :source, null: false
      t.text :wording
      t.string :evidence_ref
      t.datetime :given_at, null: false
      t.datetime :withdrawn_at
      t.bigint :created_by
      t.timestamps
    end

    add_index 'omni.marketing_consents', %i[account_id phone_hmac category],
              name: 'idx_omni_mkt_consents_acct_phone_cat'
    add_index 'omni.marketing_consents', %i[account_id phone_hmac category],
              unique: true, where: 'withdrawn_at IS NULL', name: 'idx_omni_mkt_consents_active_unique'

    add_foreign_key 'omni.marketing_consents', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.marketing_consents', 'public.users', column: :created_by, on_delete: :nullify
  end

  def down
    drop_table 'omni.marketing_consents', if_exists: true
  end
end
