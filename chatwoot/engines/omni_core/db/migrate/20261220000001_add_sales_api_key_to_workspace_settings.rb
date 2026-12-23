# frozen_string_literal: true

class AddSalesApiKeyToWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :sales_api_key_digest, :string
    add_column 'omni.workspace_settings', :sales_api_key_prefix, :string
    add_index 'omni.workspace_settings', :sales_api_key_digest,
              unique: true,
              where: 'sales_api_key_digest IS NOT NULL',
              name: 'idx_omni_ws_settings_sales_api_key_digest'
  end

  def down
    remove_index 'omni.workspace_settings', name: 'idx_omni_ws_settings_sales_api_key_digest', if_exists: true
    remove_column 'omni.workspace_settings', :sales_api_key_prefix, if_exists: true
    remove_column 'omni.workspace_settings', :sales_api_key_digest, if_exists: true
  end
end
