# frozen_string_literal: true

# Writing Assistant: a per-workspace On/Off switch on Setup > Livechat settings.
# Off for every workspace, existing and new.
class AddWritingAssistantEnabled < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :writing_assistant_enabled, :boolean, null: false, default: false
  end

  def down
    remove_column 'omni.workspace_settings', :writing_assistant_enabled, if_exists: true
  end
end
