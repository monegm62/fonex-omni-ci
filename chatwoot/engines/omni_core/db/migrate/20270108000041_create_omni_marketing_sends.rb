# frozen_string_literal: true

# Marketing templates sent to one person from the inbox or the public API, so that the weekly
# limit counts them together with campaigns. Hashes only, like the campaign tables.
class CreateOmniMarketingSends < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.marketing_sends' do |t|
      t.bigint :account_id, null: false
      t.bigint :message_id, null: false
      t.string :phone_hmac
      t.string :bsuid_hmac
      t.datetime :created_at, null: false
    end
    add_index 'omni.marketing_sends', :message_id, unique: true, name: 'idx_omni_marketing_sends_message'
    add_index 'omni.marketing_sends', %i[account_id phone_hmac created_at], name: 'idx_omni_marketing_sends_phone'
    add_index 'omni.marketing_sends', %i[account_id bsuid_hmac created_at], name: 'idx_omni_marketing_sends_bsuid'
    add_index 'omni.marketing_sends', :created_at, name: 'idx_omni_marketing_sends_created'
    add_foreign_key 'omni.marketing_sends', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.marketing_sends', if_exists: true
  end
end
