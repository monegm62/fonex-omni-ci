# frozen_string_literal: true

class AddAiEvaluationSwitchToOmniWorkspaceSettings < ActiveRecord::Migration[7.1]
  def change
    add_column 'omni.workspace_settings', :ai_evaluation_enabled, :boolean, default: false, null: false
  end
end
