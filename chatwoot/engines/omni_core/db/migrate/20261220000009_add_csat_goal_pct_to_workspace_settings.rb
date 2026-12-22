# frozen_string_literal: true

# Work order R7 C7: the CSAT % charts draw a dashed Goal line at the
# workspace setting csat_goal_pct (default 80).
class AddCsatGoalPctToWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :csat_goal_pct, :integer, null: false, default: 80
  end

  def down
    remove_column 'omni.workspace_settings', :csat_goal_pct, if_exists: true
  end
end
