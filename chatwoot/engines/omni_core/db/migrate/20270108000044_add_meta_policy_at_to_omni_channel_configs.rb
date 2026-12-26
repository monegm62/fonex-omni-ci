# frozen_string_literal: true

# The time of the last policy event of Meta that was used, so that a late one changes nothing.
class AddMetaPolicyAtToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :meta_policy_at, :datetime
  end
end
