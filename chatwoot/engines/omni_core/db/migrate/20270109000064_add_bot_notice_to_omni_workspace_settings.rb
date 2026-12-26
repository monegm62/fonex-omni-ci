# frozen_string_literal: true

# Whether customers are told that a machine answers. The words are one of the auto-reply texts.
class AddBotNoticeToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.workspace_settings', :bot_notice_enabled, :boolean, null: false, default: false
  end
end
