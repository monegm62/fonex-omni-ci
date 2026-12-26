# frozen_string_literal: true

# The one row above all workspaces (Phase 11 S2 blueprint 2.1): the installation owner and the
# maintenance notice the owner shows to everybody.
class CreateOmniInstallation < ActiveRecord::Migration[7.0]
  def change
    create_table 'omni.installation', id: :uuid, default: -> { 'gen_random_uuid()' } do |t|
      t.boolean :singleton, null: false, default: true
      t.bigint :owner_user_id
      t.datetime :maintenance_starts_at
      t.datetime :maintenance_ends_at
      t.string :maintenance_message, limit: 500
      t.timestamps
      t.check_constraint 'singleton', name: 'chk_omni_installation_singleton'
    end
    add_index 'omni.installation', :singleton, unique: true, name: 'idx_omni_installation_singleton'
    add_foreign_key 'omni.installation', 'users', column: :owner_user_id, on_delete: :restrict
  end
end
