# frozen_string_literal: true

class ChangeDefaultTimezonesToCairo < ActiveRecord::Migration[7.0]
  def change
    change_column_default 'omni.workspace_settings', :timezone, from: 'UTC', to: 'Africa/Cairo'
    change_column_default 'omni.shifts', :timezone, from: 'UTC', to: 'Africa/Cairo'
  end
end
