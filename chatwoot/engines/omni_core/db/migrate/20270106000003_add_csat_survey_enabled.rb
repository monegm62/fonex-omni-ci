# frozen_string_literal: true

# Customer satisfaction survey: a per-workspace On/Off switch on Setup > Livechat settings.
# Off for every workspace, existing and new.
class AddCsatSurveyEnabled < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :csat_survey_enabled, :boolean, null: false, default: false
  end

  def down
    remove_column 'omni.workspace_settings', :csat_survey_enabled, if_exists: true
  end
end
