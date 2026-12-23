# frozen_string_literal: true

class AddCampaignSettingsToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  DEFAULT_STOP_KEYWORDS = %w[STOP UNSUBSCRIBE إلغاء الغاء إيقاف ايقاف stop].freeze

  def up
    add_column 'omni.workspace_settings', :campaign_max_per_second, :integer, null: false, default: 20
    add_column 'omni.workspace_settings', :campaign_stop_keywords, :jsonb, null: false, default: DEFAULT_STOP_KEYWORDS
    add_column 'omni.workspace_settings', :campaign_reply_attribution_hours, :integer, null: false, default: 72
    add_column 'omni.workspace_settings', :campaign_retention_days, :integer, null: false, default: 30
    add_column 'omni.workspace_settings', :campaign_default_country, :string, null: false, default: 'EG'
    add_column 'omni.workspace_settings', :campaign_require_consent, :boolean, null: false, default: true
    add_column 'omni.workspace_settings', :campaign_frequency_cap, :integer, null: false, default: 2
    add_column 'omni.workspace_settings', :campaign_frequency_cap_days, :integer, null: false, default: 7
  end

  def down
    remove_column 'omni.workspace_settings', :campaign_frequency_cap_days, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_frequency_cap, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_require_consent, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_default_country, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_retention_days, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_reply_attribution_hours, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_stop_keywords, if_exists: true
    remove_column 'omni.workspace_settings', :campaign_max_per_second, if_exists: true
  end
end
