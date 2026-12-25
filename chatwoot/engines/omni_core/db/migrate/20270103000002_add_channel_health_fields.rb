# frozen_string_literal: true

class AddChannelHealthFields < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :last_inbound_at, :datetime
    add_column 'omni.channel_configs', :health_status, :string, default: 'ok', null: false
    add_column 'omni.channel_configs', :silence_threshold_min, :integer, default: 60, null: false
    add_column 'omni.channel_configs', :health_alerted_at, :datetime
    add_column 'omni.channel_configs', :health_alerted_status, :string
  end
end
