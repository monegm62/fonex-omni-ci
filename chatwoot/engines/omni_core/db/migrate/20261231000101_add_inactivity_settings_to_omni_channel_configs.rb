# frozen_string_literal: true

# Phase 8 S8 (B6): inactivity warning and auto close, per channel.
class AddInactivitySettingsToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.channel_configs', :inactivity_settings, :jsonb, null: false, default: {}
  end

  def down
    remove_column 'omni.channel_configs', :inactivity_settings, if_exists: true
  end
end
