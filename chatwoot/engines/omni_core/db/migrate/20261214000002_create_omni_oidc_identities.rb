# frozen_string_literal: true

class CreateOmniOidcIdentities < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.oidc_identities' do |t|
      t.bigint :user_id, null: false
      t.string :issuer, null: false
      t.string :subject, null: false
      t.string :omni_role, null: false, default: 'agent'
      t.string :preferred_locale, null: false, default: 'en'
      t.datetime :last_login_at
      t.datetime :last_synced_at
      t.timestamps
    end

    add_index 'omni.oidc_identities', :user_id, unique: true, name: 'idx_omni_oidc_identities_user_id'
    add_index 'omni.oidc_identities', [:issuer, :subject], unique: true, name: 'idx_omni_oidc_identities_issuer_subject'
    add_foreign_key 'omni.oidc_identities', 'public.users', column: :user_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.oidc_identities', if_exists: true
  end
end
