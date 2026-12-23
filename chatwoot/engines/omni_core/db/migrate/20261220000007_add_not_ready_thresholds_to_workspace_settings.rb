# frozen_string_literal: true

# Work order R7 B6: Not Ready adherence thresholds are workspace
# settings. A shift is Within Limit when its total Not Ready minutes
# are <= not_ready_warning_min, Warning up to not_ready_exceeded_min,
# and Exceeded above that.
class AddNotReadyThresholdsToWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :not_ready_warning_min, :integer, null: false, default: 45
    add_column 'omni.workspace_settings', :not_ready_exceeded_min, :integer, null: false, default: 60
  end

  def down
    remove_column 'omni.workspace_settings', :not_ready_exceeded_min, if_exists: true
    remove_column 'omni.workspace_settings', :not_ready_warning_min, if_exists: true
  end
end
