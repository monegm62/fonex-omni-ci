# frozen_string_literal: true

# Phase 7 (wayfinder #18): three per-workspace On/Off switches on Setup >
# Livechat settings. Off for every workspace, existing and new.
class AddAiSwitchesToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :agent_assist_enabled, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :voice_note_transcription_enabled, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :mask_personal_data_enabled, :boolean, null: false, default: false
  end

  def down
    remove_column 'omni.workspace_settings', :mask_personal_data_enabled, if_exists: true
    remove_column 'omni.workspace_settings', :voice_note_transcription_enabled, if_exists: true
    remove_column 'omni.workspace_settings', :agent_assist_enabled, if_exists: true
  end
end
