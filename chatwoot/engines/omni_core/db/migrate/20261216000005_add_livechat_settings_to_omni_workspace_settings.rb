# frozen_string_literal: true

class AddLivechatSettingsToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :agent_disconnect_timeout_sec, :integer, null: false, default: 60
    add_column 'omni.workspace_settings', :livechat_history_duration_min, :integer, null: false, default: 1440
    add_column 'omni.workspace_settings', :show_metadata, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :show_aggregated_sessions, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :show_all_filters, :boolean, null: false, default: true
    add_column 'omni.workspace_settings', :filter_by_assigned_workgroup, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :default_handover_timeout_sec, :integer, null: false, default: 60
  end

  def down
    remove_column 'omni.workspace_settings', :default_handover_timeout_sec, if_exists: true
    remove_column 'omni.workspace_settings', :filter_by_assigned_workgroup, if_exists: true
    remove_column 'omni.workspace_settings', :show_all_filters, if_exists: true
    remove_column 'omni.workspace_settings', :show_aggregated_sessions, if_exists: true
    remove_column 'omni.workspace_settings', :show_metadata, if_exists: true
    remove_column 'omni.workspace_settings', :livechat_history_duration_min, if_exists: true
    remove_column 'omni.workspace_settings', :agent_disconnect_timeout_sec, if_exists: true
  end
end
