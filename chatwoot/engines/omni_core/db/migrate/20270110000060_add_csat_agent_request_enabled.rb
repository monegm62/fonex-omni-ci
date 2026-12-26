# frozen_string_literal: true

# After a Not satisfied rating the customer may ask for an agent. Off for every workspace, existing and new.
class AddCsatAgentRequestEnabled < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.workspace_settings', :csat_agent_request_enabled, :boolean, null: false, default: false
  end
end
