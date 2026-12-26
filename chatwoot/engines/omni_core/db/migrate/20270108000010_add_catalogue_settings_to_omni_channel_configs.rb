# frozen_string_literal: true

# The Meta product catalogue connected to a WhatsApp channel; empty means none (Off).
class AddCatalogueSettingsToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :catalogue_settings, :jsonb, null: false, default: {}
  end
end
