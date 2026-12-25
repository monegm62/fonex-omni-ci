# frozen_string_literal: true

# Phase 11 P11.3: the types of the live out_of_working_hours flows, as omni-flows reports them.
# Such a flow answers instead of the stock out-of-hours text.
class AddOutOfHoursFlowTypesToOmniFlowWorkspaces < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.flow_workspaces', :out_of_hours_flow_types, :jsonb, default: [], null: false
  end
end
