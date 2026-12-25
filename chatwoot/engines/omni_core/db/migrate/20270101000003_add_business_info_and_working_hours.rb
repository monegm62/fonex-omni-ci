# frozen_string_literal: true

# Phase 11 P11.3: business profile and working hours on workspace_settings,
# optional workgroup hours override on workgroups, and nullable
# operational_at_enqueue on queue_entries + conversation_report_metrics so new
# conversations follow Omni::WorkingHours while past days' reports stay unchanged.
class AddBusinessInfoAndWorkingHours < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :business_profile, :jsonb, default: {}, null: false
    add_column 'omni.workspace_settings', :work_availability, :jsonb
    add_column 'omni.workgroups', :work_availability, :jsonb
    add_column 'omni.queue_entries', :operational_at_enqueue, :boolean
    add_column 'omni.conversation_report_metrics', :operational_at_enqueue, :boolean
  end

  def down
    remove_column 'omni.conversation_report_metrics', :operational_at_enqueue, if_exists: true
    remove_column 'omni.queue_entries', :operational_at_enqueue, if_exists: true
    remove_column 'omni.workgroups', :work_availability, if_exists: true
    remove_column 'omni.workspace_settings', :work_availability, if_exists: true
    remove_column 'omni.workspace_settings', :business_profile, if_exists: true
  end
end
