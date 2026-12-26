# frozen_string_literal: true

# What the installation owner chose for the backups and the alerts: one row. The scripts on the server read it
# (deploy/lib-owner.sh) and write server_state.
class CreateOmniBackupSettings < ActiveRecord::Migration[7.0]
  def change
    create_table 'omni.backup_settings' do |t|
      t.boolean :singleton, null: false, default: true
      t.string :place
      t.jsonb :place_settings, null: false, default: {}
      t.text :encrypted_place_secret
      t.string :confirmed_host_key
      # A test is asked for by raising its number; the script answers with the same number in server_state.
      t.integer :place_test, null: false, default: 0
      t.jsonb :alert_emails, null: false, default: []
      t.integer :alert_test, null: false, default: 0
      # Salt, public half and seal secret of the recovery password. Never the password.
      t.text :encrypted_recovery
      t.datetime :recovery_chosen_at
      t.jsonb :server_state, null: false, default: {}
      t.datetime :server_seen_at
      t.timestamps
      t.check_constraint 'singleton', name: 'chk_omni_backup_settings_singleton'
      t.check_constraint "place IN ('folder', 'ssh', 's3')", name: 'chk_omni_backup_settings_place'
    end
    add_index 'omni.backup_settings', :singleton, unique: true, name: 'idx_omni_backup_settings_singleton'
  end
end
