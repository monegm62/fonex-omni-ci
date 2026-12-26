# frozen_string_literal: true

# The mail server of a company, and one row without a company for the installation.
class CreateOmniMailSettings < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.mail_settings' do |t|
      t.bigint :account_id
      t.boolean :enabled, null: false, default: false
      t.string :host
      t.integer :port, null: false, default: 587
      t.string :security, null: false, default: 'starttls'
      t.string :username
      t.text :encrypted_password
      t.string :sender_name
      t.string :sender_email
      # Sends that failed in a row; the Admin is told once, and the row remembers that alert.
      t.integer :failures, null: false, default: 0
      t.string :failure_reason
      t.datetime :failed_at
      t.bigint :alert_log_id
      t.timestamps
      t.check_constraint "security IN ('tls', 'starttls', 'none')", name: 'chk_omni_mail_settings_security'
    end
    add_index 'omni.mail_settings', :account_id, unique: true, where: 'account_id IS NOT NULL', name: 'idx_omni_mail_settings_account'
    add_index 'omni.mail_settings', '(account_id IS NULL)', unique: true, where: 'account_id IS NULL',
                                                           name: 'idx_omni_mail_settings_installation'
    add_foreign_key 'omni.mail_settings', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.mail_settings'
  end
end
