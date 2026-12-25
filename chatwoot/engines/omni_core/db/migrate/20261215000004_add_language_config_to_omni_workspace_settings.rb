# frozen_string_literal: true

class AddLanguageConfigToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :allow_user_language_choice, :boolean, null: false, default: true
    add_column 'omni.workspace_settings', :auto_reply_texts, :jsonb, null: false, default: {}
  end

  def down
    remove_column 'omni.workspace_settings', :auto_reply_texts, if_exists: true
    remove_column 'omni.workspace_settings', :allow_user_language_choice, if_exists: true
  end
end
