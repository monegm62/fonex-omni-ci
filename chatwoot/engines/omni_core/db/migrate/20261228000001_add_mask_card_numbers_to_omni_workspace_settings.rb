# frozen_string_literal: true

# Phase 7 add-on (wayfinder #28): Mask card numbers, a sub-switch of Mask
# personal data on Setup > Livechat settings, independent of it. On for every
# workspace, existing and new: card numbers are financial (sensitive) data.
class AddMaskCardNumbersToOmniWorkspaceSettings < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :mask_card_numbers_enabled, :boolean, null: false, default: true
  end

  def down
    remove_column 'omni.workspace_settings', :mask_card_numbers_enabled, if_exists: true
  end
end
