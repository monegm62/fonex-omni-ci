# frozen_string_literal: true

# Where the company's checkout asks for order messages on WhatsApp, in the words of the admin who said it.
class AddStoreConsentToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def change
    change_table 'omni.workspace_settings', bulk: true do |t|
      t.text :store_consent_statement
      t.datetime :store_consent_at
      t.bigint :store_consent_by
    end
  end
end
