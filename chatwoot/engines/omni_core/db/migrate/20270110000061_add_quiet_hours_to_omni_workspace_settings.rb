# frozen_string_literal: true

# Between these times of the company's day no store or campaign message leaves. Off for every workspace.
class AddQuietHoursToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def change
    change_table 'omni.workspace_settings', bulk: true do |t|
      t.boolean :quiet_hours_enabled, null: false, default: false
      t.string :quiet_hours_from, limit: 5, null: false, default: '22:00'
      t.string :quiet_hours_to, limit: 5, null: false, default: '08:00'
    end
  end
end
