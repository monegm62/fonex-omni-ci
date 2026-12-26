# frozen_string_literal: true

class AddAutoWebSearchEnabled < ActiveRecord::Migration[7.1]
  def change
    add_column 'omni.workspace_settings', :auto_web_search_enabled, :boolean, default: false, null: false
  end
end
