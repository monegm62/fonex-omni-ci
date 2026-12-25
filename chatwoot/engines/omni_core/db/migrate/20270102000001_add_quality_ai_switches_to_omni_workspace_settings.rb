# frozen_string_literal: true

# Phase 11 quality (Q2 web search, Q3 customer sentiment): workspace switches
# and allowed web search domains. All switches are Off by default.
class AddQualityAiSwitchesToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :web_search_enabled, :boolean, null: false, default: false
    add_column 'omni.workspace_settings', :web_search_allowed_domains, :jsonb, null: false, default: []
    add_column 'omni.workspace_settings', :customer_sentiment_enabled, :boolean, null: false, default: false
  end

  def down
    remove_column 'omni.workspace_settings', :customer_sentiment_enabled, if_exists: true
    remove_column 'omni.workspace_settings', :web_search_allowed_domains, if_exists: true
    remove_column 'omni.workspace_settings', :web_search_enabled, if_exists: true
  end
end
