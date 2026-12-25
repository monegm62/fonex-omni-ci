# frozen_string_literal: true

class AddAgentCapacitySettings < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.workspace_settings', :check_on_agents_capacity, :boolean, default: false, null: false
    add_column 'omni.workspace_settings', :agents_capacity, :integer, default: 5, null: false
    add_column 'omni.workspace_memberships', :capacity, :jsonb, default: {}, null: false
  end
end
