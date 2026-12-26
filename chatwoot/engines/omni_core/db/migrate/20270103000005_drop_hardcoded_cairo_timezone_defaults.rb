# frozen_string_literal: true

# Phase 11 G6: drop the hardcoded DB-level 'Africa/Cairo' default on timezone columns so
# `OMNI_DEFAULT_TIMEZONE` (applied in model callbacks) genuinely controls new rows for
# any installation. Existing saved rows (including 'UTC') are untouched.
class DropHardcodedCairoTimezoneDefaults < ActiveRecord::Migration[7.1]
  def up
    change_column_default 'omni.workspace_settings', :timezone, from: 'Africa/Cairo', to: nil
    change_column_default 'omni.shifts', :timezone, from: 'Africa/Cairo', to: nil
  end

  def down
    change_column_default 'omni.workspace_settings', :timezone, from: nil, to: 'Africa/Cairo'
    change_column_default 'omni.shifts', :timezone, from: nil, to: 'Africa/Cairo'
  end
end
